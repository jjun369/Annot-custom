# ADR 0029: Separate Windows Tauri preview

Status: Accepted for the preview

PageDock's first Tauri package runs WebView2 and a bundled Windows x64 Node.js runtime. The Node sidecar serves the existing Next.js UI and routes at a per-launch loopback origin. It owns the existing Library files and SQLite database. The native preview keeps its own app identity, settings and WebView profile. Users can restore a portable ZIP into its default Library or explicitly choose an existing Library after closing the other app.

The native shell installs an HTTP-only launch cookie in its WebView profile and scopes the folder-picker command to the exact local origin. The server checks browser origin for writes. External web links open in the system browser. Embedded provider windows, Electron-specific browser storage, and production updater migration require separate parity validation. The existing Electron release and update channel remain the production baseline during the preview.

PDF text indexing in the preview uses the bundled PDF.js runtime and existing staged commit protocol. Native PDF annotation editing can still use the separate PDF tools. Portable backups, application data formats, stable IDs, and provider transports are unchanged.

## Build and test on Windows x64

Install the Windows prerequisites from [the Tauri documentation](https://v2.tauri.app/start/prerequisites/). Install npm dependencies. Set `PAGEDOCK_NODE_EXE` to a Windows x64 Node 24+ executable from an official distribution; staging uses the adjacent Node `LICENSE` or `PAGEDOCK_NODE_LICENSE`. Run `npm run build:tauri` from the repository root. The NSIS installer goes under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis`.

First-run verification uses a separate profile and a synthetic full backup. Index a new PDF and compare it with Excel before saving a Studio draft and restoring the resulting ZIP in an empty Library. Sign in through the official Codex flow and verify one approved evidence turn with non-private sample material before production cutover.
