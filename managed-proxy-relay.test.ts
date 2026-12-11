import { expect, mock, test } from "bun:test";
import { ProfileProxyRelays } from "./managed-proxy-relay.ts";
import type { ProxyRelay, UpstreamProxy } from "./proxy-relay.ts";

const upstream = (port: number): UpstreamProxy => ({ type: "https", host: "localhost", port, user: "fixture", pass: "fixture" });

test("A relay crash restores its original port and upstream without touching the second profile", async () => {
  const openings: Array<{ upstream: UpstreamProxy; port?: number; exit?: () => void; close: ReturnType<typeof mock> }> = [];
  const relays = new ProfileProxyRelays(() => {}, () => false, async (proxy, options) => {
    const close = mock();
    openings.push({ upstream: proxy, port: options?.port, exit: options?.onUnexpectedExit, close });
    return { port: options?.port ?? 51000 + openings.length, close };
  });
  const first = await relays.start("first", upstream(8081));
  const second = await relays.start("second", upstream(8082));
  openings[0]!.exit?.();
  expect(relays.status("first")).toBe("recovering");
  expect(relays.status("second")).toBeUndefined();
  await Bun.sleep(180);
  expect(openings).toHaveLength(3);
  expect(openings[2]?.port).toBe(first.port);
  expect(openings[2]?.upstream).toEqual(upstream(8081));
  expect(openings[1]?.close).not.toHaveBeenCalled();
  expect(second.port).toBe(51002);
  expect(relays.status("first")).toBeUndefined();
  relays.close("first");
  openings[2]!.exit?.();
  relays.close("second");
  expect(relays.has("first")).toBe(false);
});

test("Stopping cancels scheduled recovery and rebinding is bounded when the port is occupied", async () => {
  let exited: (() => void) | undefined;
  let calls = 0;
  let stopping = false;
  const relays = new ProfileProxyRelays(() => {}, () => stopping, async (_proxy, options): Promise<ProxyRelay> => {
    calls++;
    if (options?.port) throw new Error("port occupied");
    exited = options?.onUnexpectedExit;
    return { port: 51001, close() {} };
  });
  await relays.start("one", upstream(8081));
  exited?.();
  stopping = true;
  await Bun.sleep(150);
  expect(calls).toBe(1);
  relays.close("one");
  stopping = false;
  await relays.start("one", upstream(8081));
  exited?.();
  await Bun.sleep(850);
  expect(calls).toBe(5);
  expect(relays.status("one")).toBe("failed");
  relays.close("one");
});
