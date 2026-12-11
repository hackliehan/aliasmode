/** Best-effort import- and launch-time timezone enrichment and shared SOCKS5 tunneling. */

import { egressFetch } from "./egress-fetch.ts";
import { startManagedProxyRelay } from "./managed-proxy-relay.ts";
import type { ProxyRelay } from "./proxy-relay.ts";
import type { ProxySpec } from "./types.ts";
import { localeForCountry, localeForTimezone } from "./profile-locale.ts";
import { canonicalIp } from "./ip.ts";
import { deterministicSeed, seedFraction } from "./fingerprint.ts";
import { TIMEZONE_CITIES } from "./timezone-cities.ts";

export type FetchLike = (url: string, init: RequestInit) => Promise<{ json(): Promise<any> }>;

/**
 * Where the exit IP is. `latitude`/`longitude` come with the answer when the service has them;
 * `cityLevel` is false when they are only the country's (no city, a 1000 km radius or more, or a
 * known country default such as MaxMind's 37.751,-97.822 for the US).
 */
export type ExitLocation = {
  timezone: string; country?: string; ip?: string; latitude?: number; longitude?: number; cityLevel?: boolean;
};

/** Location and address of the connection's exit IP, using the profile proxy when present. */
export async function lookupExitLocation(
  proxy: ProxySpec | null,
  fetchFn: FetchLike = proxy ? egressFetch : fetch,
): Promise<ExitLocation | null> {
  let relay: ProxyRelay | undefined;
  try {
    if (proxy) {
      relay = await startManagedProxyRelay({
        type: proxy.type,
        host: proxy.host,
        port: Number(proxy.port),
        user: proxy.user,
        pass: proxy.pass,
      });
    }
    const init = {
      ...(relay ? { proxy: `http://127.0.0.1:${relay.port}` } : {}),
      signal: AbortSignal.timeout(10_000),
    } as RequestInit;
    const ask = async (url: string, signal: AbortSignal, read: (row: any) => ExitLocation | null) => {
      try {
        return read(await (await fetchFn(url, { ...init, signal })).json());
      } catch {
        return null;
      }
    };
    // IP check sites mostly locate an address with MaxMind's data, and ip-api.com, the app's first
    // source, names another zone for some addresses. GeoJS answers from MaxMind's free GeoLite2
    // City data, keyless over HTTPS, so both are asked at once and GeoJS's zone wins when it has
    // one. Its shorter timeout leaves a launch's 5 s wait for ip-api.com's answer if GeoJS hangs.
    const maxMind = ask("https://get.geojs.io/v1/ip/geo.json", AbortSignal.timeout(4_000), (row) =>
      typeof row?.timezone === "string" && row.timezone
        ? withCoords(withIp({ timezone: row.timezone, country: row.country_code }, row.ip), row.latitude, row.longitude, row.city, row.accuracy)
        : null);
    const ipApi = ask("http://ip-api.com/json/?fields=status,timezone,countryCode,query,lat,lon,city", init.signal!, (row) =>
      row?.status === "success" && row.timezone
        ? withCoords(withIp({ timezone: row.timezone, country: row.countryCode }, row.query), row.lat, row.lon, row.city)
        : null);
    // GeoLite2 knows some addresses only to their country and then names the zone of the country's
    // centre (America/Chicago for every such US address, also one in California). That answer
    // gives way to ip-api.com's, and is used only when ip-api.com has none.
    const first = await maxMind;
    const found = first && first.cityLevel !== false ? first : await ipApi ?? first;
    if (found) return found;
    // ip-api.com is IPv4-only; an IPv6-only exit falls through to v6.ipinfo.io.
    const res = await fetchFn("https://v6.ipinfo.io/json", { ...init, signal: AbortSignal.timeout(10_000) });
    const row = (await res.json()) as { timezone?: string; country?: string; ip?: string; loc?: string; city?: string } | null;
    if (typeof row?.timezone !== "string" || !row.timezone) return null;
    const [lat, lon] = typeof row.loc === "string" ? row.loc.split(",") : [];
    return withCoords(withIp({ timezone: row.timezone, country: row.country }, row.ip), lat, lon, row.city);
  } catch {
    return null;
  } finally {
    relay?.close();
  }
}

function withIp<T extends object>(location: T, raw: unknown): T & { ip?: string } {
  const ip = typeof raw === "string" ? canonicalIp(raw) : null;
  return ip ? { ...location, ip } : location;
}

/** Coordinates the services give when they know only the country, never a place a person is. */
const COUNTRY_DEFAULTS = [[37.751, -97.822]];

function withCoords(location: ExitLocation, rawLat: unknown, rawLon: unknown, city: unknown, radiusKm?: unknown): ExitLocation {
  const latitude = rawLat === "" || rawLat === null ? NaN : Number(rawLat);
  const longitude = rawLon === "" || rawLon === null ? NaN : Number(rawLon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return location;
  const cityLevel = typeof city === "string" && !!city.trim() && !(Number(radiusKm) >= 1000)
    && !COUNTRY_DEFAULTS.some(([lat, lon]) => lat === latitude && lon === longitude);
  return { ...location, latitude, longitude, cityLevel };
}

export type ProfileGeolocation = { latitude: number; longitude: number; accuracy: number };

const EARTH_RADIUS_M = 6_371_008.8;

/**
 * The location a profile shows pages: 1-5 km from its exit's city, in a direction and at a distance
 * fixed by the profile seed, with an accuracy of 20-150 m from the same seed. An exit known only to
 * its country, or one in another timezone than the profile shows, uses the main city of the
 * profile's timezone, so the location agrees with the timezone and is never a country's centre.
 * Null when neither is known.
 */
export function profileGeolocation(exit: ExitLocation | null, timezone: string, seed: number): ProfileGeolocation | null {
  if (!exit) return null;
  const exitCity = exit.cityLevel && exit.timezone === timezone && exit.latitude !== undefined && exit.longitude !== undefined
    ? [exit.latitude, exit.longitude] as const
    : undefined;
  const base = exitCity ?? TIMEZONE_CITIES[timezone];
  if (!base) return null;
  const fraction = (key: string) => seedFraction(deterministicSeed(`${seed}:geolocation:${key}`));
  const distance = (1_000 + fraction("distance") * 4_000) / EARTH_RADIUS_M;
  const bearing = fraction("bearing") * 2 * Math.PI;
  const lat1 = base[0] * Math.PI / 180;
  const lon1 = base[1] * Math.PI / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(distance) + Math.cos(lat1) * Math.sin(distance) * Math.cos(bearing));
  const lon2 = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(distance) * Math.cos(lat1), Math.cos(distance) - Math.sin(lat1) * Math.sin(lat2));
  const longitude = ((lon2 * 180 / Math.PI + 540) % 360) - 180;
  return { latitude: lat2 * 180 / Math.PI, longitude, accuracy: 20 + Math.floor(fraction("accuracy") * 131) };
}

// Profiles that share a proxy often open together, and ip-api.com answers 45 requests a minute
// per address, so one answer serves each proxy for a minute. A failed lookup is kept for the same
// minute: a lookup service that hangs would otherwise add its full wait to every open.
const EXIT_REUSE_MS = 60_000;
const exits = new Map<string, { at: number; location: Promise<ExitLocation | null> }>();

/**
 * Where a proxy's traffic leaves from (timezone, country and address), looked up through the
 * proxy and never directly. Waits at most `waitMs`; an answer that comes later still serves the
 * next launch. A changed proxy (type, host, port or login) gets its own lookup.
 */
export async function lookupProxyExitLocation(
  proxy: ProxySpec,
  opts: { fetchFn?: FetchLike; waitMs?: number; now?: () => number } = {},
): Promise<ExitLocation | null> {
  const now = opts.now ?? Date.now;
  const key = JSON.stringify([proxy.type, proxy.host, String(proxy.port), proxy.user ?? "", proxy.pass ?? ""]);
  let entry = exits.get(key);
  if (!entry || now() - entry.at >= EXIT_REUSE_MS) {
    for (const [old, value] of exits) if (now() - value.at >= EXIT_REUSE_MS) exits.delete(old);
    const created = { at: now(), location: lookupExitLocation(proxy, opts.fetchFn) };
    exits.set(key, created);
    entry = created;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      entry.location,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.waitMs ?? 5_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupExitTimezone(proxy: ProxySpec | null, fetchFn?: FetchLike): Promise<string | null> {
  return (await lookupExitLocation(proxy, fetchFn))?.timezone ?? null;
}

/**
 * Resolve and attach `timezone` to each profile from its proxy's exit IP, so
 * gateway/rotating proxies get the timezone they actually exit in. Mutates and
 * returns the same array. Profiles without a proxy (or unresolved) keep
 * whatever timezone they already had. A gateway's location is not its exit.
 */
export async function attachTimezones<T extends { proxy: ProxySpec | null; timezone: string; locale?: string }>(
  profiles: T[],
  fetchFn?: FetchLike,
  refreshLocale = false,
): Promise<{ profiles: T[]; resolved: number }> {
  const withProxy = profiles.filter((p) => p.proxy?.host);
  if (withProxy.length === 0) return { profiles, resolved: 0 };
  let resolved = 0;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(16, withProxy.length) }, async () => {
    while (next < withProxy.length) {
      const p = withProxy[next++]!;
      const location = await lookupExitLocation(p.proxy!, fetchFn);
      if (location) {
        p.timezone = location.timezone;
        if (refreshLocale || !p.locale) p.locale = localeForCountry(location.country) ?? localeForTimezone(location.timezone);
        resolved++;
      }
    }
  }));
  return { profiles, resolved };
}
