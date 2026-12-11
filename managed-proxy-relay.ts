import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { playwrightWorkerEnvironment, resolvePlaywrightRuntime } from "./playwright-runtime.ts";
import { startProxyRelay, type ProxyRelay, type RelayOptions, type UpstreamProxy } from "./proxy-relay.ts";
import { detectSystemProxy } from "./system-proxy.ts";

/** Keep HTTPS socket handshakes and teardown outside the Bun dashboard process. */
export function startManagedProxyRelay(upstream: UpstreamProxy, options: RelayOptions = {}): Promise<ProxyRelay> {
  const hop = (options.detectSystemProxy ?? detectSystemProxy)();
  if (upstream.type !== "https" && hop?.scheme !== "https") return startProxyRelay(upstream, options);
  const runtime = resolvePlaywrightRuntime();
  const args = runtime.kind === "packaged"
    ? [join(runtime.root, "proxy-relay-worker.mjs")]
    : ["--experimental-strip-types", join(import.meta.dir, "proxy-relay-worker.ts")];
  const child = spawn(runtime.nodeExecutable, args, {
    env: playwrightWorkerEnvironment(),
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    let pending = true;
    const timer = setTimeout(() => fail(new Error("HTTPS proxy relay did not start in time")), 5_000);
    const lines = createInterface({ input: child.stdout });
    const fail = (error: Error) => {
      if (!pending) {
        options.log?.(error.message);
        return;
      }
      pending = false;
      clearTimeout(timer);
      child.kill();
      reject(error);
    };
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.once("exit", () => {
      if (pending) fail(new Error("HTTPS proxy relay stopped before it was ready"));
    });
    lines.on("line", (line) => {
      try {
        const data = JSON.parse(line) as { port?: number; error?: string; message?: string };
        if (typeof data.message === "string") options.log?.(data.message);
        else if (typeof data.error === "string") fail(new Error(data.error));
        else if (pending && data.port && Number.isInteger(data.port) && data.port <= 65535 && data.port > 0) {
          pending = false;
          clearTimeout(timer);
          resolve({ port: data.port, close: () => child.stdin.end() });
        }
      } catch {
        fail(new Error("Invalid HTTPS proxy relay response"));
      }
    });
    // Keep stdin open for the relay's lifetime. EOF stops it even if the dashboard exits abruptly.
    child.stdin.write(JSON.stringify({ upstream, port: options.port, hop }) + "\n");
  });
}
