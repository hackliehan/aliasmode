import { useEffect, useState } from "react";
import { syncRequest } from "./api.ts";

export function ServerField({ url, change }: { url: string; change: (url: string) => void }) {
  return <label>服务端 URL
    <input type="text" autoCapitalize="none" spellCheck={false} autoComplete="off"
      placeholder="https://sync.example.com" value={url} onChange={e => change(e.target.value)} />
  </label>;
}

export function SkillsFields({ user, password, onUser, onPassword }: {
  user: string; password: string; onUser: (v: string) => void; onPassword: (v: string) => void;
}) {
  return <>
    <label>Skills 账号<input type="text" required autoComplete="username" value={user} onChange={e => onUser(e.target.value)} /></label>
    <label>Skills 密码<input type="password" required autoComplete="current-password" value={password} onChange={e => onPassword(e.target.value)} /></label>
  </>;
}

type Counts = { profiles: number; proxies: number; groups: number; presets: number };
type Status = { url: string; revision: number; local: Counts; remote: { revision: number; counts?: Counts; updated?: string } };

export function LakeSyncPage({ onChanged }: { onChanged: () => unknown }) {
  const [status, setStatus] = useState<Status>();
  const [url, setUrl] = useState("");
  const [loggedIn, setLoggedIn] = useState(false);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const run = async (action: string) => {
    if (busy) return;
    if (action === "upload" && !confirm("用本机当前配置更新云端快照？已删除的项目将从云端移除。")) return;
    if (action === "download" && !confirm("云端将更新相同 ID 的配置和代理、同名预设。本机独有的项目和网站登录状态会保留。请先关闭相关浏览器窗口。")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (["settings", "connect", "logout"].includes(action)) {
        const saved = await syncRequest(action, url, user, password);
        setUrl(saved.url || "");
        setLoggedIn(saved.loggedIn);
        setPassword("");
        if (!saved.loggedIn) { setStatus(undefined); return; }
        action = "status";
      }
      const result = await syncRequest(action);
      setStatus(result);
      if (action === "download") await onChanged();
      setNotice(action === "download" ? "已合并到本机" : action === "upload" ? "已上传加密快照" : "已连接");
    } catch (e) {
      setError((e as Error).message);
      const saved = await syncRequest("settings").catch(() => null);
      if (!saved?.loggedIn) { setLoggedIn(false); setStatus(undefined); }
    }
    finally { setBusy(false); }
  };
  useEffect(() => { void run("settings"); }, []);
  const stale = status && status.remote.revision > status.revision;
  return <main className="library-page">
    <section className="lake-panel">
      <h2>私有云同步</h2>
      <p>在设备间同步浏览器配置、指纹、分组和代理（含代理密码）。本机加密后上传。网站账号密码、Cookie、历史记录与扩展不会同步。</p>
      {loggedIn ? <div className="lake-actions">
        <strong>{url}</strong>
        <button className="btn" type="button" disabled={busy} onClick={() => void run("logout")}>退出私有云</button>
        {!status && <button className="btn" disabled={busy} onClick={() => void run("status")}>重试</button>}
      </div> : <form className="auth-form" onSubmit={e => { e.preventDefault(); void run("connect"); }}>
        <ServerField url={url} change={v => { setUrl(v); setPassword(""); }} />
        <SkillsFields user={user} password={password} onUser={setUser} onPassword={setPassword} />
        <button className="btn primary" type="submit" disabled={busy || !url.trim()}>登录私有云</button>
      </form>}
      {error && <p className="library-error" role="alert">{error}</p>}
      <p role="status">{busy ? "处理中…" : notice}</p>
      {status && loggedIn && url === status.url && <>
        <table className="library-table"><thead><tr><th>位置</th><th>配置</th><th>代理</th><th>分组</th><th>预设</th></tr></thead>
          <tbody>{[status.local, status.remote.counts].map((c, i) => <tr key={i}>
            <td>{i === 0 ? "本机" : "云端 · v" + status.remote.revision}</td>
            <td>{c?.profiles ?? "—"}</td><td>{c?.proxies ?? "—"}</td><td>{c?.groups ?? "—"}</td><td>{c?.presets ?? "—"}</td>
          </tr>)}</tbody>
        </table>
        <p>{status.remote.updated ? "云端更新于 " + new Date(status.remote.updated).toLocaleString() : "云端为空，请在有配置的设备上首次上传。"}</p>
        <p>{stale ? "云端有更新，请先下载合并，再上传本机的修改。" : "手动同步。切换设备前上传最新修改，在另一台设备上下载合并。"}</p>
        <div className="lake-actions">
          <button className="btn primary" disabled={busy || stale} onClick={() => void run("upload")}>上传到云端</button>
          <button className="btn" disabled={busy || !status.remote.revision} onClick={() => void run("download")}>下载并合并</button>
          <button className="btn" disabled={busy} onClick={() => void run("status")}>刷新状态</button>
        </div>
      </>}
    </section>
  </main>;
}
