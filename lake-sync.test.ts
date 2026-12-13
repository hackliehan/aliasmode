import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { buildNewProfile } from "./create.ts";
import { ProfileStore } from "./store.ts";
import { capture, lakeSync, merge, syncOrigin } from "./lake-sync.ts";

const proxy = { type: "https" as const, host: "proxy.example", port: "443", user: "user", pass: "proxy-secret" };
test("sync URL requires a secure origin", () => {
  expect(syncOrigin(" sync.example.com/ ")).toBe("https://sync.example.com");
  for (const url of ["http://example.org", "https://user@example.org", "x.org/path", "x.org?foo"])
    expect(() => syncOrigin(url)).toThrow();
});

test("two desktop stores sync proxy credentials and profiles without exporting site credentials", async () => {
  const root = mkdtempSync(join(tmpdir(), "lake-test-"));
  const a = new ProfileStore(":memory:"), b = new ProfileStore(":memory:");
  const original = globalThis.fetch;
  const key = randomBytes(32).toString("base64url");
  let remote: any = { revision: 0 };
  const sessions = new Set<string>();
  const password = randomBytes(24).toString("hex");
  globalThis.fetch = (async (url: string, options: RequestInit) => {
    const bearer = new Headers(options.headers).get("authorization")!;
    if (url.endsWith("/login")) {
      if (JSON.parse(String(options.body)).password !== password) return new Response(null, {status:401});
      const token = randomBytes(32).toString("base64url");
      sessions.add("Bearer " + token);
      return Response.json({token, key, expires:new Date(Date.now()+86400000).toISOString()});
    }
    if (!sessions.has(bearer)) return new Response(null,{status:401});
    if (url.endsWith("/logout")) { sessions.delete(bearer); return Response.json({ok:true}); }
    expect(bearer).not.toContain(key);
    if (options.method === "PUT") {
      expect(options.body as string).not.toContain(proxy.pass);
      const { base, ...body } = JSON.parse(String(options.body));
      if (base !== remote.revision) return new Response(null, { status: 409 });
      remote = { ...body, revision: base + 1 };
    }
    return Response.json(url.endsWith("/status") ? { revision: remote.revision } : remote);
  }) as unknown as typeof fetch;
  try {
    const run = (s: ProfileStore, action: string, secret = password) => lakeSync(s === a ? root : second, s, true,
      () => false, { action, ...(action === "connect" ? {username: "test", password: secret} : {}), url: "example.org" });
    const second = mkdtempSync(join(root, "other-"));
    const p = buildNewProfile({name: "Demo",proxy}, () => false);
    p.password = "site-password";
    p.twofa = "site-totp";
    a.upsertProfile(p);
    a.saveLibraryProxy("standalone", { ...proxy, port: "8888" });
    a.createGroup("folder");
    a.createGroup("child", "folder");
    a.saveFingerprintPreset({ name: "sample", settings: { locale: "en-US" }, isDefault: true });
    expect(JSON.stringify(capture(a))).not.toContain("site-");
    await run(a,"connect");
    expect(readFileSync(join(root, "lake-sync.json"), "utf8")).not.toContain(password);
    expect(await run(a,"resume")).toMatchObject({loggedIn: true});
    await run(a,"upload");
    await expect(run(b, "connect", randomBytes(32).toString("base64url"))).rejects.toThrow("密码");
    await run(b,"connect");
    await run(b,"download");
    expect(b.listLibraryProxies()).toHaveLength(2);
    expect(b.getProfile(p.id)?.proxy).toEqual(proxy);
    expect(b.getProfile(p.id)?.password).toBe("");
    expect(b.getProfile(p.id)?.fingerprintSeed).toBe(p.fingerprintSeed);
    expect(b.listFolders()).toEqual(a.listFolders());
    expect(b.listFingerprintPresets()).toEqual(a.listFingerprintPresets());
    const id = b.profileLibraryProxy(p.id)!;
    b.saveLibraryProxy("changed", {...proxy,port:"9999"},id);
    await run(b,"upload");
    await expect(run(a,"upload")).rejects.toThrow("更新");
    await run(a,"download");
    expect(a.getProfile(p.id)?.proxy?.port).toBe("9999");
    expect(a.getProfile(p.id)?.password).toBe("site-password");
    expect(a.listLibraryProxies()).toHaveLength(2);
    remote.encrypted = "corrupt";
    await expect(run(a,"download")).rejects.toThrow("解密");
    const snapshot = capture(a);
    snapshot.proxies[0]!.name = "rolled back";
    expect(() => merge(b, snapshot, () => true)).toThrow("关闭");
    expect(b.listLibraryProxies().map(p=>p.name)).not.toContain("rolled back");
    await run(b,"logout");
    expect(sessions.size).toBe(1);
    expect(await run(b,"settings")).toMatchObject({loggedIn:false});
    expect(readFileSync(join(second, "lake-sync.json"), "utf8")).not.toContain(key);
    sessions.clear();
    await expect(run(a,"status")).rejects.toThrow("登录已失效");
    expect(await run(a,"settings")).toMatchObject({loggedIn:false});
  } finally {
    a.close(); b.close();
    globalThis.fetch = original;
    rmSync(root, { recursive: true, force: true });
  }
});
