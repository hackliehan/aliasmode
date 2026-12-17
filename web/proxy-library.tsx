import { useEffect, useRef, useState } from "react";
import type { LibraryProxyPreflight, LibraryProxyView, SavedProxyCheck } from "../proxy-library-types.ts";
import { useTranslation } from "./i18n.tsx";
import { parsePastedProxy, proxyTypeLabel, type ParsedProxyInput } from "./proxy-input.ts";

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

export async function deleteLibraryProxy(id: string, confirmed = false): Promise<void> {
  await request({ action: "delete", id, confirmed });
}

function confirmDeleteLibraryProxy(
  proxy: Pick<LibraryProxyView, "name" | "host" | "port" | "profiles">,
  t: (key: string, values?: Record<string, string | number>) => string,
): boolean {
  if (proxy.profiles.length) {
    return confirm([
      t("Delete this proxy and remove it from {count} linked profiles?", { count: proxy.profiles.length }),
      proxy.profiles.map((profile) => profile.name || profile.id).join("\n"),
    ].join("\n\n"));
  }
  return confirm(t("Delete proxy {name}?", { name: proxy.name || `${proxy.host.includes(":") ? `[${proxy.host}]` : proxy.host}:${proxy.port}` }));
}

export function ProxyEditor({ previous, onSaved, onDeleted, onCancel }: {
  previous?: LibraryProxyView;
  onSaved: (proxy: LibraryProxyView) => void;
  onDeleted?: (id: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(previous?.name ?? "");
  const [draft, setDraft] = useState<ParsedProxyInput>(previous ? { ...blank, type: previous.type, host: previous.host, port: previous.port } : blank);
  const [pasted, setPasted] = useState("");
  const [clearCredentials, setClearCredentials] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [preflightHint, setPreflightHint] = useState<Extract<LibraryProxyPreflight, { ok: false }> | null>(null);
  const [error, setError] = useState("");
  const checkGeneration = useRef(0);
  const resetPreflight = () => { checkGeneration.current++; setPreflightHint(null); };
  const field = (key: keyof ParsedProxyInput, value: string) => {
    resetPreflight();
    setDraft((old) => ({ ...old, [key]: value }));
  };
  const paste = () => {
    try { resetPreflight(); setDraft(parsePastedProxy(pasted, draft.type)); setPasted(""); setError(""); }
    catch (error) { setError(errorText(error)); }
  };
  const connectionChanged = !previous
    || draft.type !== previous.type
    || draft.host.trim() !== previous.host
    || draft.port.trim() !== previous.port
    || !!draft.user || !!draft.pass || clearCredentials;
  const save = async (force = false) => {
    setError("");
    setPreflightHint(null);
    if (!force && connectionChanged) {
      const generation = ++checkGeneration.current;
      setBusy(true);
      setChecking(true);
      try {
        const { preflight } = await request<{ preflight: LibraryProxyPreflight }>({
          action: "preflight", ...(previous ? { id: previous.id } : {}), proxy: draft, clearCredentials,
        });
        if (generation !== checkGeneration.current) return;
        if (!preflight.ok) {
          setPreflightHint(preflight);
          return;
        }
      } catch {
        // A check that cannot run never blocks saving; save below still validates input.
      } finally {
        if (generation === checkGeneration.current) { setChecking(false); setBusy(false); }
      }
    }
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
  const remove = async () => {
    if (!previous || !onDeleted) return;
    if (!confirmDeleteLibraryProxy(previous, t)) return;
    setBusy(true);
    setError("");
    try {
      await deleteLibraryProxy(previous.id, true);
      onDeleted(previous.id);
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
    {previous?.authenticated && <label className="library-clear"><input type="checkbox" checked={clearCredentials} onChange={(e) => { resetPreflight(); setClearCredentials(e.target.checked); }} />
      {t("Remove saved credentials")}</label>}
    <div className="library-actions">
      <label className="fld grow"><span>{t("Paste proxy to autofill")}</span><input type="password" autoComplete="off" value={pasted} onChange={(e) => setPasted(e.target.value)} /></label>
      <button type="button" className="btn" disabled={!pasted.trim() || busy} onClick={paste}>{t("Autofill")}</button>
    </div>
    {preflightHint && (
      <div className="modal-err proxy-type-hint" role="alert">
        <span>
          <strong>{t("Proxy did not connect as {type}.", { type: proxyTypeLabel(preflightHint.type) })}</strong>{" "}
          {preflightHint.alternative
            ? t("It works as {other}.", { other: proxyTypeLabel(preflightHint.alternative.type) })
            : t("Check the proxy details.")}
        </span>
        <span className="proxy-type-actions">
          {preflightHint.alternative && (
            <button type="button" className="btn sm primary" disabled={busy}
              onClick={() => field("type", preflightHint.alternative!.type)}>
              {t("Use {type}", { type: proxyTypeLabel(preflightHint.alternative.type) })}
            </button>
          )}
          <button type="button" className="btn sm" disabled={busy} onClick={() => void save(true)}>{t("Save anyway")}</button>
        </span>
      </div>
    )}
    <div className="library-actions">
      <button type="button" className="btn primary" disabled={busy || !draft.host.trim() || !draft.port.trim()} onClick={() => void save()}>
        {busy ? (checking ? t("Checking proxy…") : t("Saving…")) : t("Save proxy")}
      </button>
      <button type="button" className="btn" disabled={busy} onClick={onCancel}>{t("Cancel")}</button>
      {previous && onDeleted && (
        <button type="button" className="btn proxy-delete" disabled={busy} onClick={() => void remove()}>{t("Delete proxy")}</button>
      )}
    </div>
  </section>;
}

export async function findLibraryProxy(id: string) {
  const { proxies } = await request<{ proxies: LibraryProxyView[] }>();
  const entry = proxies.find(p => p.id === id);
  if (!entry) throw new Error("Proxy no longer exists");
  return entry;
}

export function ProxyLibraryPicker({ value, onChange, disabled, invalid }: {
  value: string | null; onChange: (proxy: LibraryProxyView | null) => void; disabled?: boolean; invalid?: boolean;
}) {
  const { t } = useTranslation();
  const list = useProxies();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);
  const [deleting, setDeleting] = useState(false);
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
  const removeSelected = async () => {
    if (!proxy || !confirmDeleteLibraryProxy(proxy, t)) return;
    setDeleting(true);
    list.setError("");
    try {
      await deleteLibraryProxy(proxy.id, true);
      list.remove(proxy.id);
      onChange(null);
    } catch (error) { list.setError(errorText(error)); }
    finally { setDeleting(false); }
  };
  const select = (next: LibraryProxyView | null) => {
    onChange(next);
    if (next && (!next.check || Date.now() - next.check.checkedAt >= 5 * 60_000)) void check(next.id, true);
  };
  return <section className="library-picker">
    <label className="fld"><span>{t("Search proxies")}</span><input type="search" value={query} disabled={disabled || checking || deleting} onChange={(e) => setQuery(e.target.value)} /></label>
    <div className="library-actions">
      <label className="fld grow"><span>{t("Proxy")}</span>
        <select value={value ?? (invalid ? "invalid" : "")} disabled={disabled || checking || deleting || list.loading} onChange={(e) => select(list.rows.find((p) => p.id === e.target.value) ?? null)}>
          <option value="">{t("No proxy")}</option>
          {invalid && <option value="invalid" disabled>{t("Invalid saved proxy")}</option>}
          {value && !proxy && <option value={value} disabled>{t(list.loading ? "Loading…" : "Proxy no longer exists")}</option>}
          {choices.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.type.toUpperCase()} · {address(p)}</option>)}
        </select>
      </label>
      <button type="button" className="btn" disabled={disabled || checking || deleting} onClick={() => setAdding(!adding)}>{t("Add proxy")}</button>
      {proxy && <button type="button" className="btn" disabled={disabled || checking || deleting} onClick={() => void check(proxy.id, true)}>
        {t(checking ? "Checking…" : "Check proxy")}</button>}
      {proxy && <button type="button" className="btn proxy-delete" disabled={disabled || checking || deleting} onClick={() => void removeSelected()}>
        {t("Delete proxy")}</button>}
    </div>
    {list.error && <p role="alert" className="library-error">{t(list.error)}</p>}
    {proxy && <div className="library-actions">
      <ProxyResult check={proxy.check} />
      <span className="muted">{[proxy.check?.ip, proxy.check?.country, proxy.check?.timezone, proxy.check?.locale].filter(Boolean).join(" · ")}</span>
    </div>}
    {adding && <ProxyEditor onCancel={() => setAdding(false)} onSaved={(p) => { list.update(p); setAdding(false); select(p); }} />}
  </section>;
}
