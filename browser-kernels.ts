import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ALIASMODE_CHROMIUM_VERSION, cloakBrowser, currentAliasModeChromium, supportsChromium155Host,
  type PinnedRuntime,
} from "./aliasmode-chromium.ts";
import { CLOAKBROWSER_MACOS_VERSION, CLOAKBROWSER_VERSION } from "./browser-install.ts";
import { FIREFOX_156_RELEASES, type ReleasePin } from "./browser-kernel-pins.ts";
import {
  FIREFOX_R1_BUILDS, FIREFOX_RUNTIME_VERSION, firefoxBuildForHost, firefoxReleaseArchiveUrl, type FirefoxRuntimeBuild,
} from "./firefox-install.ts";
import type { Profile } from "./types.ts";
import type { RuntimeDownload } from "./runtime-download.ts";

export type KernelFamily = PinnedRuntime["runtime"];
export type BrowserKernel = PinnedRuntime & {
  version: string;
  revision?: number;
  default: boolean;
  notice?: "Canvas may change when this browser restarts";
};

export interface BrowserKernelView {
  id: string;
  family: KernelFamily;
  label: string;
  version: string;
  revision?: number;
  notice?: BrowserKernel["notice"];
  default: boolean;
  state: "available" | "installed" | "bundled" | "downloading";
  canDelete: boolean;
  inUse: boolean;
  download?: RuntimeDownload;
}

export function kernelFamily(profile: Pick<Profile, "engine" | "chromiumRuntime">): KernelFamily {
  return profile.engine === "firefox" ? "firefox" : profile.chromiumRuntime ?? "cloakbrowser";
}

const CHROMIUM_155 = "155.0.8059.85";
const CHROMIUM_155_PINS: Record<string, ReleasePin> = {
  "darwin-arm64": [159506881, "5723d95c1d13e5efa6eba581ff799472cb9f4042a6a46961f43ba7eac7f78084", "cb03f4622ea0dbbcb4fc0a5b8a2a3d63ed2e59f427230d4dcb6d494fdabf1744"],
  "linux-x64": [197916653, "86e6c4304161ece6628ceb79eb6c9e5f57a148f5bec211753b8b4399319220d0", "a49eb6c62fe794d9cf32d14ddfd59731a96074af02e5563da7b7fc800ffce2f1"],
  "win32-x64": [203517665, "52ab2c6a616813bd95f5473fd73c492b7ee333ae4f0e57c4a366da956b2a7b8c", "0ef4de1bef7c12534031318e07ac89fa7942916a3abc89057985aafefbca619f"],
};

const FIREFOX_156 = "156.0.1-beta.36";
const R1_SIZES: Record<string, number> = {
  "darwin-arm64": 159108846, "darwin-x64": 167143088, "linux-x64": 168523264, "win32-x64": 184213842,
};

const FIREFOX_SIZES: Record<string, number> = {
  "darwin-arm64": 159120808, "darwin-x64": 167148304, "linux-x64": 168543976, "win32-x64": 184233753,
};

function firefoxKernel(build: FirefoxRuntimeBuild, version: string, revision: number, size: number): BrowserKernel {
  const release = `aliasmode-runtime-${version}-r${revision}`;
  return {
    label: "AliasMode Firefox", runtime: "firefox", version, revision, default: version === FIREFOX_RUNTIME_VERSION && revision === 2,
    ...(version === FIREFOX_156 && revision < 14 ? { notice: "Canvas may change when this browser restarts" as const } : {}),
    dir: `firefox-${version}-r${revision}`, url: firefoxReleaseArchiveUrl(build, version, release), size,
    archiveRoot: "", executable: build.executablePath, archiveSha256: build.archiveSha256, executableSha256: build.executableSha256,
  };
}

function historicalChromium(current: PinnedRuntime, revision: number, pin: ReleasePin): BrowserKernel {
  const [size, archiveSha256, executableSha256] = pin;
  const release = `${CHROMIUM_155}-aliasmode.${revision}`;
  const filename = current.url.split("/").at(-1)!.replace(ALIASMODE_CHROMIUM_VERSION, CHROMIUM_155);
  return {
    ...current, label: "AliasMode Chromium", version: CHROMIUM_155, revision, default: false, dir: `chromium-${release}`,
    url: `https://github.com/aliasmode/aliasmode-chromium/releases/download/v${release}/${filename}`,
    archiveRoot: current.archiveRoot.replace(ALIASMODE_CHROMIUM_VERSION, CHROMIUM_155),
    size, archiveSha256, executableSha256,
  };
}

export function compareKernelBuilds(left: BrowserKernel, right: BrowserKernel): number {
  const leftParts = left.version.match(/\d+/g)?.map(Number) ?? [];
  const rightParts = right.version.match(/\d+/g)?.map(Number) ?? [];
  for (let i = 0; i < Math.max(leftParts.length, rightParts.length); i++) {
    const difference = (leftParts[i] ?? 0) - (rightParts[i] ?? 0);
    if (difference) return difference;
  }
  return (left.revision ?? 0) - (right.revision ?? 0);
}

export function browserKernelCatalog(platform: NodeJS.Platform, arch: string): BrowserKernel[] {
  const kernels: BrowserKernel[] = [];
  const host = `${platform}-${arch}`;
  if (supportsChromium155Host(platform, arch)) {
    const current = currentAliasModeChromium(platform, arch);
    kernels.push({ ...current, label: "AliasMode Chromium", version: ALIASMODE_CHROMIUM_VERSION, revision: 1, default: true });
    const pin = CHROMIUM_155_PINS[host];
    if (pin) kernels.push(historicalChromium(current, 5, pin));
    if (host === "win32-x64") {
      kernels.push(historicalChromium(current, 4, [
        203519527, "cfea275e4b7f3274b701e64c0483b46cbf6cd12ead9a6cfda6ff77b2680e7a23",
        "0ef4de1bef7c12534031318e07ac89fa7942916a3abc89057985aafefbca619f",
      ]));
    }
  }
  const cloak = cloakBrowser(platform, arch);
  if (cloak) kernels.push({
    ...cloak, version: platform === "darwin" ? CLOAKBROWSER_MACOS_VERSION : CLOAKBROWSER_VERSION, default: true,
  });
  if (cloak && host === "darwin-arm64") {
    const version = "142.0.7444.175";
    kernels.push({
      ...cloak, version, default: false, dir: `cloakbrowser-${version}`,
      url: `https://github.com/CloakHQ/CloakBrowser/releases/download/chromium-v${version}/cloakbrowser-darwin-arm64.tar.gz`,
      size: 144304310,
      archiveSha256: "7d88b47b747a0e2f60656a2a0d8adba334c68238fa73a32ed3c53e5a0779513b",
      executableSha256: "c36e9c0a95446894a64ba932c1fa34e310e9b9ac61102ceca1e17001d81e8b53",
    });
  }
  if (FIREFOX_SIZES[host]) {
    const build = firefoxBuildForHost(platform, arch);
    kernels.push(firefoxKernel(build, FIREFOX_RUNTIME_VERSION, 2, FIREFOX_SIZES[host]));
    const previous = FIREFOX_R1_BUILDS.find(b => b.platform === platform && b.arch === arch);
    if (previous && R1_SIZES[host]) kernels.push(firefoxKernel(previous, FIREFOX_RUNTIME_VERSION, 1, R1_SIZES[host]));
    for (let revision = 14; revision >= 7; revision--) {
      const pin = FIREFOX_156_RELEASES[revision]?.[host];
      if (!pin) continue;
      const [size, archiveSha256, executableSha256] = pin;
      kernels.push(firefoxKernel({ ...build, archiveSha256, executableSha256 }, FIREFOX_156, revision, size));
    }
  }
  return kernels;
}

export function installedKernelPath(root: string, kernel: BrowserKernel): string | undefined {
  const executable = join(root, kernel.dir, kernel.executable);
  return existsSync(executable) ? executable : undefined;
}
