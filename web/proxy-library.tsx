import { useEffect, useState } from "react";
import type { LibraryProxyView, SavedProxyCheck } from "../proxy-library-types.ts";
import { useTranslation } from "./i18n.tsx";
import { parsePastedProxy, type ParsedProxyInput } from "./proxy-input.ts";

const path = "/ui/api/proxy-library";

async function request<T>(body?: unknown, suffix = ""): Promise<T> {
  const response = await fetch(path + suffix, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok || !value.ok) throw new Error(value.error || "Proxy library request failed");
  return value;
}

export function previewProxyFingerprint(input: { proxyId: string; engine: string; chromiumRuntime?: string; platformOs: string }) {
  return request<{ seed: string; screen: string }>(input, "/fingerprint");
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const address = (p: LibraryProxyView) => `${p.host.includes(":") ? `[${p.host}]` : p.host}:${p.port}`;
const blank: ParsedProxyInput = { type: "http", host: "", port: "", user: "", pass: "" };

function useProxies() {
  const [rows, setRows] = useState<LibraryProxyView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void request<{ proxies: LibraryProxyView[] }>().then(({ proxies }) => {
      if (active) setRows(proxies);
    }).catch((error) => {
      if (active) setError(errorText(error));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);
  const update = (proxy: LibraryProxyView) => setRows((old) => [...old.filter((row) => row.id !== proxy.id), proxy]
    .sort((a, b) => a.name.localeCompare(b.name)));
  return { rows, loading, error, setError, update, remove: (id: string) => setRows((old) => old.filter((row) => row.id !== id)) };
}

function ProxyResult({ check }: { check: SavedProxyCheck | null }) {
  const { t } = useTranslation();
  if (!check) return <span className="muted">{t("Not checked")}</span>;
  const status = { working: "Working", unstable: "Unstable", failed: "Failed", unavailable: "Check unavailable" } as const;
  const reason = {
    authentication_failed: "Proxy authentication failed", timeout: "Connection timed out",
    dns_failed: "DNS lookup failed", unreachable: "Proxy is unreachable", connection_failed: "Connection failed",
    intermittent: "Intermittent connection", proxy_bypassed: "Connection bypassed the proxy", check_unavailable: "Check service unavailable",
  } as const;
  return <div className="library-result">
    <strong data-result={check.status}>{t(status[check.status])}</strong>
    {check.reason && <small>{t(reason[check.reason])}</small>}
    {check.ip && !check.timezone && <small>{t("Proxy region unavailable")}</small>}
  </div>;
}

function ProxyEditor({ previous, onSaved, onCancel }: {
  previous?: LibraryProxyView; onSaved: (proxy: LibraryProxyView) => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(previous?.name ?? "");
  const [draft, setDraft] = useState<ParsedProxyInput>(previous ? { ...blank, type: previous.type, host: previous.host, port: previous.port } : blank);
  const [pasted, setPasted] = useState("");
  const [clearCredentials, setClearCredentials] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = (key: keyof ParsedProxyInput, value: string) => setDraft((old) => ({ ...old, [key]: value }));
  const paste = () => {
    try { setDraft(parsePastedProxy(pasted, draft.type)); setPasted(""); setError(""); }
    catch (error) { setError(errorText(error)); }
  };
  const save = async () => {
    if (previous?.profiles.length && !confirm([
      t("Save this proxy for {count} linked profiles?", { count: previous.profiles.length }),
      previous.profiles.map((profile) => profile.name || profile.id).join("\n"),
    ].join("\n\n"))) return;
    setBusy(true);
    setError("");
    try {
      const { proxy } = await request<{ proxy: LibraryProxyView }>({
        action: "save", ...(previous ? { id: previous.id } : {}), name, proxy: draft, clearCredentials, confirmed: true,
      });
      onSaved(proxy);
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  };
  return <section className="library-editor" aria-label={t(previous ? "Edit proxy" : "Add proxy")}>
    <h3>{t(previous ? "Edit proxy" : "Add proxy")}</h3>
    {error && <p role="alert" className="library-error">{t(error)}</p>}
    <label className="fld"><span>{t("Name")}</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></label>
    <div className="library-fields">
      <label className="fld"><span>{t("Proxy type")}</span><select value={draft.type} onChange={(e) => field("type", e.target.value)}>
        <option value="http">HTTP</option><option value="https">HTTPS</option><option value="socks5">SOCKS5</option>
      </select></label>
      <label className="fld"><span>{t("Host")}</span><input value={draft.host} onChange={(e) => field("host", e.target.value)} /></label>
      <label className="fld"><span>{t("Port")}</span><input value={draft.port} inputMode="numeric" onChange={(e) => field("port", e.target.value)} /></label>
    </div>
    <div className="fld-row">
      <label className="fld grow"><span>{t("Proxy user")}</span><input value={draft.user} autoComplete="off" disabled={clearCredentials} onChange={(e) => field("user", e.target.value)} /></label>
      <label className="fld grow"><span>{t("Proxy pass")}</span><input type="password" autoComplete="new-password" value={draft.pass} disabled={clearCredentials} onChange={(e) => field("pass", e.target.value)} /></label>
    </div>
    {previous?.authenticated && <label className="library-clear"><input type="checkbox" checked={clearCredentials} onChange={(e) => setClearCredentials(e.target.checked)} />
      {t("Remove saved credentials")}</label>}
    <div className="library-actions">
      <label className="fld grow"><span>{t("Paste proxy to autofill")}</span><input type="password" autoComplete="off" value={pasted} onChange={(e) => setPasted(e.target.value)} /></label>
      <button type="button" className="btn" disabled={!pasted.trim() || busy} onClick={paste}>{t("Autofill")}</button>
    </div>
    <div className="library-actions">
      <button type="button" className="btn primary" disabled={busy || !draft.host.trim() || !draft.port.trim()} onClick={() => void save()}>{t("Save proxy")}</button>
      <button type="button" className="btn" disabled={busy} onClick={onCancel}>{t("Cancel")}</button>
    </div>
  </section>;
}

export function ProxyLibraryPage({ onChanged }: { onChanged: () => Promise<void> }) {
  const { t, language } = useTranslation();
  const list = useProxies();
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<LibraryProxyView | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const visible = list.rows.filter((p) => [p.name, p.type, address(p), p.check?.ip, p.check?.country, p.check?.city, p.check?.timezone]
    .some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const act = async (action: "check" | "delete", row: LibraryProxyView) => {
    if (action === "delete" && !confirm(t("Delete proxy “{name}”?", { name: row.name }))) return;
    setBusy(row.id);
    list.setError("");
    try {
      const { proxy } = await request<{ proxy?: LibraryProxyView }>({ action, id: row.id });
      if (proxy) list.update(proxy);
      else list.remove(row.id);
    } catch (error) { list.setError(errorText(error)); }
    finally { setBusy(null); }
  };
  return <main className="library-page">
    <header className="library-header"><h1>{t("Proxy library")}</h1>
      <button type="button" className="btn primary" onClick={() => setEditor("new")}>{t("Add proxy")}</button>
    </header>
    <label className="fld library-search"><span>{t("Search proxies")}</span><input value={query} type="search" onChange={(e) => setQuery(e.target.value)} /></label>
    {list.error && <p role="alert" className="library-error">{t(list.error)}</p>}
    {editor && <ProxyEditor key={editor === "new" ? "new" : editor.id} previous={editor === "new" ? undefined : editor}
      onCancel={() => setEditor(null)} onSaved={(proxy) => { list.update(proxy); setEditor(null); void onChanged().catch(() => {}); }} />}
    <div className="library-table-scroll">
      <table className="library-table">
        <thead><tr>{["Name", "Address", "Exit IP", "Region / timezone", "Status", "Last checked", "Profiles", "Actions"].map((label) => <th key={label} scope="col">{t(label)}</th>)}</tr></thead>
        <tbody>{visible.map((p) => <tr key={p.id}>
          <th scope="row">{p.name}</th><td><strong>{p.type.toUpperCase()}</strong><small>{address(p)}</small></td>
          <td>{p.check?.ip ?? "—"}</td><td>{[p.check?.country, p.check?.region, p.check?.city].filter(Boolean).join(" · ") || "—"}
            {p.check?.timezone && <small>{p.check.timezone}</small>}</td>
          <td><ProxyResult check={p.check} /></td><td>{p.check ? new Date(p.check.checkedAt).toLocaleString(language) : "—"}</td>
          <td title={p.profiles.map(({ name, id }) => name || id).join("\n")}>{p.profiles.length}</td>
          <td><div className="library-actions">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void act("check", p)}>{busy === p.id ? t("Checking…") : t("Check proxy")}</button>
            <button type="button" className="btn" disabled={busy !== null} onClick={() => setEditor(p)}>{t("Edit")}</button>
            <button type="button" className="btn" disabled={p.profiles.length > 0 || busy !== null}
              title={p.profiles.length ? t("Remove or replace this proxy in the profiles using it first") : undefined}
              onClick={() => void act("delete", p)}>{t("Delete")}</button>
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>
    {!visible.length && <p className="muted">{t(list.loading ? "Loading…" : query.trim() ? "No matching proxies" : "No proxies saved")}</p>}
  </main>;
}

export function ProxyLibraryPicker({ value, onChange, disabled, invalid }: {
  value: string | null; onChange: (proxy: LibraryProxyView | null) => void; disabled?: boolean; invalid?: boolean;
}) {
  const { t } = useTranslation();
  const list = useProxies();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);
  const proxy = list.rows.find((p) => p.id === value);
  const choices = list.rows.filter((p) => p.id === value || `${p.name} ${address(p)} ${p.type}`.toLowerCase().includes(query.trim().toLowerCase()));
  const check = async (id: string, updateFields = false) => {
    setChecking(true);
    list.setError("");
    try {
      const { proxy } = await request<{ proxy: LibraryProxyView }>({ action: "check", id });
      list.update(proxy);
      if (updateFields) onChange(proxy);
    } catch (error) { list.setError(errorText(error)); }
    finally { setChecking(false); }
  };
  const select = (next: LibraryProxyView | null) => {
    onChange(next);
    if (next && (!next.check || Date.now() - next.check.checkedAt >= 5 * 60_000)) void check(next.id, true);
  };
  return <section className="library-picker">
    <label className="fld"><span>{t("Search proxies")}</span><input type="search" value={query} disabled={disabled || checking} onChange={(e) => setQuery(e.target.value)} /></label>
    <div className="library-actions">
      <label className="fld grow"><span>{t("Proxy")}</span>
        <select value={value ?? (invalid ? "invalid" : "")} disabled={disabled || checking || list.loading} onChange={(e) => select(list.rows.find((p) => p.id === e.target.value) ?? null)}>
          <option value="">{t("No proxy")}</option>
          {invalid && <option value="invalid" disabled>{t("Invalid saved proxy")}</option>}
          {value && !proxy && <option value={value} disabled>{t(list.loading ? "Loading…" : "Proxy no longer exists")}</option>}
          {choices.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.type.toUpperCase()} · {address(p)}</option>)}
        </select>
      </label>
      <button type="button" className="btn" disabled={disabled || checking} onClick={() => setAdding(!adding)}>{t("Add proxy")}</button>
      {proxy && <button type="button" className="btn" disabled={disabled || checking} onClick={() => void check(proxy.id, true)}>
        {t(checking ? "Checking…" : "Check proxy")}</button>}
    </div>
    {list.error && <p role="alert" className="library-error">{t(list.error)}</p>}
    {proxy && <div className="library-actions">
      <ProxyResult check={proxy.check} />
      <span className="muted">{[proxy.check?.ip, proxy.check?.country, proxy.check?.timezone, proxy.check?.locale].filter(Boolean).join(" · ")}</span>
    </div>}
    {adding && <ProxyEditor onCancel={() => setAdding(false)} onSaved={(p) => { list.update(p); setAdding(false); select(p); }} />}
  </section>;
}
