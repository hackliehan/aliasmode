import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { playwrightWorkerEnvironment, resolvePlaywrightRuntime } from "./playwright-runtime.ts";
import { startProxyRelay, type ProxyRelay, type RelayOptions, type UpstreamProxy } from "./proxy-relay.ts";
import { detectSystemProxy } from "./system-proxy.ts";

/** Keep HTTPS socket handshakes and teardown outside the Bun dashboard process. */
type ManagedRelayOptions = RelayOptions & { onUnexpectedExit?: () => void };

export function startManagedProxyRelay(upstream: UpstreamProxy, options: ManagedRelayOptions = {}): Promise<ProxyRelay> {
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
    let ready = false;
    let closing = false;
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
      else if (ready && !closing) options.onUnexpectedExit?.();
    });
    lines.on("line", (line) => {
      try {
        const data = JSON.parse(line) as { port?: number; error?: string; message?: string };
        if (typeof data.message === "string") options.log?.(data.message);
        else if (typeof data.error === "string") fail(new Error(data.error));
        else if (pending && data.port && Number.isInteger(data.port) && data.port <= 65535 && data.port > 0) {
          pending = false;
          ready = true;
          clearTimeout(timer);
          resolve({ port: data.port, close: () => {
            closing = true;
            child.stdin.end();
          } });
        }
      } catch {
        fail(new Error("Invalid HTTPS proxy relay response"));
      }
    });
    // Keep stdin open for the relay's lifetime. EOF stops it even if the dashboard exits abruptly.
    child.stdin.write(JSON.stringify({ upstream, port: options.port, hop }) + "\n");
  });
}

export type ProxyRelayStatus = "recovering" | "failed";

interface ProfileRelay {
  relay?: ProxyRelay;
  status?: ProxyRelayStatus;
  watchdog?: ReturnType<typeof setTimeout>;
}

/** Owns each profile's original loopback port and worker independently. */
export class ProfileProxyRelays {
  private readonly entries = new Map<string, ProfileRelay>();

  constructor(
    private readonly log: (message: string) => void,
    private readonly stopping: (id: string) => boolean,
    private readonly open = startManagedProxyRelay,
  ) {}

  has(id: string): boolean { return this.entries.has(id); }
  status(id: string): ProxyRelayStatus | undefined { return this.entries.get(id)?.status; }

  close(id: string): void {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    clearTimeout(entry?.watchdog);
    entry?.relay?.close();
  }

  async start(id: string, upstream: UpstreamProxy, port?: number, valid = () => true): Promise<ProxyRelay> {
    if (this.has(id)) throw new Error("Proxy relay already exists for this profile");
    const entry: ProfileRelay = {};
    this.entries.set(id, entry);
    let attempts = 0;
    let readyAt = 0;
    const ownsPort = () => this.entries.get(id) === entry && valid();
    const canRecover = () => ownsPort() && !this.stopping(id);
    const fail = () => {
      entry.status = "failed";
      this.log(`proxy relay failed for ${id}; restart the profile to reconnect`);
    };
    const recover = () => {
      if (!ownsPort()) return;
      if (!canRecover() || attempts >= 3) {
        fail();
        return;
      }
      entry.status = "recovering";
      entry.watchdog = setTimeout(() => {
        if (!canRecover()) {
          if (ownsPort()) fail();
          return;
        }
        attempts++;
        void connect(port).then(() => {
          this.log(`proxy relay recovered for ${id}`);
        }, recover);
      }, 100 * 2 ** attempts);
    };
    const connect = async (preferredPort?: number): Promise<ProxyRelay> => {
      const relay = await this.open(upstream, { port: preferredPort, onUnexpectedExit: () => {
        if (entry.relay !== relay) return;
        entry.relay = undefined;
        if (Date.now() - readyAt >= 30_000) attempts = 0;
        this.log(`proxy relay exited for ${id}`);
        recover();
      } });
      if (!ownsPort() || (attempts > 0 && !canRecover())) {
        relay.close();
        throw new Error("Profile closed while starting its proxy relay");
      }
      port = relay.port;
      entry.relay = relay;
      readyAt = Date.now();
      entry.status = undefined;
      return relay;
    };
    try {
      return await connect(port);
    } catch (error) {
      if (this.entries.get(id) === entry) this.close(id);
      throw error;
    }
  }
}
