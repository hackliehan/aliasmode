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
