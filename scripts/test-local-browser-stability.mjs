// Run with Node and installed repository dependencies. Set the Firefox binary
// path/SHA and ALIASMODE_TEST_TLS_CERT/KEY. Optionally seed the temporary state's
// runtimes directory from ALIASMODE_TEST_RUNTIMES to avoid downloading again.
// Set ALIASMODE_TEST_KERNEL_SWITCH=1 to verify a historical build and an upgrade.
// Set ALIASMODE_TEST_CONCURRENCY to add a measured burst of browser opens and proxy checks.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createTlsServer } from "node:tls";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, firefox } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const state = mkdtempSync(join(tmpdir(), "aliasmode-stability-"));
const cert = process.env.ALIASMODE_TEST_TLS_CERT;
const key = process.env.ALIASMODE_TEST_TLS_KEY;
assert(cert && key && process.env.ALIASMODE_FIREFOX_BINARY_PATH && process.env.ALIASMODE_FIREFOX_BINARY_SHA256,
  "Set the fixture TLS cert/key and the approved Firefox binary path/SHA-256");
const fixtures = [
  { ip: "203.0.113.21", timezone: "Asia/Tokyo", country: "JP", city: "Tokyo", lat: 35.7, lon: 139.7 },
  { ip: "203.0.113.22", timezone: "America/Los_Angeles", country: "US", city: "Los Angeles", lat: 34.1, lon: -118.2 },
];
const headers = { "Content-Type": "application/json" };
const profiles = [];
const servers = [];
const browserOrigin = "http://browser-fixture.invalid";
const fixtureOrigin = "https://fingerprint.audit.invalid/";
const runBun = (code, ...args) => execFileSync("bun", ["-e", code, ...args], { cwd: root, encoding: "utf8" });
const probe = runBun('import { fingerprintProbe } from "./diagnose.ts"; process.stdout.write(fingerprintProbe.toString());');
if (process.env.ALIASMODE_TEST_RUNTIMES) cpSync(process.env.ALIASMODE_TEST_RUNTIMES, join(state, "runtimes"), { recursive: true, verbatimSymlinks: true });
runBun('import { AppConfigStore } from "./app-config.ts"; new AppConfigStore(process.argv[1]).setMode("local");', join(state, "config.json"));

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}
async function until(read, predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const value = await read();
      if (predicate(value)) return value;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail("Condition did not become true in time");
}

async function startFixture(fixture) {
  const server = createTlsServer({ cert: readFileSync(cert), key: readFileSync(key) }, (socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", (data) => {
      const request = data.toString();
      const authorized = /Proxy-Authorization: Basic YXVkaXQ6Zml4dHVyZQ==/i.test(request);
      const page = request.startsWith(`GET ${browserOrigin}/page`);
      const status = !authorized ? "407 Proxy Authentication Required" : request.startsWith("CONNECT ") ? "502 Bad Gateway" : "200 OK";
      const body = page ? `<!doctype html><title>${fixture.ip}</title>` : JSON.stringify({
        status: "success", ip: fixture.ip, query: fixture.ip, timezone: fixture.timezone,
        country: fixture.country, countryCode: fixture.country, city: fixture.city, lat: fixture.lat, lon: fixture.lon,
      });
      socket.end(`HTTP/1.1 ${status}\r\nContent-Type: ${page ? "text/html" : "application/json"}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    });
  });
  servers.push(server);
  fixture.port = await listen(server);
}

const portProbe = createNetServer();
const dashboardPort = await listen(portProbe);
await new Promise((resolve) => portProbe.close(resolve));
const dashboard = `http://127.0.0.1:${dashboardPort}`;
const service = spawn("bun", ["cli.ts", "serve", "--state-root", state, "--port", String(dashboardPort)], {
  cwd: root, stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, ALIASMODE_EGRESS_ENDPOINTS: `${browserOrigin}/ip`, NODE_EXTRA_CA_CERTS: cert },
});

async function api(path, body) {
  const response = await fetch(dashboard + path, {
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers }),
    signal: AbortSignal.timeout(180_000),
  });
  const result = await response.json();
  assert(response.ok && result.ok !== false && (!result.code || result.code === 0), result.error ?? result.msg);
  return result;
}
function launches() {
  return JSON.parse(runBun(`import { Database } from "bun:sqlite";
    const db = new Database(process.argv[1], { readonly: true });
    process.stdout.write(JSON.stringify(db.query("SELECT profile_id AS id, relay_port AS port, binary_path AS binary FROM launches").all()));
  `, join(state, "profiles.sqlite")));
}
async function open(profile) {
  const query = new URLSearchParams({ user_id: profile.id, launch_args: JSON.stringify([`${browserOrigin}/page`]) });
  const { data } = await api(`/api/v1/browser/start?${query}`);
  profile.endpoint = data.ws.puppeteer ?? data.ws.playwright;
  profile.running = true;
}
async function close(profile) {
  await api(`/api/v1/browser/stop?user_id=${encodeURIComponent(profile.id)}`);
  profile.running = false;
}
async function withPage(profile, run) {
  const browser = profile.engine === "firefox" ? await firefox.connect(profile.endpoint) : await chromium.connectOverCDP(profile.endpoint);
  try {
    const page = await browser.contexts()[0].newPage();
    try { return await run(page); }
    finally { await page.close(); }
  } finally { await browser.close(); }
}
async function exitPage(profile) {
  return withPage(profile, async (page) => {
    await page.goto(`${browserOrigin}/page`, { timeout: 5_000 });
    return page.title();
  });
}
async function sample(profile) {
  return withPage(profile, async (page) => {
    await page.route("**/*", (route) => route.request().url() === fixtureOrigin
      ? route.fulfill({ contentType: "text/html", body: `<pre id="sample"></pre><script>
        (${probe})().then((value) => { document.querySelector("#sample").textContent = JSON.stringify(value); });
      </script>` })
      : route.abort());
    await page.goto(fixtureOrigin);
    const value = JSON.parse(await page.locator("#sample:not(:empty)").textContent());
    const fields = ["userAgent", "platform", "languages", "timezone", "hardwareConcurrency", "screen",
      "webglVendor", "webglRenderer", "canvasHash", "audioHash"];
    for (const field of fields) assert(value[field] !== undefined && value[field] !== "", `${profile.engine} did not report ${field}`);
    return fields.map((field) => value[field]);
  });
}
function relayProcess(port) {
  return Number(execFileSync("lsof", ["-t", "-a", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim());
}

function serviceProcesses() {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const descendants = new Set([service.pid]);
  for (;;) {
    const before = descendants.size;
    for (const [pid, parent] of rows) if (descendants.has(parent)) descendants.add(pid);
    if (descendants.size === before) break;
  }
  const rssKiB = rows.filter(([pid]) => descendants.has(pid)).reduce((total, [, , rss]) => total + rss, 0);
  return { processCount: descendants.size, rssMiB: Math.round(rssKiB / 1024) };
}

try {
  console.log(`Isolated state: ${state}`);
  await until(() => api("/ui/api/browser-runtimes"), ({ kernels }) => Array.isArray(kernels));
  await Promise.all(fixtures.map(startFixture));
  for (const fixture of fixtures) {
    const { proxy } = await api("/ui/api/proxy-library", { action: "save", name: fixture.country,
      proxy: { type: "https", host: "localhost", port: fixture.port, user: "audit", pass: "fixture" } });
    fixture.id = proxy.id;
    const checked = await api("/ui/api/proxy-library", { action: "check", id: proxy.id });
    assert.equal(checked.proxy.check.timezone, fixture.timezone);
  }
  for (const [engine, fixture, cores, screen] of [
    ["chromium", fixtures[0], "4", "1920x1080"], ["chromium", fixtures[1], "8", "2560x1440"],
    ["firefox", fixtures[0], "6", "1920x1080"],
  ]) {
    const { id } = await api("/ui/api/profiles", {
      name: `${engine}-${fixture.country}`, engine, proxyId: fixture.id, cores, screen,
      ...(engine === "chromium" ? { chromiumRuntime: "aliasmode" } : {}),
    });
    profiles.push({ id, engine, fixture });
  }
  await Promise.all(profiles.map(open));
  const baseline = await Promise.all(profiles.map(sample));
  assert.deepEqual(await Promise.all(profiles.map(exitPage)), profiles.map(({ fixture }) => fixture.ip));
  assert.deepEqual(await Promise.all(profiles.map(sample)), baseline);

  const port = launches().find(({ id }) => id === profiles[0].id).port;
  const worker = relayProcess(port);
  const parent = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(worker)], { encoding: "utf8" }).trim());
  assert.equal(parent, service.pid, "Only terminate a relay of this test's sidecar");
  process.kill(worker, "SIGKILL");
  assert.equal(await exitPage(profiles[1]), profiles[1].fixture.ip);
  await until(() => relayProcess(port), (pid) => pid > 0 && pid !== worker);
  assert.equal(await exitPage(profiles[0]), profiles[0].fixture.ip);

  await Promise.all(profiles.map(close));
  await Promise.all(profiles.map(open));
  assert.deepEqual(await Promise.all(profiles.map(sample)), baseline);
  for (const profile of profiles) {
    const { profile: saved } = await api(`/ui/api/profiles/${profile.id}`);
    assert.deepEqual(saved.fingerprintBaseline.differences, []);
    assert(!saved.fingerprintBaseline.unavailable.some((field) => field === "canvas" || field === "audio"));
  }
  console.log("Three browsers passed routing, fingerprint, relay recovery and reopen checks");
  const moving = profiles[1];
  await close(moving);
  const beforeMove = (await api(`/ui/api/profiles/${moving.id}`)).profile;
  await api(`/ui/api/profiles/${moving.id}/update`, {
    set: { proxyId: moving.fixture.id, name: "manual language, automatic timezone", locale: beforeMove.locale, newProxyIdentity: false },
  });
  Object.assign(moving.fixture, { ip: "203.0.113.23", timezone: "Europe/Paris", country: "FR", city: "Paris", lat: 48.9, lon: 2.4 });
  // A rotating endpoint keeps the same proxy key. Let the launch-time lookup cache expire.
  await delay(61_000);
  await open(moving);
  const afterMove = (await api(`/ui/api/profiles/${moving.id}`)).profile;
  assert.equal(await exitPage(moving), moving.fixture.ip);
  assert.equal(afterMove.timezone, moving.fixture.timezone);
  assert.equal(afterMove.locale, beforeMove.locale);
  assert.equal(afterMove.fingerprintSeed, beforeMove.fingerprintSeed);
  assert.deepEqual(afterMove.fingerprintBaseline.differences, []);
  console.log("Rotated exit updated the automatic timezone and kept the manual language");
  const concurrency = Number(process.env.ALIASMODE_TEST_CONCURRENCY ?? 0);
  if (concurrency) {
    assert(Number.isSafeInteger(concurrency) && concurrency >= 3, "Concurrency must be an integer of at least three");
    await Promise.all(profiles.map(close));
    for (let i = profiles.length; i < concurrency; i++) {
      const fixture = fixtures[i % fixtures.length];
      const { id } = await api("/ui/api/profiles", {
        name: `capacity-${i}`, engine: "chromium", chromiumRuntime: "aliasmode", proxyId: fixture.id,
      });
      profiles.push({ id, engine: "chromium", fixture });
    }
    for (let pass = 1; pass <= 2; pass++) {
      const startTime = performance.now();
      const batch = [...profiles.map(open), ...fixtures.map(({ id }) => api("/ui/api/proxy-library", { action: "check", id }))];
      const results = await Promise.allSettled(batch);
      const failed = results.filter(({ status }) => status === "rejected");
      console.log(`Capacity pass ${pass}`, JSON.stringify({
        profiles: profiles.length, proxyChecks: fixtures.length, failures: failed.length,
        durationMs: Math.round(performance.now() - startTime), ...serviceProcesses(),
      }));
      assert.deepEqual(failed.map(({ reason }) => String(reason)), []);
      assert.deepEqual(await Promise.all(profiles.map(exitPage)), profiles.map(({ fixture }) => fixture.ip));
      if (pass === 1) await Promise.all(profiles.map(close));
    }
  }
  if (process.env.ALIASMODE_TEST_KERNEL_SWITCH === "1") {
    await Promise.all(profiles.map(close));
    const { kernels } = await api("/ui/api/browser-runtimes");
    for (const family of ["aliasmode", "firefox"]) {
      const historical = kernels.find((kernel) => kernel.family === family && !kernel.default);
      const current = kernels.find((kernel) => kernel.family === family && kernel.default);
      if (!historical) continue;
      await api("/ui/api/browser-runtimes", { action: "install", id: historical.id });
      const engine = family === "firefox" ? "firefox" : "chromium";
      const fixture = fixtures[0];
      const { id } = await api("/ui/api/profiles", {
        name: `${family} kernel switch`, engine, proxyId: fixture.id, kernelBuildId: historical.id,
        ...(family === "aliasmode" ? { chromiumRuntime: family } : {}),
      });
      const profile = { id, engine, fixture };
      profiles.push(profile);
      const endpoint = `/ui/api/profiles/${id}`;
      const seed = (await api(endpoint)).profile.fingerprintSeed;
      await open(profile);
      assert(launches().find((launch) => launch.id === id).binary.includes(historical.id));
      assert.equal(await exitPage(profile), fixture.ip);
      await withPage(profile, async (page) => {
        await page.goto(`${browserOrigin}/page`);
        const cookie = await page.evaluate(() => {
          document.cookie = "kernel-switch=preserved; Max-Age=3600; Path=/";
          localStorage.setItem("kernel-switch", "preserved");
          return document.cookie;
        });
        assert.match(cookie, /kernel-switch=preserved/);
      });
      await close(profile);
      await api(`${endpoint}/update`, { set: { kernelBuildId: current.id } });
      await open(profile);
      assert(!launches().find((launch) => launch.id === id).binary.includes(historical.id));
      const cookie = await withPage(profile, async (page) => {
        await page.goto(`${browserOrigin}/page`);
        assert.equal(await page.evaluate(() => localStorage.getItem("kernel-switch")), "preserved");
        return page.evaluate(() => document.cookie);
      });
      assert.match(cookie, /kernel-switch=preserved/);
      assert.equal((await api(endpoint)).profile.fingerprintSeed, seed);
      await close(profile);
      await assert.rejects(() => api(`${endpoint}/update`, { set: { kernelBuildId: historical.id } }), /newer browser kernel/);
      await api("/ui/api/browser-runtimes", { action: "delete", id: historical.id, confirmed: true });
      assert.equal((await api("/ui/api/browser-runtimes")).kernels.find(({ id }) => id === historical.id).state, "available");
      console.log(`${family} passed historical launch, upgrade, cookie preservation, and delete checks`);
    }
  }
} finally {
  await Promise.allSettled(profiles.filter(({ running }) => running).map(close));
  service.kill();
  for (const server of servers) server.close();
}
