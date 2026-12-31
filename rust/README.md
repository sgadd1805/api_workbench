# API Workbench on Rust

The same screens as the desktop app, with a backend in Rust instead of Electron and Node. The window is the system's own web
view ([Tauri](https://tauri.app)): WebView2 on Windows, WebKit on macOS and Linux. It is a first version beside the Electron app,
not a replacement for it yet.

**It works for:** projects, folders, environments and variables; sending HTTP requests, with tests, scripts, redirects, cookies,
files, time limits, proxies, client certificates and HTTP/2; bearer, basic and API key sign-in; History and response times;
Tools and Notes in windows of their own; importing and exporting files; comparing folders.

**Not yet:** the other pages (Git, tasks and logs, terminal, databases, AWS, GitLab, Rally, Claude, mock servers, the
intercepting proxy, API specs, audio …), WebSocket, SSE and gRPC, the login window, and AWS, Digest and NTLM sign-in. A button
for one of those says that it isn't in the Rust version yet. Client keys with a passphrase work as a PFX file only.

Certificates are checked by the operating system, not by Node, so one that a company installed on the computer is trusted without
choosing a CA file. macOS is stricter than the Electron app: it refuses a server's certificate that doesn't say it is for servers
(`extendedKeyUsage = serverAuth`), also with its CA file chosen.

## Your data

At the first start it copies the Electron app's projects, History and response times into a folder of its own,
`api-workbench-rust`, next to that app's `api-workbench`. It never writes to the Electron app's folder, and later changes in one
app don't show in the other. Encrypted secrets can't be copied, since only the Electron app can open them: type them in again.
Here they are encrypted with a key in the Windows Credential Manager, the macOS Keychain or the Linux Secret Service.

It makes no connections of its own, and doesn't look for updates.

## Building it

Needs Rust 1.92 or later and Node.js 22 (to collect the pages; the finished app doesn't use it). On Linux also
`libwebkit2gtk-4.1-dev librsvg2-dev libssl-dev`.

```
npm ci
cargo run --release --manifest-path rust/Cargo.toml -p api-workbench
```

An installer: `cd rust/app && npx @tauri-apps/cli@2.13.1 build`. The *Rust version* workflow builds them for Windows, macOS and
Linux on pull requests that touch `rust/`; they are under the run's *Artifacts*, unsigned.

## How it fits together

- `prepare.mjs` collects the Electron app's own pages in `dist/`, so a change to a page is in both apps.
- `app/` has the windows. `app/src/bridge.js` runs the Electron app's `preload.js` with a stand-in for Electron, so
  `window.electronAPI` is the same. Every channel arrives in `app/src/calls.rs`; to add a feature, answer its channels there.
- `core/` has the backend without a window: one module for each part of `main/`.
- Secrets are taken out of History by the Electron app's own `main/secrets.js`, which runs in the page.

## Tests

```
cargo test --manifest-path rust/Cargo.toml -p workbench-core
cargo build --manifest-path rust/Cargo.toml -p workbench-core --example send && node rust/core/tests/parity.mjs
```

The second sends the same requests with `main/http.js` and with the Rust version and compares every byte that arrives and every
answer. `rust/check.mjs` starts the built app and measures it beside the Electron app; it is for a computer without either app's data.
