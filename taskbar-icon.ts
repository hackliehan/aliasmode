import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { windowsSystemTool } from "./browser-install.ts";

/** Stable WM_CLASS / Wayland app_id for a profile's Linux browser window. */
export function linuxProfileWmClass(profileId: string): string {
  const safe = profileId.replace(/[^a-zA-Z0-9_-]/g, "");
  return `aliasmode-profile-${safe || "default"}`;
}

/** Stable Windows AppUserModelID so each profile gets its own taskbar button instead of stacking. */
export function windowsProfileAppId(profileId: string): string {
  const safe = profileId.replace(/[^a-zA-Z0-9_-]/g, "");
  return `AliasMode.Profile.${safe || "default"}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeDisplayName(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim() || "AliasMode";
}

function visualCharWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  // CJK / full-width ranges
  if (
    (cp >= 0x2e80 && cp <= 0x9fff)
    || (cp >= 0xac00 && cp <= 0xd7af)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xff00 && cp <= 0xff60)
  ) {
    return 1.85;
  }
  if (/[Il1|.,:;!'\-]/.test(ch)) return 0.65;
  if (/[MW@#%&]/.test(ch)) return 1.25;
  return 1.0;
}

function visualWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += visualCharWidth(ch);
  return w;
}

function truncateToWidth(text: string, maxUnits: number): string {
  let out = "";
  let w = 0;
  for (const ch of text) {
    const cw = visualCharWidth(ch);
    if (w + cw > maxUnits && out.length > 0) break;
    out += ch;
    w += cw;
  }
  return out || text.slice(0, 1);
}

export interface BadgeLayout {
  lines: [string] | [string, string];
  fontSizes: [number] | [number, number];
}

function fontSizeForWidth(units: number, maxSize: number, minSize: number, targetPx = 104): number {
  if (units <= 0) return maxSize;
  // Approximate bold sans-serif glyph advance (~0.62 * fontSize per ASCII unit).
  const fitted = Math.floor(targetPx / (units * 0.62));
  return Math.max(minSize, Math.min(maxSize, fitted));
}

/**
 * Split a profile name into 1 or 2 crisp lines that remain legible on a 40-56px taskbar icon.
 * Examples:
 *   "US-LEVER"  -> ["US", "LEVER"]
 *   "US-SWITCH" -> ["US", "SWITCH"]
 *   "US-GO"     -> ["US", "GO"]
 *   "JP-SONG"   -> ["JP", "SONG"]
 *   "Chat"      -> ["Chat"]
 */
export function formatBadgeLines(rawName: string): BadgeLayout {
  const name = rawName.trim() || "AM";
  const sep = name.match(/^([^-_\s/·•]+)[-_\s/·•]+(.+)$/);
  if (sep) {
    const head = sep[1]!.trim();
    const tail = sep[2]!.trim();
    if (head && tail && visualWidth(head) <= 5.5) {
      const top = truncateToWidth(head, 5.5);
      const bottom = truncateToWidth(tail, 7.8);
      return {
        lines: [top, bottom],
        fontSizes: [
          fontSizeForWidth(visualWidth(top), 24, 17, 92),
          fontSizeForWidth(visualWidth(bottom), 36, 20, 106),
        ],
      };
    }
  }

  const total = visualWidth(name);
  if (total <= 5.2) {
    return {
      lines: [name],
      fontSizes: [fontSizeForWidth(total, 42, 24, 106)],
    };
  }

  // Wrap longer unseparated names into 2 balanced lines.
  const chars = [...name];
  const half = total / 2;
  let splitIdx = 1;
  let acc = 0;
  for (let i = 0; i < chars.length; i++) {
    acc += visualCharWidth(chars[i]!);
    splitIdx = i + 1;
    if (acc >= half) break;
  }
  const line1 = truncateToWidth(chars.slice(0, splitIdx).join(""), 6.5);
  const line2 = truncateToWidth(chars.slice(splitIdx).join(""), 6.5);
  if (!line2) {
    return {
      lines: [line1],
      fontSizes: [fontSizeForWidth(visualWidth(line1), 36, 20, 106)],
    };
  }
  return {
    lines: [line1, line2],
    fontSizes: [
      fontSizeForWidth(visualWidth(line1), 28, 18, 104),
      fontSizeForWidth(visualWidth(line2), 28, 18, 104),
    ],
  };
}

/**
 * Render a 128x128 vector icon styled with a blue browser orb and a high-contrast
 * bottom pill displaying the profile name (inspired by RoxyBrowser's taskbar badges).
 */
export function renderProfileBadgeSvg(profileName: string): string {
  const layout = formatBadgeLines(profileName);
  const textElements = layout.lines.length === 1
    ? `<text x="64" y="88" text-anchor="middle" dominant-baseline="central" font-family="Noto Sans CJK SC, Ubuntu, DejaVu Sans, sans-serif" font-weight="800" font-size="${layout.fontSizes[0]}" fill="#FFFFFF" letter-spacing="-0.5">${escapeXml(layout.lines[0])}</text>`
    : [
      `<text x="64" y="68" text-anchor="middle" dominant-baseline="central" font-family="Noto Sans CJK SC, Ubuntu, DejaVu Sans, sans-serif" font-weight="700" font-size="${layout.fontSizes[0]}" fill="#FFF7ED" opacity="0.95">${escapeXml(layout.lines[0])}</text>`,
      `<text x="64" y="102" text-anchor="middle" dominant-baseline="central" font-family="Noto Sans CJK SC, Ubuntu, DejaVu Sans, sans-serif" font-weight="800" font-size="${layout.fontSizes[1]}" fill="#FFFFFF" letter-spacing="-0.5">${escapeXml(layout.lines[1])}</text>`,
    ].join("\n  ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="orb" x1="15%" y1="5%" x2="85%" y2="95%">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="50%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#1D4ED8"/>
    </linearGradient>
    <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#93C5FD" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#3B82F6" stop-opacity="0.25"/>
    </linearGradient>
    <linearGradient id="pill" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#F97316"/>
      <stop offset="100%" stop-color="#EA580C"/>
    </linearGradient>
  </defs>
  <circle cx="64" cy="54" r="50" fill="url(#orb)"/>
  <path d="M 28 32 A 42 42 0 0 1 102 36 A 34 34 0 0 0 36 44 Z" fill="url(#ring)"/>
  <circle cx="64" cy="54" r="22" fill="#FFFFFF"/>
  <rect x="4" y="48" width="120" height="76" rx="22" fill="url(#pill)" stroke="#9A3412" stroke-opacity="0.35" stroke-width="2"/>
  ${textElements}
</svg>
`;
}

export interface LinuxTaskbarEntryOptions {
  profileId: string;
  name: string;
  userDataDir: string;
  applicationsDir?: string;
}

export interface LinuxTaskbarEntryResult {
  wmClass: string;
  iconPath: string;
  desktopPath: string;
}

function defaultApplicationsDir(): string {
  const xdgDataHome = process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share");
  return join(xdgDataHome, "applications");
}

function writeFileAtomic(filePath: string, content: string): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function cleanupOldIcons(dir: string, suffix: string, keepFile: string): void {
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith("window-icon-") && entry.endsWith(suffix) && entry !== keepFile) {
        rmSync(join(dir, entry), { force: true });
      }
    }
  } catch {}
}

/**
 * Materialize a per-profile SVG badge icon and matching FreeDesktop `.desktop` entry
 * so Linux docks/taskbars (GNOME Shell, KDE, etc.) show each browser window under its
 * own labeled icon instead of collapsing every Chromium window into one generic icon.
 */
export function ensureLinuxTaskbarEntry(opts: LinuxTaskbarEntryOptions): LinuxTaskbarEntryResult {
  const wmClass = linuxProfileWmClass(opts.profileId);
  const displayName = sanitizeDisplayName(opts.name);
  const svg = renderProfileBadgeSvg(displayName);
  const hash = createHash("sha256").update(svg).digest("hex").slice(0, 8);

  mkdirSync(opts.userDataDir, { recursive: true });
  const iconFile = `window-icon-${hash}.svg`;
  const iconPath = join(opts.userDataDir, iconFile);
  writeFileAtomic(iconPath, svg);
  cleanupOldIcons(opts.userDataDir, ".svg", iconFile);

  const applicationsDir = opts.applicationsDir ?? defaultApplicationsDir();
  mkdirSync(applicationsDir, { recursive: true });
  const desktopPath = join(applicationsDir, `${wmClass}.desktop`);
  const desktopContent = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${displayName}`,
    "Comment=AliasMode browser profile",
    "Exec=true",
    `Icon=${iconPath}`,
    `StartupWMClass=${wmClass}`,
    "Terminal=false",
    "NoDisplay=true",
    "",
  ].join("\n");
  writeFileAtomic(desktopPath, desktopContent);

  return { wmClass, iconPath, desktopPath };
}

/** Build the deterministic `.ico` path for a Windows profile badge icon. */
export function windowsProfileIconPath(userDataDir: string, profileName: string): { iconFile: string; iconPath: string } {
  const displayName = sanitizeDisplayName(profileName);
  const layout = formatBadgeLines(displayName);
  const hash = createHash("sha256")
    .update(JSON.stringify({ v: 1, lines: layout.lines, fontSizes: layout.fontSizes }))
    .digest("hex")
    .slice(0, 8);
  const iconFile = `window-icon-${hash}.ico`;
  return { iconFile, iconPath: join(userDataDir, iconFile) };
}

/**
 * PowerShell helper script for Windows 10/11:
 * 1) Renders the 128x128 RGBA badge icon as a PNG-in-ICO file (cached by content hash).
 * 2) Finds visible top-level window(s) for AM_PID, sets a unique per-profile AppUserModelID
 *    (so Windows gives each profile its own separate taskbar button), sets relaunch icon/name,
 *    clears any numeric overlay badge, and prints each discovered HWND decimal integer.
 */
export function buildWindowsTaskbarScript(): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$icoPath = $env:AM_ICON_PATH
$line1 = $env:AM_LINE1
$line2 = $env:AM_LINE2
$font1 = [float]$env:AM_FONT1
$font2 = if ($env:AM_FONT2) { [float]$env:AM_FONT2 } else { 0 }
$targetPid = [int]$env:AM_PID
$appId = $env:AM_APP_ID
$displayName = $env:AM_PROFILE_NAME

if (-not (Test-Path -LiteralPath $icoPath)) {
  $bmp = New-Object System.Drawing.Bitmap(128, 128, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $orbRect = New-Object System.Drawing.Rectangle(14, 4, 100, 100)
    $orbBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-Object System.Drawing.Point(24, 8)),
      (New-Object System.Drawing.Point(104, 100)),
      [System.Drawing.Color]::FromArgb(255, 56, 189, 248),
      [System.Drawing.Color]::FromArgb(255, 29, 78, 216)
    )
    $g.FillEllipse($orbBrush, $orbRect)
    $orbBrush.Dispose()

    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $g.FillEllipse($whiteBrush, 42, 32, 44, 44)

    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 44
    $path.AddArc(4, 48, $r, $r, 180, 90)
    $path.AddArc(124 - $r, 48, $r, $r, 270, 90)
    $path.AddArc(124 - $r, 124 - $r, $r, $r, 0, 90)
    $path.AddArc(4, 124 - $r, $r, $r, 90, 90)
    $path.CloseFigure()

    $pillBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-Object System.Drawing.Point(0, 48)),
      (New-Object System.Drawing.Point(0, 124)),
      [System.Drawing.Color]::FromArgb(255, 249, 115, 22),
      [System.Drawing.Color]::FromArgb(255, 234, 88, 12)
    )
    $g.FillPath($pillBrush, $path)
    $pillPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 154, 52, 18), 2)
    $g.DrawPath($pillPen, $path)
    $pillBrush.Dispose(); $pillPen.Dispose(); $path.Dispose()

    $hasNonAscii = ($line1 + $line2) -match '[^\x00-\x7F]'
    $fontFamily = if ($hasNonAscii) { 'Microsoft YaHei UI' } else { 'Segoe UI' }
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap

    if ([string]::IsNullOrEmpty($line2)) {
      $f = New-Object System.Drawing.Font($fontFamily, $font1, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
      $g.DrawString($line1, $f, $whiteBrush, (New-Object System.Drawing.RectangleF(4, 48, 120, 76)), $sf)
      $f.Dispose()
    } else {
      $f1 = New-Object System.Drawing.Font($fontFamily, $font1, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
      $f2 = New-Object System.Drawing.Font($fontFamily, $font2, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
      $topBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(242, 255, 247, 237))
      $g.DrawString($line1, $f1, $topBrush, (New-Object System.Drawing.RectangleF(4, 51, 120, 32)), $sf)
      $g.DrawString($line2, $f2, $whiteBrush, (New-Object System.Drawing.RectangleF(4, 79, 120, 44)), $sf)
      $f1.Dispose(); $f2.Dispose(); $topBrush.Dispose()
    }
    $sf.Dispose(); $whiteBrush.Dispose()
  } finally {
    $g.Dispose()
  }

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $png = $ms.ToArray()
  $ms.Dispose()

  $out = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($out)
  $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)
  $bw.Write([Byte]128); $bw.Write([Byte]128); $bw.Write([Byte]0); $bw.Write([Byte]0)
  $bw.Write([UInt16]1); $bw.Write([UInt16]32)
  $bw.Write([UInt32]$png.Length); $bw.Write([UInt32]22)
  $bw.Write($png)
  $bw.Flush()
  $tmp = "$icoPath.$PID.tmp"
  [System.IO.File]::WriteAllBytes($tmp, $out.ToArray())
  Move-Item -LiteralPath $tmp -Destination $icoPath -Force
  $bw.Dispose(); $out.Dispose()
}

if ($targetPid -le 0) { exit 0 }

$csharp = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class AliasModeWinTaskbar {
  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore ppv);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pvar);

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Explicit)]
  struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pwszVal;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    int Commit();
  }

  [ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITaskbarList3 {
    void HrInit();
    void AddTab(IntPtr hwnd);
    void DeleteTab(IntPtr hwnd);
    void ActivateTab(IntPtr hwnd);
    void SetActiveAlt(IntPtr hwnd);
    void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
    void SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
    void SetProgressState(IntPtr hwnd, int tbpFlags);
    void RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
    void UnregisterTab(IntPtr hwndTab);
    void SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
    void SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, uint dwReserved);
    void ThumbBarAddButtons(IntPtr hwnd, uint cButtons, IntPtr pButtons);
    void ThumbBarUpdateButtons(IntPtr hwnd, uint cButtons, IntPtr pButtons);
    void ThumbBarSetImageList(IntPtr hwnd, IntPtr himl);
    void SetOverlayIcon(IntPtr hwnd, IntPtr hIcon, [MarshalAs(UnmanagedType.LPWStr)] string pszDescription);
  }

  [ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
  class TaskbarList {}

  static void SetStringProp(IPropertyStore store, Guid fmtid, uint pid, string val) {
    var key = new PROPERTYKEY { fmtid = fmtid, pid = pid };
    var pv = new PROPVARIANT { vt = 31 /* VT_LPWSTR */, pwszVal = Marshal.StringToCoTaskMemUni(val) };
    try { store.SetValue(ref key, ref pv); }
    finally { PropVariantClear(ref pv); }
  }

  public static long[] Apply(int targetPid, string appId, string displayName, string icoPath) {
    var found = new List<IntPtr>();
    EnumWindows((hwnd, _) => {
      if (!IsWindowVisible(hwnd)) return true;
      if (GetWindow(hwnd, 4 /* GW_OWNER */) != IntPtr.Zero) return true;
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      if ((int)pid == targetPid) found.Add(hwnd);
      return true;
    }, IntPtr.Zero);

    if (found.Count == 0) return new long[0];

    var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    var appUserModelGuid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    ITaskbarList3 taskbar = null;
    try { taskbar = (ITaskbarList3)new TaskbarList(); taskbar.HrInit(); } catch {}

    var result = new long[found.Count];
    for (int i = 0; i < found.Count; i++) {
      var hwnd = found[i];
      result[i] = hwnd.ToInt64();
      try {
        IPropertyStore store;
        if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) == 0 && store != null) {
          SetStringProp(store, appUserModelGuid, 5, appId);
          SetStringProp(store, appUserModelGuid, 4, displayName);
          SetStringProp(store, appUserModelGuid, 3, icoPath + ",0");
          store.Commit();
          Marshal.ReleaseComObject(store);
        }
      } catch {}
      try { if (taskbar != null) taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, ""); } catch {}
    }
    if (taskbar != null) { try { Marshal.ReleaseComObject(taskbar); } catch {} }
    return result;
  }
}
'@
Add-Type -TypeDefinition $csharp -Language CSharp

for ($attempt = 0; $attempt -lt 30; $attempt++) {
  $hwnds = [AliasModeWinTaskbar]::Apply($targetPid, $appId, $displayName, $icoPath)
  if ($hwnds.Length -gt 0) {
    foreach ($h in $hwnds) { Write-Output $h }
    break
  }
  Start-Sleep -Milliseconds 150
}
`.trim();
}

export interface WindowsTaskbarIconHandle {
  release(): void;
}

export interface WindowsTaskbarIconOptions {
  profileId: string;
  name: string;
  pid: number;
  userDataDir: string;
}

let winUser32: {
  LoadImageW: (hInst: number, name: Buffer, type: number, cx: number, cy: number, fuLoad: number) => number | bigint;
  SendMessageW: (hwnd: number | bigint, msg: number, wParam: number | bigint, lParam: number | bigint) => number | bigint;
  DestroyIcon: (hIcon: number | bigint) => boolean;
} | null | undefined;

async function loadWinUser32() {
  if (winUser32 !== undefined) return winUser32;
  if (process.platform !== "win32") {
    winUser32 = null;
    return null;
  }
  try {
    const { dlopen, FFIType } = await import("bun:ffi");
    const lib = dlopen("user32.dll", {
      LoadImageW: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.u32],
        returns: FFIType.ptr,
      },
      SendMessageW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
        returns: FFIType.ptr,
      },
      DestroyIcon: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
    });
    winUser32 = lib.symbols as unknown as NonNullable<typeof winUser32>;
  } catch {
    winUser32 = null;
  }
  return winUser32;
}

/**
 * Render and apply a per-profile labeled taskbar icon + separate Windows AppUserModelID.
 * Holds the Win32 HICON handles in this long-lived process until `release()` is called on
 * browser exit, so Windows never invalidates the taskbar icon when the short PowerShell helper ends.
 */
export async function applyWindowsTaskbarIcon(opts: WindowsTaskbarIconOptions): Promise<WindowsTaskbarIconHandle | null> {
  if (process.platform !== "win32" || !Number.isInteger(opts.pid) || opts.pid <= 0) return null;
  const displayName = sanitizeDisplayName(opts.name);
  const layout = formatBadgeLines(displayName);
  mkdirSync(opts.userDataDir, { recursive: true });
  const { iconFile, iconPath } = windowsProfileIconPath(opts.userDataDir, displayName);
  const encoded = Buffer.from(buildWindowsTaskbarScript(), "utf16le").toString("base64");

  const child = Bun.spawn(
    [windowsSystemTool("powershell.exe"), "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
    {
      stdout: "pipe",
      stderr: "ignore",
      env: {
        ...process.env,
        AM_ICON_PATH: iconPath,
        AM_LINE1: layout.lines[0],
        AM_LINE2: layout.lines[1] ?? "",
        AM_FONT1: String(layout.fontSizes[0]),
        AM_FONT2: String(layout.fontSizes[1] ?? ""),
        AM_PID: String(opts.pid),
        AM_APP_ID: windowsProfileAppId(opts.profileId),
        AM_PROFILE_NAME: displayName,
      },
    },
  );

  const timeout = setTimeout(() => { try { child.kill(); } catch {} }, 12_000);
  let stdout = "";
  try {
    stdout = await new Response(child.stdout).text();
    await child.exited;
  } finally {
    clearTimeout(timeout);
  }
  cleanupOldIcons(opts.userDataDir, ".ico", iconFile);

  if (!existsSync(iconPath)) return null;
  const hwnds = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line))
    .map((line) => BigInt(line));
  if (hwnds.length === 0) return null;

  const user32 = await loadWinUser32();
  if (!user32) return null;

  const IMAGE_ICON = 1;
  const LR_LOADFROMFILE = 0x0010;
  const WM_SETICON = 0x0080;
  const ICON_SMALL = 0;
  const ICON_BIG = 1;
  const widePath = Buffer.from(`${iconPath}\0`, "utf16le");
  const bigIcon = user32.LoadImageW(0, widePath, IMAGE_ICON, 48, 48, LR_LOADFROMFILE);
  const smallIcon = user32.LoadImageW(0, widePath, IMAGE_ICON, 32, 32, LR_LOADFROMFILE);
  const handles: Array<number | bigint> = [];
  if (bigIcon) handles.push(bigIcon);
  if (smallIcon) handles.push(smallIcon);
  if (handles.length === 0) return null;

  for (const hwnd of hwnds) {
    if (bigIcon) user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, bigIcon);
    if (smallIcon) user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, smallIcon);
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      for (const h of handles) {
        try { user32.DestroyIcon(h); } catch {}
      }
    },
  };
}
