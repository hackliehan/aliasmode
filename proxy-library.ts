import { syncFirefoxTimezone } from "./firefox-config.ts";
import { lookupExitLocation, type FetchLike } from "./geoip.ts";
import { localeForCountry, localeForTimezone } from "./profile-locale.ts";
import { checkProxy, type ProxyCheckResult } from "./proxy-check.ts";
import { normalizeProxySpec, proxyHostPort, type ProxyInput } from "./proxy.ts";
import type { LibraryProxy, LibraryProxyPreflight, LibraryProxyView, SavedProxyCheck } from "./proxy-library-types.ts";
import type { ProfileStore } from "./store.ts";
import type { Profile, ProxySpec } from "./types.ts";

export class ProxyLibraryError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function requireLibraryProxy(store: ProfileStore, id: unknown): LibraryProxy {
  if (typeof id !== "string" || !id) throw new ProxyLibraryError("Choose a proxy from the library");
  const entry = store.getLibraryProxy(id);
  if (!entry) throw new ProxyLibraryError("Proxy no longer exists", 409);
  return entry;
}

export function checkLibraryProxyRevision(store: ProfileStore, entry: LibraryProxy | null): void {
  if (entry && requireLibraryProxy(store, entry.id).revision !== entry.revision) {
    throw new ProxyLibraryError("Proxy changed; select it again", 409);
  }
}

export async function probeLibraryProxy(
  store: ProfileStore,
  entry: LibraryProxy,
  dependencies: { fetchLocation?: FetchLike; check?: (proxy: ProxySpec) => Promise<ProxyCheckResult> } = {},
): Promise<SavedProxyCheck> {
  const checkedAt = Date.now();
  const [result, location] = await Promise.all([
    dependencies.check?.(entry.spec) ?? checkProxy(entry.spec, { direct: null, trustRelay: true }),
    lookupExitLocation(entry.spec, dependencies.fetchLocation),
  ]);
  const check: SavedProxyCheck = {
    ...result,
    checkedAt,
    ...(location?.ip ? { ip: location.ip, country: location.country } : {}),
    ...(location ? { timezone: location.timezone, locale: localeForCountry(location.country) ?? localeForTimezone(location.timezone) } : {}),
  };
  if (!store.setLibraryProxyCheck(entry, check)) throw new ProxyLibraryError("Proxy changed during the check; try again", 409);
  return check;
}

export function applyLibraryLocation(
  profile: Profile,
  location: SavedProxyCheck | null,
  fields = { timezone: true, locale: true },
): boolean {
  if (!location?.timezone || (location.status !== "working" && location.status !== "unstable")) return false;
  if (fields.timezone && !profile.timezoneManual) {
    profile.timezone = location.timezone;
    syncFirefoxTimezone(profile);
  }
  if (fields.locale && !profile.localeManual && location.locale) profile.locale = location.locale;
  return true;
}

function alternativeProxyTypes(type: ProxySpec["type"]): ProxySpec["type"][] {
  if (type === "http") return ["socks5", "https"];
  if (type === "socks5") return ["http", "https"];
  return ["http", "socks5"];
}

function resolveLibrarySpec(
  previous: LibraryProxy | null,
  proxy: ProxyInput | undefined,
  clearCredentials: boolean | undefined,
): ProxySpec {
  const credentials = clearCredentials ? { user: "", pass: "" }
    : proxy?.user || proxy?.pass ? { user: proxy.user, pass: proxy.pass }
    : { user: previous?.spec.user, pass: previous?.spec.pass };
  const spec = normalizeProxySpec({ ...proxy, ...credentials });
  if (!spec) throw new ProxyLibraryError("Enter the proxy address and port");
  return spec;
}

export async function preflightLibraryProxy(
  spec: ProxySpec,
  check?: (proxy: ProxySpec) => Promise<ProxyCheckResult>,
): Promise<LibraryProxyPreflight> {
  const run = (candidate: ProxySpec) => check?.(candidate) ?? checkProxy(candidate, { direct: null, trustRelay: true });
  const result = await run(spec);
  if (result.status !== "failed") return { ok: true, result };
  if (result.reason === "dns_failed") return { ok: false, type: spec.type, result };
  for (const other of alternativeProxyTypes(spec.type)) {
    const candidate = await run({ ...spec, type: other }).catch(() => null);
    if (candidate && (candidate.status === "working" || candidate.status === "unstable")) {
      return { ok: false, type: spec.type, result, alternative: { type: other, result: candidate } };
    }
  }
  return { ok: false, type: spec.type, result };
}

export async function handleProxyLibraryRequest(
  req: Request, store: ProfileStore, deps: {
    blocked: (id: string) => boolean;
    fetchLocation?: FetchLike;
    check?: (proxy: ProxySpec) => Promise<ProxyCheckResult>;
  },
): Promise<Response> {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const view = ({ spec, ...entry }: LibraryProxy): LibraryProxyView => ({
    ...entry, type: spec.type, host: spec.host, port: spec.port, authenticated: !!spec.user,
    profiles: store.libraryProxyProfiles(entry.id),
  });
  try {
    store.reconcileLibraryProxies();
    if (req.method === "GET") return reply({ ok: true, proxies: store.listLibraryProxies().map(view) });
    const { id, action, name, proxy, clearCredentials, confirmed } = await req.json() as {
      id?: unknown; action?: unknown; name?: unknown; proxy?: ProxyInput;
      clearCredentials?: boolean; confirmed?: boolean;
    };
    if (action === "check") {
      const entry = requireLibraryProxy(store, id);
      await probeLibraryProxy(store, entry, deps);
      return reply({ ok: true, proxy: view(requireLibraryProxy(store, id)) });
    }
    if (action === "preflight") {
      const previous = id === undefined ? null : requireLibraryProxy(store, id);
      const spec = resolveLibrarySpec(previous, proxy, clearCredentials);
      return reply({ ok: true, preflight: await preflightLibraryProxy(spec, deps.check) });
    }
    if (action === "delete") {
      const entry = requireLibraryProxy(store, id);
      if (store.libraryProxyProfiles(entry.id).length && confirmed !== true) {
        throw new ProxyLibraryError("Remove or replace this proxy in the profiles using it first", 400);
      }
      store.deleteLibraryProxy(entry.id, { detachProfiles: confirmed === true, blocked: deps.blocked });
      return reply({ ok: true });
    }
    if (action !== "save") throw new ProxyLibraryError("Unknown proxy library operation");
    const previous = id === undefined ? null : requireLibraryProxy(store, id);
    if (previous && store.libraryProxyProfiles(previous.id).length && confirmed !== true) {
      throw new ProxyLibraryError("Confirm the profiles affected by this change", 409);
    }
    const spec = resolveLibrarySpec(previous, proxy, clearCredentials);
    const label = (typeof name === "string" ? name.trim() : "") || proxyHostPort(spec);
    if (label.length > 120) throw new ProxyLibraryError("Proxy name must be 120 characters or fewer");
    const entry = store.saveLibraryProxy(label, spec, previous?.id, deps.blocked);
    return reply({ ok: true, proxy: view(entry) });
  } catch (error) {
    return reply({ ok: false, error: error instanceof Error ? error.message : "Proxy library request failed" },
      error instanceof ProxyLibraryError ? error.status : 400);
  }
}
