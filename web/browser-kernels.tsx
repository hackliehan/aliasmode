import { useEffect, useState } from "react";
import type { BrowserKernelView, KernelFamily } from "../browser-kernels.ts";
import { useTranslation } from "./i18n.tsx";

async function request(action?: { action: "install" | "delete"; id: string; confirmed?: boolean }): Promise<BrowserKernelView[]> {
  const response = await fetch("/ui/api/browser-runtimes", action && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
  });
  const body = await response.json();
  if (!response.ok || !Array.isArray(body.kernels)) throw new Error(body.error || "Browser kernels could not be loaded");
  return body.kernels;
}

const states = {
  available: "Available to download",
  installed: "Installed",
  bundled: "Provided by this device",
  downloading: "Downloading…",
} as const;

function versionLabel(kernel: BrowserKernelView): string {
  return kernel.revision ? `${kernel.version} r${kernel.revision}` : kernel.version;
}

export function BrowserKernelsPage() {
  const { t } = useTranslation();
  const [kernels, setKernels] = useState<BrowserKernelView[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const rows = await request();
        if (active) setKernels(rows);
      } catch (error) {
        if (active) setError(String((error as Error).message));
      }
      if (active) timer = setTimeout(poll, 1_000);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  const act = async (kernel: BrowserKernelView, action: "install" | "delete") => {
    if (action === "delete" && !confirm(t("Delete {name} {version}?", { name: kernel.label, version: versionLabel(kernel) }))) return;
    setError("");
    setBusy((old) => ({ ...old, [kernel.id]: true }));
    try { setKernels(await request({ action, id: kernel.id, confirmed: action === "delete" })); }
    catch (error) { setError(String((error as Error).message)); }
    finally { setBusy((old) => ({ ...old, [kernel.id]: false })); }
  };
  return <main className="library-page">
    <header className="library-header"><h1>{t("Browser kernels")}</h1></header>
    {error && <p className="library-error" role="alert">{t(error)}</p>}
    <div className="library-table-scroll">
      <table className="library-table">
        <thead><tr><th>{t("Browser")}</th><th>{t("Kernel version")}</th><th>{t("Status")}</th><th>{t("Actions")}</th></tr></thead>
        <tbody>{kernels.map((kernel) => <tr key={kernel.id}>
          <td>{kernel.label}</td>
          <td>{versionLabel(kernel)}{kernel.default && <small className="muted">{t("Default")}</small>}
            {kernel.notice && <small className="muted">{t(kernel.notice)}</small>}
          </td>
          <td>
            {t(states[kernel.state])}
            {kernel.download && <progress aria-label={t("Downloading…")} max={kernel.download.totalBytes} value={kernel.download.receivedBytes} />}
          </td>
          <td>
            {kernel.state === "available" && <button className="btn xs" disabled={busy[kernel.id]} onClick={() => void act(kernel, "install")}>{t("Download")}</button>}
            {kernel.state === "installed" && <button className="btn xs" disabled={!kernel.canDelete || busy[kernel.id]}
              title={kernel.inUse ? t("The browser kernel is in use by a profile") : undefined}
              onClick={() => void act(kernel, "delete")}>{t("Delete")}</button>}
          </td>
        </tr>)}</tbody>
      </table>
    </div>
  </main>;
}

export function BrowserKernelPicker({ family, value, onChange, disabled }: {
  family: KernelFamily;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [kernels, setKernels] = useState<BrowserKernelView[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void request().then((rows) => { if (active) setKernels(rows); }, (error: Error) => { if (active) setError(error.message); });
    return () => { active = false; };
  }, []);
  const options = kernels.filter((kernel) => kernel.family === family);
  const notice = options.find((kernel) => kernel.id === value)?.notice;
  return <label className="fld">
    <span>{t("Kernel version")}</span>
    <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled || !options.length}>
      <option value="">{t("Use browser default")}</option>
      {value && !options.some((kernel) => kernel.id === value) && <option value={value}>{value}</option>}
      {options.map((kernel) => <option key={kernel.id} value={kernel.id}>{versionLabel(kernel)} · {t(states[kernel.state])}</option>)}
    </select>
    {error && <small role="alert">{t(error)}</small>}
    {notice && <small>{t(notice)}</small>}
  </label>;
}
