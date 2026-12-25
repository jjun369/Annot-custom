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

Default to GPT-6.3 Astra Low (`gpt-6.3-astra`, `low`) as development lead for planning, delegation and technical decisions. Use GPT-6 Luna XHigh (`gpt-6-luna`, `xhigh`) as alternate lead for approved plans, routine work or cost savings. Follow explicit user overrides. Use Astra Medium only on explicit request.

- At the start of substantial development or after a known catalog change, check available models and effort levels once if the live selector or agent catalog is accessible. Respect the difference between main and worker availability. Skip repeated checks, background monitoring and speculative searches.
- If a newly available model looks like a meaningful upgrade for leadership or execution, briefly ask in Korean whether to switch. Name the role, current choice, candidate and likely benefit. Flag unknowns and use confirmed subscription usage data for savings claims. API prices cannot establish subscription costs. Keep the current defaults and continue work until the user explicitly approves a switch. Avoid repeating a proposal unless material facts change.
- Reuse approved plans. Give Luna one concise handoff covering scope, constraints, interfaces and acceptance checks. The Luna execution lead coordinates dependencies, investigation, integration, debugging, retries, verification, packaging and artifact checks. Run multiple Luna XHigh workers concurrently on independent tasks within available slots. Agree on shared interfaces first, give each file one writer and assign one integration owner. Keep tightly coupled work together.
- Keep routine reads, logs and polling with Luna. Wait for completion notifications where available. Return one compact report covering changes, evidence, artifacts, limitations and decisions needed. Limit Astra to initial direction, necessary decisions and one final review. Respect user approval boundaries for material scope changes.
- If nested delegation is unavailable, the current root dispatches parallel Luna peers in one round with one named Luna execution lead. If routing is unavailable, disclose the limitation and use the closest supported workflow. Never claim a model switch or a fixed call count without evidence.
- Run focused checks and one integrated build when requested. Rebuild only when a fix requires it. Keep private data out of test fixtures. Installation, publishing and pushing require their own authorization.

Treat `웹쫀쿠`, `웹GPT`, `웹gpt`, and `webgpt` as optional external capacity requests. The Luna lead manages WebGPT as an advisor or bounded contractor. Allow at most one transient retry, avoid concurrent writes to the same files, and continue with Luna XHigh if unavailable.
