import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeProxySpec, proxyIdentityKey } from "./proxy.ts";
import { normalizePresetName, normalizePresetSettings } from "./fingerprint-presets.ts";
import { browserKernelCatalog, kernelFamily } from "./browser-kernels.ts";
import type { ProfileStore } from "./store.ts";
import type { Profile } from "./types.ts";

// Whitelist portable settings. Account secrets, sessions, extensions and measurements stay local.
function settings(p: Partial<Profile> & Pick<Profile, "id" | "name" | "group" | "ua" | "timezone" | "screenWidth" | "screenHeight" | "fingerprintSeed">) {
  const { id, engine, chromiumRuntime, kernelBuildId, hardware, identity, firefox, name, group,
    platform, tags, customNo, ua, timezone, timezoneManual, localeManual, blockMedia,
    displayScale, locale, screenWidth, screenHeight, fingerprintSeed, platformOs } = p;
  return { id, engine, chromiumRuntime, kernelBuildId, hardware, identity, firefox, name, group,
    platform, tags, customNo, ua, timezone, timezoneManual, localeManual, blockMedia,
    displayScale, locale, screenWidth, screenHeight, fingerprintSeed, platformOs };
}

export function capture(store: ProfileStore) {
  store.reconcileLibraryProxies();
  const temporary = new Set(store.listAgentTemporary());
  const profiles = store.listProfiles().filter(p => !temporary.has(p.id)).map(p => {
    if (p.proxyError) throw new Error("请先修复配置中的无效代理");
    return { ...settings(p), proxyId: store.profileLibraryProxy(p.id) };
  });
  return {
    schema: 1, profiles,
    proxies: store.listLibraryProxies().map(({ id, name, spec }) => ({ id, name, spec })),
    groups: store.listFolders(), presets: store.listFingerprintPresets(),
  };
}

type Snapshot = ReturnType<typeof capture>;
function counts(s: Snapshot) {
  return { profiles: s.profiles.length, proxies: s.proxies.length, groups: s.groups.length, presets: s.presets.length };
}

export function merge(store: ProfileStore, data: Snapshot, blocked: (id: string) => boolean) {
  if (data.schema !== 1 || ![data.groups, data.presets, data.profiles, data.proxies].every(Array.isArray))
    throw new Error("无法识别的快照版本");
  const temporary = new Set(store.listAgentTemporary());
  const kernels = browserKernelCatalog(process.platform, process.arch);
  store.syncTransaction(() => {
    const proxies = new Map<string, string>();
    store.reconcileLibraryProxies();
    const bySpec = new Map(store.listLibraryProxies().map(p => [proxyIdentityKey(p.spec), p.id]));
    for (const { id, name, spec } of data.proxies) {
      const normalized = normalizeProxySpec(spec);
      if (!normalized || typeof name !== "string" || !/^[a-f0-9-]{36}$/i.test(id) || proxies.has(id))
        throw new Error("无效的代理记录");
      const existing = store.getLibraryProxy(id);
      const matched = bySpec.get(proxyIdentityKey(normalized));
      if (!existing && !matched) store.insertSyncProxy(id, name, normalized);
      else store.saveLibraryProxy(name, normalized, existing ? id : matched, blocked);
      proxies.set(id, existing ? id : matched ?? id);
    }
    for (const g of [...data.groups].sort((a,b) => a.name.length - b.name.length)) {
      if (store.createGroup(g.label, g.parentName).name !== g.name) throw new Error("分组路径无效");
    }
    for (const p of data.presets) {
      store.saveFingerprintPreset({ name: normalizePresetName(p.name), settings: normalizePresetSettings(p.settings), isDefault: p.isDefault === true });
    }
    const ids = new Set<string>();
    for (const row of data.profiles) {
      if (blocked(row.id) || store.getLaunch(row.id)) throw new Error("请先关闭相关浏览器窗口再下载");
      if (ids.has(row.id) || store.hasCaseVariant(row.id) || temporary.has(row.id) || store.isTrashed(row.id))
        throw new Error("配置 ID 冲突，请检查回收站或同名配置");
      ids.add(row.id);
      const existing = store.getProfile(row.id);
      const proxyId = row.proxyId === null ? null : proxies.get(row.proxyId);
      const proxy = proxyId && store.getLibraryProxy(proxyId);
      if (row.proxyId !== null && !proxy) throw new Error("快照缺少代理，已取消合并");
      const profile: Profile = {
        ...settings(row), proxy: proxy ? proxy.spec : null,
        accId: existing?.accId ?? "", username: existing?.username ?? "", password: existing?.password ?? "",
        email: existing?.email, emailPassword: existing?.emailPassword, twofa: existing?.twofa ?? "",
        cookies: existing?.cookies ?? [], seeded: existing?.seeded ?? false, extensions: existing?.extensions ?? [],
      };
      if (profile.kernelBuildId && !kernels.some(k => k.runtime === kernelFamily(profile) && k.dir === profile.kernelBuildId))
        throw new Error("本机不支持快照中的浏览器内核");
      store.saveProfileWithLibraryProxy(profile, proxyId ?? null);
    }
  });
}

export function syncOrigin(value: string) {
  const input = value.trim();
  const url = new URL(input.includes("://") ? input : "https://" + input);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || /[\\?#\s]/.test(input))
    throw new Error("请仅填写 HTTPS 域名，不能包含路径、账号或参数");
  return url.origin;
}

type Session = { url: string; key: string; token: string; expires: string; revision: number };
type Status = { revision: number; counts?: ReturnType<typeof counts>; updated?: string; platform?: string };
type Remote = Status & { encrypted?: string };
const maxBytes = 4 * 1024 * 1024;
const maxPlain = 32 * 1024 * 1024;

function derive(pair: Session, purpose: string) {
  const key = Buffer.from(pair.key, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== pair.key) throw new Error("同步密钥格式错误");
  return createHmac("sha256", key).update("aliasmode-v1:" + purpose + ":" + pair.url).digest();
}
function seal(pair: Session, data: Snapshot) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive(pair, "data"), iv);
  cipher.setAAD(Buffer.from(String(pair.revision + 1)));
  const raw = Buffer.from(JSON.stringify(data));
  if (raw.length > maxPlain) throw new Error("配置过大，最多支持 32 MiB");
  const body = cipher.update(gzipSync(raw));
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString("base64");
}
function open(pair: Session, remote: Remote): Snapshot {
  try {
    const raw = Buffer.from(remote.encrypted!, "base64");
    const cipher = createDecipheriv("aes-256-gcm", derive(pair, "data"), raw.subarray(0, 12));
    cipher.setAAD(Buffer.from(String(remote.revision)));
    cipher.setAuthTag(raw.subarray(-16));
    const packed = Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]);
    return JSON.parse(gunzipSync(packed, { maxOutputLength: maxPlain }).toString());
  } catch { throw new Error("快照解密失败，本机配置未更改"); }
}

async function request(pair: Session, route: "status" | "snapshot", upload?: Snapshot): Promise<Remote> {
  const body = upload && JSON.stringify({ base: pair.revision, counts: counts(upload), platform: process.platform, encrypted: seal(pair, upload) });
  if (body && body.length > maxBytes) throw new Error("压缩后的快照超过 4 MiB");
  const auth = pair.token;
  const response = await fetch(pair.url + "/api/v1/aliasmode/" + route, {
    method: body ? "PUT" : "GET", body, redirect: "error", signal: AbortSignal.timeout(25000),
    headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
  }).catch(() => { throw new Error("无法连接同步服务，请检查网络、域名和 HTTPS 证书"); });
  if (response.status === 401) throw new Expired();
  if (response.status === 409) throw new Error("云端已有更新，请先下载合并");
  if (!response.ok) throw new Error("同步服务请求失败 HTTP " + response.status);
  const result = await response.json() as Remote;
  if (!Number.isSafeInteger(result.revision) || result.revision < pair.revision || (upload && result.revision !== pair.revision + 1))
    throw new Error("云端版本异常，请检查服务地址");
  return result;
}

class Expired extends Error {
  constructor() { super("登录已失效，请重新登录 Skills"); }
}

async function authenticate(url: string, username: string, password: string): Promise<Session> {
  if (!username.trim() || !password) throw new Error("请输入 Skills 账号和密码");
  const response = await fetch(url + "/api/v1/aliasmode/login", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: username.trim(), password }),
  }).catch(() => { throw new Error("无法登录，请确认服务端域名和 HTTPS 证书"); });
  if (response.status === 401) throw new Error("Skills 账号或密码错误");
  if (response.status === 429) throw new Error("失败次数过多，请稍后再试");
  if (!response.ok) throw new Error("登录失败 HTTP " + response.status);
  const { key, token, expires } = await response.json();
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) || !(Date.parse(expires) > Date.now()))
    throw new Error("登录响应无效");
  const session = { key, token, expires, url, revision: 0 };
  derive(session, "data");
  return session;
}

const active = new Set<string>();
export async function lakeSync(root: string, store: ProfileStore, local: boolean,
  blocked: (id: string) => boolean, input: { action: string; url?: string; username?: string; password?: string }) {
  const path = join(root, "lake-sync.json");
  if (active.has(path)) throw new Error("同步进行中");
  active.add(path);
  try {
    const record = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    const url = record.url ? syncOrigin(record.url) : "";
    const save = (value: Session | { url: string; revision: number }) => {
      writeFileSync(path + ".tmp", JSON.stringify(value), { mode: 0o600 });
      renameSync(path + ".tmp", path);
    };
    const revision = record.revision ?? 0;
    const forget = () => save({ url, revision });
    const saved: Session | undefined = record.token && Date.parse(record.expires) > Date.now() ? { ...record, url } : undefined;
    if (!saved && record.key) forget();
    if (input.action === "settings") return { url, revision, loggedIn: !!saved };
    if (input.action === "connect") {
      const session = await authenticate(syncOrigin(input.url ?? ""), input.username ?? "", input.password ?? "");
      if (session.url === url) session.revision = revision;
      save(session);
      return { url: session.url, loggedIn: true, revision: session.revision };
    }
    if (input.action === "logout") {
      if (saved) {
        const result = await fetch(url + "/api/v1/aliasmode/logout", {
          method: "POST", headers: { Authorization: "Bearer " + saved.token },
          signal: AbortSignal.timeout(15000), redirect: "error",
        }).catch(() => null);
        if (!result || (!result.ok && result.status !== 401)) throw new Error("注销失败，请联网重试");
      }
      forget();
      return { url, revision, loggedIn: false };
    }
    if (!saved) throw new Expired();
    if (input.action === "resume") {
      await request(saved, "status");
      return { url, revision, loggedIn: true };
    }
    if (!local) throw new Error("请切换到本地工作区并重新启动");
    const localCounts = () => counts(capture(store));
    let remote: Remote;
    if (input.action === "upload") {
      const data = capture(store);
      if (!Object.values(counts(data)).some(Boolean)) throw new Error("本机没有可上传的配置");
      remote = await request(saved, "snapshot", data);
    } else if (input.action === "download") {
      remote = await request(saved, "snapshot");
      if (!remote.revision) throw new Error("云端暂无配置");
      merge(store, open(saved, remote), blocked);
    } else if (input.action === "status") {
      return { url: saved.url, revision: saved.revision, local: localCounts(), remote: await request(saved, "status") };
    } else throw new Error("未知同步操作");
    saved.revision = remote.revision;
    save(saved);
    const { encrypted, ...meta } = remote;
    return { url: saved.url, revision: saved.revision, local: localCounts(), remote: meta };
  } catch (error) {
    if (error instanceof Expired && existsSync(path)) {
      const { url, revision } = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(path + ".tmp", JSON.stringify({ url, revision }), { mode: 0o600 });
      renameSync(path + ".tmp", path);
    }
    throw error;
  } finally { active.delete(path); }
}
