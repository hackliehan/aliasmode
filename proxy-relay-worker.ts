import { createInterface } from "node:readline";
import { startProxyRelay, type ProxyRelay, type UpstreamProxy } from "./proxy-relay.ts";
import type { SystemProxy } from "./system-proxy.ts";

const input = createInterface({ input: process.stdin });
let relay: ProxyRelay | undefined;
let closing = false;
const send = (event: unknown) => process.stdout.write(JSON.stringify(event) + "\n");

input.on("close", () => {
  closing = true;
  relay?.close();
});
process.stdout.on("error", () => {
  input.close();
  process.stdin.destroy();
});
input.once("line", async (line) => {
  try {
    const { upstream, port, hop } = JSON.parse(line) as { upstream: UpstreamProxy; port?: number; hop: SystemProxy | null };
    relay = await startProxyRelay(upstream, { port, detectSystemProxy: () => hop, log: (message) => send({ message }) });
    if (closing) relay.close();
    else send({ port: relay.port });
  } catch (error) {
    send({ error: error instanceof Error ? error.message : "HTTPS proxy relay failed to start" });
    input.close();
    process.stdin.destroy();
  }
});
