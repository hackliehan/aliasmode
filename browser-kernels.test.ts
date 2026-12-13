import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Launcher } from "./launcher.ts";
import { browserKernelCatalog, compareKernelBuilds } from "./browser-kernels.ts";
import { buildNewProfile } from "./create.ts";
import { ProfileStore } from "./store.ts";
import { handleUiRequest } from "./ui.ts";

test("Local kernel selection validates the family and protects a referenced build", async () => {
  const store = new ProfileStore(":memory:");
  const state = mkdtempSync(join(tmpdir(), "aliasmode-kernel-api-"));
  const launcher = new Launcher({ store, dataRoot: join(state, "profiles"), hostPlatform: "darwin", hostArch: "arm64" });
  const request = (path: string, body?: unknown) => handleUiRequest(new Request(`http://localhost/ui/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), launcher, store);
  const listed = await (await request("browser-runtimes"))!.json();
  const chromium = listed.kernels.find((kernel: { family: string; default: boolean }) => kernel.family === "aliasmode" && !kernel.default);
  expect(chromium.version).toBe("155.0.8059.85");
  expect(Object.keys(chromium)).not.toContain("url");
  expect((await request("profiles", { name: "Wrong family", engine: "firefox", kernelBuildId: chromium.id }))?.status).toBe(400);

  const created = await (await request("profiles", { name: "Pinned", engine: "chromium", chromiumRuntime: "aliasmode", kernelBuildId: chromium.id }))!.json();
  expect(created.ok).toBe(true);
  const before = store.getProfile(created.id)!;
  expect(before.kernelBuildId).toBe(chromium.id);
  const remove = { action: "delete", id: chromium.id, confirmed: true };
  expect((await request("browser-runtimes", remove))?.status).toBe(400);

  const session = JSON.stringify({ cookies: [], origins: [] });
  const startedAt = Date.now();
  store.recordLaunch({ profileId: before.id, pid: 0, debugPort: 9333, ws: "", startedAt });
  store.saveSessionBundle(before.id, session, startedAt);
  store.clearLaunch(before.id);
  const update = `profiles/${before.id}/update`;
  expect((await request(update, { set: { kernelBuildId: "", name: "Default" } }))?.status).toBe(200);
  expect(store.getProfile(before.id)?.kernelBuildId).toBeUndefined();
  expect(store.getProfile(before.id)?.fingerprintSeed).toBe(before.fingerprintSeed);
  expect(store.getSessionBundle(before.id)).toBe(session);
  expect(store.getKernelSwitchSession(before.id)).toBe(session);
  store.markKernelSwitchRestored(before.id, session);
  expect(store.getKernelSwitchSession(before.id)).toBeNull();
  expect((await request("browser-runtimes", remove))?.status).toBe(200);

  store.markKernelMajor(before.id, 159);
  const refused = await request(update, { set: { kernelBuildId: chromium.id } });
  expect(refused?.status).toBe(409);
  expect((await refused!.json()).error).toContain("newer browser kernel");
  store.close();
});

test("Firefox historical revisions are distinct and retain their documented compatibility notice", () => {
  const catalog = browserKernelCatalog("darwin", "arm64");
  const builds = catalog.filter((kernel) => kernel.runtime === "firefox");
  expect(builds.map((kernel) => kernel.revision)).toEqual([2, 1, 14, 13, 12, 11, 10, 9, 8, 7]);
  expect(builds.filter(b => b.default).map(b => b.revision)).toEqual([2]);
  expect(builds[0]!.url).toContain("-r2/");
  expect(builds[1]!.url).toContain("-r1/");
  expect(new Set(builds.map((kernel) => kernel.dir)).size).toBe(builds.length);
  const r14 = builds.find((kernel) => kernel.version === "156.0.1-beta.36" && kernel.revision === 14)!;
  const r13 = builds.find((kernel) => kernel.revision === 13)!;
  expect(compareKernelBuilds(r14, r13)).toBeGreaterThan(0);
  expect(r14.notice).toBeUndefined();
  expect(r13.notice).toContain("Canvas");
  expect(catalog.filter((kernel) => kernel.runtime === "cloakbrowser").map((kernel) => kernel.version))
    .toEqual(["145.0.7632.109.2", "142.0.7444.175"]);
  expect(browserKernelCatalog("darwin", "x64").some((kernel) =>
    kernel.runtime === "firefox" && kernel.revision === 7)).toBe(false);
});

test("A profile can upgrade to a later revision within a major version and then cannot downgrade", () => {
  const store = new ProfileStore(":memory:");
  const state = mkdtempSync(join(tmpdir(), "aliasmode-kernel-revision-"));
  const launcher = new Launcher({ store, dataRoot: join(state, "profiles"), hostPlatform: "darwin", hostArch: "arm64" });
  const profile = buildNewProfile({ name: "Pinned", engine: "firefox" }, () => false);
  const r13 = "firefox-156.0.1-beta.36-r13";
  const r14 = "firefox-156.0.1-beta.36-r14";
  launcher.selectBrowserKernel(profile, r13);
  store.upsertProfile(profile);
  store.markKernelMajor(profile.id, 156, r13);
  launcher.selectBrowserKernel(profile, r14);
  store.upsertProfile(profile);
  expect(store.getProfile(profile.id)?.kernelBuildId).toBe(r14);
  store.markKernelMajor(profile.id, 156, r14);
  expect(() => launcher.selectBrowserKernel(profile, r13)).toThrow("newer browser kernel");
  store.close();
});
