# AliasMode Local Proxy Library

[简体中文](README.zh-CN.md)

This fork of AliasMode adds a reusable proxy library to the Local workspace. Save a proxy once, select it from any browser profile, and check the exit location from the same interface.

## What this fork adds

- **Proxy library.** Add, edit, search, check, and delete saved proxies. HTTP, HTTPS, and SOCKS5 support username and password authentication. Checks show the exit IP, region, timezone, and last result.
- **Reusable profile settings.** Create a proxy from the profile form or choose an existing entry. The first visit to the library imports proxies from existing local profiles and groups duplicate entries. The library shows which profiles use a shared proxy before you edit it.
- **Region-aware profiles.** Profiles use the detected exit to set their timezone and default language. When editing a profile, choose whether to keep its fingerprint or generate a new one. Generating a new fingerprint clears that profile's browser data, including signed-in sessions.
- **Consistent routing.** Proxy checks and local browser launches use the same relay. HTTPS upstreams use TLS with certificate verification in a separate process, so a connection fault can’t bring down the dashboard. The checks use explicit routing so shell proxy variables cannot bypass the relay.

## Built-in AliasMode features

- Browser profiles with separate sessions, groups, fingerprint presets, extensions, import and export, and a recoverable Trash.
- AliasMode Firefox and AliasMode Chromium, with CloakBrowser available for compatible profiles.
- Local API with AdsPower compatibility, Playwright scripting, and MCP browser tools.
- **Local mode** keeps profiles and the proxy library on the current computer without an account. **Cloud mode** supports shared workspaces and profile sync through the hosted service. The new library is available in Local mode.

## Installation

### Install a macOS desktop build

If you already have a build of this fork, open its `.dmg` and drag **AliasMode** into **Applications**. You can also copy the built `AliasMode.app` directly. Quit the app and back up its data before replacing an existing installation. Launch the app and choose **Local** for the proxy library.

The fork was built and tested on Apple Silicon. Locally packaged apps use ad hoc signing and are distributed without Apple notarization.

### Build the macOS app from source

Install Bun, Rust with Cargo, and Xcode or its command-line tools. Build on the Mac that matches the target architecture.

```sh
git clone https://github.com/hackliehan/aliasmode.git
cd aliasmode
bun install --frozen-lockfile
bun run desktop:prepare:macos
bunx tauri build --bundles app
```

The app is written to `src-tauri/target/release/bundle/macos/AliasMode.app`. To build a disk image too, run `bun run desktop:build:macos`. Windows and Linux retain their build entries, `desktop:build:nsis` and `desktop:build:linux`.

### Run the local dashboard from source

From the cloned repository, install the dependencies and prepare the pinned browser runtimes. An explicit state directory keeps source-run profiles separate from the desktop app.

```sh
bun install --frozen-lockfile
bun cli.ts setup --state-root "$HOME/.aliasmode-fork"
bun cli.ts start --state-root "$HOME/.aliasmode-fork"
```

Open `http://127.0.0.1:50400` and select **Local**.

## License and upstream

This application is distributed under [Apache-2.0](LICENSE). See the [original AliasMode repository](https://github.com/aliasmode/aliasmode) for upstream releases and documentation.
