import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildWindowsTaskbarScript,
  ensureLinuxTaskbarEntry,
  formatBadgeLines,
  linuxProfileWmClass,
  renderProfileBadgeSvg,
  windowsProfileAppId,
  windowsProfileIconPath,
} from "./taskbar-icon.ts";

test("linuxProfileWmClass and windowsProfileAppId build deterministic safe IDs", () => {
  expect(linuxProfileWmClass("1lgwowod")).toBe("aliasmode-profile-1lgwowod");
  expect(linuxProfileWmClass("bad/id..1")).toBe("aliasmode-profile-badid1");
  expect(windowsProfileAppId("1lgwowod")).toBe("AliasMode.Profile.1lgwowod");
  expect(windowsProfileAppId("bad/id..1")).toBe("AliasMode.Profile.badid1");
});

test("formatBadgeLines splits hyphenated country-node names into two clear lines", () => {
  expect(formatBadgeLines("US-LEVER").lines).toEqual(["US", "LEVER"]);
  expect(formatBadgeLines("US-SWITCH").lines).toEqual(["US", "SWITCH"]);
  expect(formatBadgeLines("US-GATE").lines).toEqual(["US", "GATE"]);
  expect(formatBadgeLines("US-GO").lines).toEqual(["US", "GO"]);
  expect(formatBadgeLines("JP-SONG").lines).toEqual(["JP", "SONG"]);
  expect(formatBadgeLines("Chat").lines).toEqual(["Chat"]);
});

test("renderProfileBadgeSvg produces valid escaped SVG with the profile label", () => {
  const svg = renderProfileBadgeSvg("US-LEVER");
  expect(svg).toContain("<svg ");
  expect(svg).toContain(">US</text>");
  expect(svg).toContain(">LEVER</text>");
  expect(renderProfileBadgeSvg("A&B")).toContain("A&amp;B");
});

test("ensureLinuxTaskbarEntry writes icon and desktop file and rotates icon path on rename", () => {
  const root = mkdtempSync(join(tmpdir(), "am-taskbar-icon-"));
  try {
    const profileDir = join(root, "profile");
    const appsDir = join(root, "applications");

    const first = ensureLinuxTaskbarEntry({
      profileId: "1lgwowod",
      name: "US-LEVER",
      userDataDir: profileDir,
      applicationsDir: appsDir,
    });
    expect(first.wmClass).toBe("aliasmode-profile-1lgwowod");
    expect(existsSync(first.iconPath)).toBe(true);
    expect(existsSync(first.desktopPath)).toBe(true);
    const desktop = readFileSync(first.desktopPath, "utf8");
    expect(desktop).toContain("Name=US-LEVER\n");
    expect(desktop).toContain(`Icon=${first.iconPath}\n`);
    expect(desktop).toContain("StartupWMClass=aliasmode-profile-1lgwowod\n");
    expect(desktop).toContain("Exec=true\n");
    expect(desktop).toContain("NoDisplay=true\n");

    const second = ensureLinuxTaskbarEntry({
      profileId: "1lgwowod",
      name: "US-RENAMED",
      userDataDir: profileDir,
      applicationsDir: appsDir,
    });
    expect(second.iconPath).not.toBe(first.iconPath);
    expect(existsSync(second.iconPath)).toBe(true);
    expect(readdirSync(profileDir).filter((f) => f.startsWith("window-icon-"))).toHaveLength(1);
    expect(readFileSync(second.desktopPath, "utf8")).toContain("Name=US-RENAMED\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("windowsProfileIconPath rotates hash on rename and Windows script covers ICO + AppUserModelID", () => {
  const a = windowsProfileIconPath("/tmp/p", "US-LEVER");
  const b = windowsProfileIconPath("/tmp/p", "US-SWITCH");
  expect(a.iconFile).toMatch(/^window-icon-[0-9a-f]{8}\.ico$/);
  expect(a.iconFile).not.toBe(b.iconFile);
  const script = buildWindowsTaskbarScript();
  expect(script).toContain("SHGetPropertyStoreForWindow");
  expect(script).toContain("SetOverlayIcon");
  expect(script).toContain("Microsoft YaHei UI");
});
