import { expect, test } from "bun:test";
import { buildNewProfile } from "./create.ts";
import type { Launcher } from "./launcher.ts";
import { ProfileStore } from "./store.ts";
import { handleUiRequest } from "./ui.ts";

const proxy = { type: "https" as const, host: "proxy.example", port: "443", user: "user", pass: "secret" };

function fixture() {
  const store = new ProfileStore(":memory:");
  const running = new Set<string>();
  const resets: string[] = [];
  let location: Record<string, unknown> | null = { timezone: "Asia/Tokyo", country_code: "JP", ip: "203.0.113.4",
    city: "Tokyo", latitude: 35.7, longitude: 139.7 };
  const launcher = {
    proxyEditBlocked: (id: string) => running.has(id),
    resetClosedProxyIdentity: async (id: string, commit: () => void) => { resets.push(id); commit(); },
  } as unknown as Launcher;
  const request = async (path: string, data?: unknown) => {
    const response = await handleUiRequest(new Request(`http://localhost/ui/api/${path}`, data === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    }), launcher, store, undefined, {
      proxyCheck: async () => ({ status: "working", successes: 3, attempts: 3, ip: "203.0.113.4" }),
      timezoneFetch: async () => location ? Response.json(location) : new Response(null, { status: 503 }),
    });
    return { status: response!.status, body: await response!.json() };
  };
  return { store, running, resets, request, setLocation: (next: typeof location) => { location = next; } };
}

test("Local proxy library reconciles existing profiles and protects shared edits and deletes", async () => {
  const { store, running, request } = fixture();
  const first = buildNewProfile({ name: "One", proxy }, () => false);
  const second = buildNewProfile({ name: "Two", proxy }, () => false);
  store.upsertProfiles([first, second]);
  const { body } = await request("proxy-library");
  expect(body.proxies).toHaveLength(1);
  const { id } = body.proxies[0];
  expect(body.proxies[0]).toMatchObject({ type: "https", authenticated: true });
  expect(body.proxies[0].profiles).toHaveLength(2);
  expect(JSON.stringify(body)).not.toContain("secret");
  expect((await request("proxy-library")).body.proxies[0].id).toBe(id);
  expect((await request("proxy-library", { action: "delete", id })).status).toBe(400);
  running.add(first.id);
  const change = { action: "save", id, confirmed: true, name: "Shared", proxy: { ...proxy, port: "8443" } };
  expect((await request("proxy-library", change)).status).toBe(400);
  running.clear();
  expect((await request("proxy-library", change)).status).toBe(200);
  expect(store.getProfile(first.id)?.proxy?.port).toBe("8443");
  expect(store.getProfile(second.id)?.proxy?.port).toBe("8443");
  expect((await request("proxy-library")).body.proxies[0].check).toBeNull();
});

test("Changing proxies updates automatic fields independently and keeps saved values on failure", async () => {
  const { store, request, setLocation } = fixture();
  const save = async (port: string) => (await request("proxy-library", { action: "save", proxy: { ...proxy, port } })).body.proxy.id;
  const first = await save("443");
  const second = await save("8443");
  const third = await save("9443");
  const { body: { id } } = await request("profiles", { name: "Regions", engine: "firefox", proxyId: first, timezone: "Europe/Paris" });
  const endpoint = `profiles/${id}/update`;
  setLocation({ timezone: "America/Los_Angeles", country_code: "US", ip: "203.0.113.5" });
  expect((await request(endpoint, { set: { proxyId: second } })).status).toBe(200);
  expect(store.getProfile(id)?.timezone).toBe("Europe/Paris");
  expect(store.getProfile(id)?.locale).toBe("en-US");
  expect((await request(endpoint, { set: { proxyId: first, timezone: "", locale: "fr-FR" } })).status).toBe(200);
  const profile = store.getProfile(id)!;
  expect(profile.timezone).toBe("Asia/Tokyo");
  expect(profile.timezoneManual).toBeUndefined();
  expect(profile.locale).toBe("fr-FR");
  expect(profile.localeManual).toBe(true);
  expect(profile.firefox?.config.timezone).toBe("Asia/Tokyo");
  expect(profile.firefox?.config["navigator.language"]).toBe("fr-FR");
  setLocation(null);
  const changed = await request(endpoint, { set: { proxyId: third, locale: "" } });
  expect(changed.body.locationUnavailable).toBe(true);
  expect(store.getProfile(id)?.timezone).toBe("Asia/Tokyo");
  expect(store.getProfile(id)?.locale).toBe("fr-FR");
  expect(store.getProfile(id)?.localeManual).toBeUndefined();
});

test("Local profile saves keep or regenerate the fingerprint and session by explicit choice", async () => {
  const { store, resets, request } = fixture();
  const saved = await request("proxy-library", { action: "save", name: "Tokyo", proxy });
  const id = saved.body.proxy.id;
  const checked = await request("proxy-library", { action: "check", id });
  expect(checked.body.proxy.check).toMatchObject({ timezone: "Asia/Tokyo", ip: "203.0.113.4", status: "working" });
  const preview = await request("proxy-library/fingerprint", { proxyId: id, engine: "firefox", chromiumRuntime: "aliasmode" });
  expect(preview.status).toBe(200);
  const created = await request("profiles", { name: "Existing", engine: "firefox", proxyId: id, generatedSeed: preview.body.seed, screen: preview.body.screen });
  expect(created.status).toBe(200);
  const profileId = created.body.id;
  const before = store.getProfile(profileId)!;
  expect(before).toMatchObject({ timezone: "Asia/Tokyo", locale: "ja-JP", fingerprintSeed: Number(preview.body.seed) });
  const endpoint = `profiles/${profileId}/update`;
  expect((await request(endpoint, { set: { timezone: "America/New_York", locale: "en-US" } })).status).toBe(200);
  const session = JSON.stringify({ cookies: [{ name: "fixture" }], origins: [] });
  store.saveSessionBundle(profileId, session);
  const keep = await request(endpoint, { set: { proxyId: id, name: "Renamed", newProxyIdentity: false } });
  expect(keep.status).toBe(200);
  expect(store.getProfile(profileId)).toMatchObject({
    name: "Renamed", timezone: "America/New_York", timezoneManual: true,
    locale: "en-US", localeManual: true, fingerprintSeed: before.fingerprintSeed,
  });
  expect(store.getSessionBundle(profileId)).toBe(session);
  expect(resets).toEqual([]);
  const reset = await request(endpoint, { set: { proxyId: id, newProxyIdentity: true } });
  expect(reset.status).toBe(200);
  expect(resets).toEqual([profileId]);
  expect(store.getProfile(profileId)?.fingerprintSeed).not.toBe(before.fingerprintSeed);
  expect(store.getProfile(profileId)?.timezone).toBe("Asia/Tokyo");
  expect(store.getSessionBundle(profileId)).toBeFalsy();
  expect(store.profileLibraryProxy(profileId)).toBe(id);
});

test("Local proxy library preflight probes alternative protocols including HTTPS and reuses saved credentials", async () => {
  const store = new ProfileStore(":memory:");
  const attempted: { type: string; user?: string; pass?: string }[] = [];
  const post = async (data: unknown, acceptType: "http" | "https" | "socks5" | "dns_failed") => {
    const response = await handleUiRequest(new Request("http://localhost/ui/api/proxy-library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }), { proxyEditBlocked: () => false } as unknown as Launcher, store, undefined, {
      proxyCheck: async (spec) => {
        attempted.push({ type: spec.type, user: spec.user, pass: spec.pass });
        if (acceptType === "dns_failed") return { status: "failed", reason: "dns_failed", attempts: 3, successes: 0 };
        if (spec.type === acceptType) return { status: "working", attempts: 3, successes: 3, ip: "203.0.113.9" };
        return { status: "failed", reason: "connection_failed", attempts: 3, successes: 0 };
      },
    });
    return { status: response!.status, body: await response!.json() };
  };

  // Wrong protocol (socks5) falls back to http, then discovers https works.
  const alt = await post({ action: "preflight", proxy: { ...proxy, type: "socks5" } }, "https");
  expect(alt.status).toBe(200);
  expect(alt.body.preflight).toMatchObject({ ok: false, type: "socks5", alternative: { type: "https" } });
  expect(attempted.map((a) => a.type)).toEqual(["socks5", "http", "https"]);

  // DNS failure does not waste retries on alternative protocols.
  attempted.length = 0;
  const dns = await post({ action: "preflight", proxy: { ...proxy, type: "http" } }, "dns_failed");
  expect(dns.status).toBe(200);
  expect(dns.body.preflight).toMatchObject({ ok: false, type: "http" });
  expect(dns.body.preflight.alternative).toBeUndefined();
  expect(attempted.map((a) => a.type)).toEqual(["http"]);

  // Editing an existing authenticated proxy reuses saved credentials server-side during preflight.
  const saved = await post({ action: "save", name: "TLS", proxy }, "https");
  expect(saved.status).toBe(200);
  attempted.length = 0;
  const editPreflight = await post({
    action: "preflight",
    id: saved.body.proxy.id,
    proxy: { type: "https", host: proxy.host, port: "8443", user: "", pass: "" },
  }, "https");
  expect(editPreflight.status).toBe(200);
  expect(editPreflight.body.preflight).toMatchObject({ ok: true });
  expect(attempted).toEqual([{ type: "https", user: "user", pass: "secret" }]);
  expect(JSON.stringify(editPreflight.body)).not.toContain("secret");
});

test("Local proxy library allows confirmed deletion of linked proxies when profiles are closed", async () => {
  const { store, running, request } = fixture();
  const first = buildNewProfile({ name: "One", proxy }, () => false);
  const second = buildNewProfile({ name: "Two", proxy }, () => false);
  store.upsertProfiles([first, second]);
  const { body } = await request("proxy-library");
  const { id } = body.proxies[0];

  // Unconfirmed delete remains blocked when profiles still use the proxy.
  expect((await request("proxy-library", { action: "delete", id })).status).toBe(400);

  // Confirmed delete is still blocked while a linked profile is running.
  running.add(first.id);
  const blocked = await request("proxy-library", { action: "delete", id, confirmed: true });
  expect(blocked.status).toBe(400);
  expect(blocked.body.error).toBe("Close the profiles using this proxy before deleting it");

  // Once closed, confirmed delete removes the proxy and detaches linked profiles cleanly.
  running.clear();
  const deleted = await request("proxy-library", { action: "delete", id, confirmed: true });
  expect(deleted.status).toBe(200);
  expect((await request("proxy-library")).body.proxies).toEqual([]);
  expect(store.getProfile(first.id)?.proxy).toBeNull();
  expect(store.getProfile(second.id)?.proxy).toBeNull();
  expect(store.profileLibraryProxy(first.id)).toBeNull();
  expect(store.profileLibraryProxy(second.id)).toBeNull();
});
