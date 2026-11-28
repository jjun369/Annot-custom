# PageDock repository instructions

When resuming in a fresh session or after moving PCs, first read `docs/SESSION_HANDOFF_KO.md` and `docs/PC_RESET_RECOVERY_KO.md`. Keep source backup separate from private Library backup; never commit user Library or credential files.

Before changing code, read these files in order:

1. `docs/PRODUCT_DIRECTION.md`
2. `docs/CURRENT_STATE.md`
3. `docs/ARCHITECTURE.md`
4. `docs/DATA_MODEL.md`
5. The relevant file under `docs/features/` and all related ADRs under `docs/decisions/`

## Working rules

- Preserve user PDFs and all existing `.annot` JSON formats. Never delete or rewrite user data without an explicit, tested migration and rollback path.
- Treat paths and filenames as mutable attributes. `documentId` is the stable identity of a registered document.
- Keep the app local-first. Credentials, personal email addresses, proprietary documents, PDF originals, and company information must never enter source control, logs, fixtures, or documentation.
- Treat Windows 10/11 x64 as the only supported desktop platform. Do not spend project time on macOS/Linux builds, tests, packaging, signing, or compatibility unless the product direction is explicitly changed by a later ADR.
- Only automatically download lawful public copies after user approval. Do not implement paywall bypasses, Sci-Hub, mirror discovery, or publisher credential collection.
- Legal status is informational; PageDock does not make freedom-to-operate determinations.
- Inspect `git status` and run existing checks before editing. Preserve unrelated user changes.
- After a change, run `npm run docs:check`, `npm run lint`, `npx tsc --noEmit --incremental false`, and the relevant tests/build. Test migrations and v1/v2 backup compatibility for data changes.
- Update `docs/CURRENT_STATE.md`, `docs/ROADMAP.md`, and `CHANGELOG.md` whenever implementation or user-visible behavior changes.

An ADR is required before changing document identity, making an incompatible database/schema change, changing backup format, credential storage, AI/source-provider policy, or the release repository/automatic-update mechanism.

## Execution orchestration

Use `$execution-orchestration` for multi-phase, multi-worker, dependency-heavy, or WebGPT-assisted work. User-selected Sol Medium is the normal root; for important structural work Astra Low delegates logically to Sol Medium. Astra/Sol make one initial decision and complete handoff, then remain dormant until one compact final review. They do not manage Luna workers or receive progress, routine failures, retries, exploration, or WebGPT status.

Terra Medium owns execution as the context firewall: interpret the handoff, delegate, manage dependencies/retries/conflicts, validate, and compress the final report. Luna High handles normal work; Luna XHigh handles difficult integration, root cause, independent analysis, and High fallback. Terra may be skipped only for one bounded task.

Treat `웹쫀쿠`, `웹GPT`, `웹gpt`, and `webgpt` as optional external capacity requests. Terra manages WebGPT as an advisor or bounded contractor; it never blocks work, gets at most one transient retry, cannot write concurrently with Luna on the same files, and falls back to Luna XHigh. Detailed routing, task packets, and exact return contracts are in `$execution-orchestration`, `$web-advisor`, and `$web-contractor`.
