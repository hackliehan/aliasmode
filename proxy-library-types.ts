import type { ProxyCheckResult } from "./proxy-check.ts";
import type { ProxySpec } from "./types.ts";

export interface SavedProxyCheck extends ProxyCheckResult {
  checkedAt: number;
  timezone?: string;
  locale?: string;
}

export interface LibraryProxy {
  id: string;
  name: string;
  spec: ProxySpec;
  revision: number;
  check: SavedProxyCheck | null;
}

export interface LibraryProxyView extends Omit<LibraryProxy, "spec"> {
  type: ProxySpec["type"];
  host: string;
  port: string;
  authenticated: boolean;
  profiles: { id: string; name: string }[];
}

export type LibraryProxyPreflight =
  | { ok: true; result: ProxyCheckResult }
  | {
    ok: false;
    type: ProxySpec["type"];
    result: ProxyCheckResult;
    alternative?: { type: ProxySpec["type"]; result: ProxyCheckResult };
  };
