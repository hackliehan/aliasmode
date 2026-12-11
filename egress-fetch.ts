import { windowsSystemTool } from "./browser-install.ts";

/** Run egress probes with explicit routing so ambient proxy variables cannot
 * override a loopback relay or change the direct comparison. */
export async function egressFetch(input: string | URL | Request, init?: RequestInit & { proxy?: string }): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported egress URL");
  const curl = process.platform === "win32" ? windowsSystemTool("curl.exe") : process.platform === "darwin" ? "/usr/bin/curl" : "curl";
  const route = init?.proxy ? ["--noproxy", "", "--proxy", init.proxy] : ["--noproxy", "*"];
  const proc = Bun.spawn([
    curl, "-q", "--silent", "--max-time", "15", "--max-filesize", "1048576",
    ...route, "--write-out", "\n%{http_code} %{http_connect}", "--", url.href,
  ], { stdout: "pipe", stderr: "ignore", ...(init?.signal ? { signal: init.signal } : {}) });
  const [body, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  const split = body.lastIndexOf("\n");
  const [status, tunnel] = body.slice(split + 1).split(" ").map(Number);
  if (tunnel === 407) return new Response(null, { status: 407 });
  if (code !== 0 || !status || status < 200 || status > 599) throw new Error(code === 28 ? "egress request timed out" : "egress request failed");
  return new Response([204, 205, 304].includes(status) ? null : body.slice(0, split), { status });
}
