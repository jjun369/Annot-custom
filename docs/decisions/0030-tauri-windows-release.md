# ADR 0030: Tauri becomes the Windows installer

Status: Accepted for 0.10.0. Supersedes the preview deployment in ADR 0029.

Tauri builds the default Windows x64 installer. Annot-custom remains the source repository. The tag workflow publishes only the installer and its SHA-256 file to `jjun369/PageDock-Releases`.

The first upgrade from Electron is a manual install. The Tauri installer uses its own application identity and installation path. Existing Electron users can restore a full ZIP into a separate Library or close Electron and select their existing Library in Settings. App-wide settings and browser login state do not migrate through ZIP. The Tauri app keeps the preview's settings identity and default Library to preserve preview data.

The Tauri Settings screen checks GitHub Releases and links to the official release for user-initiated download and installation. This avoids serving a Tauri package to the Electron updater and requires no updater signing key for this release. A future in-place updater requires the Tauri signing key and a separate signed update feed. The public GitHub release repository is unchanged.

The separate PageDock side-chat window keeps its saved requests, responses and exact source links. External providers open in the system browser and receive only content the user manually pastes and sends. Browser credentials and Electron's embedded provider sessions are not migrated. This supersedes the embedded provider UI in ADR 0022 for the Tauri runtime.
