# Roadmap

## 노트 분류 · 0.14.0 로컬 빌드

노트에서 상위·하위 폴더를 만들고, 한 갈래의 메모를 모아 보고, 새 노트나 가져온 파일의 저장 위치를 선택할 수 있습니다. 실제 사용에서는 미분류 메모를 한꺼번에 옮기는 과정과 폴더 지도에서 목적지를 찾는 과정을 우선 확인합니다. 기존 메모의 내용이나 AI 정리 상태는 폴더 구조와 독립적으로 유지합니다.

Native Preview 0.13.0 adds a single-owner PDF conversation popout/return flow and quoted follow-up branches in PDF and independent SideChat conversations. 0.12.4 adds explicit PDF text reading for Reader and linked SideChat questions, with bounded tools and page citations. Model lists distinguish account confirmed and cached entries.

0.14.0 carries the hierarchical memo-folder implementation as a local build. Check migration and backup behavior with copied Libraries during evaluation. Public release status is separate from this local version.

## Native Preview

PageDock 0.13.0 moves the existing PDF session into one dedicated Tauri window, returns its composer and draft to Reader, and keeps quoted follow-up branches inside their originating session. 0.12.3 adds dynamic Codex model and per-model reasoning selection to Native Preview PDF chat and SideChat, with requested and resolved answer metadata kept separately. 0.12.2 added the PDF selection-to-SideChat WebView2 handoff alongside 0.12.1's full v3 manual Library snapshots, v1/v2 merge import, selected-note Markdown export, and native-only backup settings. Run the isolated packaged WebView2 smoke before promoting Native Preview to a stable installer.

## 0.11.0 — 노트와 편집 복구

기기별 임시 보관과 세션별 이력을 사용합니다. 0.10.4 범위의 초안 출처 분리, 중복 수입 보호와 변경안 승인 시 근거 재확인을 포함합니다. 구버전으로 전환할 때는 수정본을 백업하고 별도 폴더에서 비교하세요.

- Check feedback on restoring note edits and opening linked topics.

- Gather feedback on finding notes and switching between the three views under 내 기록.

- Collect daily-use feedback on compact note lists, linked copies into Studio, and reopening records restored from trash.

- Collect feedback on Knowledge Markdown paste, source previews, processing, and model selection from the signed-in Codex account catalog.

- PageDock 0.10.0 adopts Tauri as the Windows x64 installer. Collect feedback from daily use on Library migration and the web AI browser handoff.
- A signed in-place updater requires a maintained signing key and signed release feed.
- PageDock 0.10.0 adds Studio citation comparison and replacement, plus local PDF/Excel evidence comparison and selected-row handoff to Studio.

- Reader-to-Evidence handoff and saving an Evidence answer to Studio now use stable source IDs. Verify the complete path with a real Codex account before release.

## PageDock Next v2 batch (2026-12-06, working tree)

- Unified search serves Library and Knowledge and includes registered Excel rows. Separate Library evidence sessions use explicit scopes, approved excerpts and server-checked citations.
- Studio selected-fragment edits and Knowledge links, backlinks and one-way Markdown mirror are available through their existing workspaces. Excel adds row/cell evidence and keeps the registered source available.
- Verify live CLI confinement before enabling agentic MCP. Validate Windows UI and live account behavior before public release.

## Indexed local search (2026-12-06, working tree)

- Implemented FTS5 discovery and revision-checked navigation for saved Knowledge and Studio records, Reader highlights, regions, PDF chat messages, and Research documents, projects, completed reports and indexed passages. Korean substring lookup uses bigrams alongside existing Research FTS.
- Extend the current rebuild and pre-write cancellation with background per-source progress. Add a labeled relevance comparison. Consider independent SideChat and folder chats as separate opt-in scopes.

## Completed PC reset source handoff (2026-11-28)

- Preserve the latest local Knowledge provenance work and historical review notes in the source backup. Add a Korean new-session handoff with the product contract, code map, recent work, current checks and unresolved-work references.
- Add clone/install/rebuild and private Library recovery instructions, linked from README and AGENTS. Off-PC private Library backup and restore verification remain separate user-data tasks, not a result of the source push.

## Completed Knowledge provenance selector follow-up (2026-10-16, working tree)

- Make source labels easier to recognize and expand direct-note origins to general note, ideas, firsthand observation/experiments, material read, information heard from others, and experience-based knowhow. Default ordinary notes to general note; keep AI answer origin protected.
- Existing provenance IDs remain readable and are not rewritten. New kinds are additive within Knowledge format 2; no schema, backup, or migration change.
- Synthetic persistence, labels/retrieval, AI-origin guard, all static checks, full tests, production build, and unpacked Windows app smoke-test passed. Packaged Knowledge HTML and a static JavaScript chunk match their production outputs by SHA-256; renderer visual QA was not performed. Details are recorded in `CURRENT_STATE.md`.

## Completed first-use recovery follow-up (2026-10-09)

- Let a first-run reader enter the local Library without installing optional PDF tools or connecting AI. Keep both setup steps explicitly available when requested.
- Separate Library loading/error from a confirmed empty state; provide retry without discarding a loaded tree or active Reader. Synthetic localhost QA verified failed initial load → retry → synthetic PDF → readable Reader text. Popularity and end-to-end professional learning impact are not established without human user testing.

## Completed Knowledge and record retrieval follow-up (2026-10-09, working tree)

- Use the query-matching Knowledge source anchor for both its preview and return-to-Reader action, preserving stable document identity, page, and validated saved rectangles without editing the canonical note.
- Rank Library record matches before the 300-candidate/100-result display caps and disclose incomplete coverage, failures, unavailable PDFs, and scan caps. Explicitly selected canonical IDs are prioritized across those discovery caps for exact preview resolution. The deliberate per-request ceiling remains 5,000 records across 200 PDFs; larger libraries are not exhaustively searched. Existing hashed exact preview and outbound limits remain unchanged.
- Focused retrieval tests cover the later matching anchor, records beyond the old 300-before-query cutoff, coverage metadata, and synthesis-route disclosure. No new storage or provider behavior.

## Completed Windows installer refresh (2026-10-09)

- Refreshed and installed the local Windows x64 NSIS package at PageDock 0.9.5 so the first-use, Library recovery, Knowledge-anchor, and bounded record-search fixes are available in the per-user app. Installed version/hash and packaged server smoke passed. This verification build is not a public release; renderer/PDF visual behavior was not revalidated in the installed app.

## Completed UI clarity follow-up (2026-10-08)

- Make source/provenance language easier to scan across Sources, concept synthesis, Studio, and existing record previews. Keep stable IDs in optional advanced detail, mark personal drafts clearly as unverified, retain the visible opt-in and exact outbound preview, and consolidate selected/excerpt totals in the fixed footer.
- Added a small text-only `InfoHint` with keyboard/click/touch support, Escape/outside dismissal, and edge-aware portal placement. Root-relayed 1280×720 and 800×600 UI checks, Studio save/reload, default-off/opt-in/opt-out behavior, and synthetic PDF text visibility passed. Actual pointer hover was not observable through the relay. Static gates (239 passed, 1 skipped) and production build passed; no storage or provider behavior changed.

## Completed Studio draft re-entry (2026-10-08, working tree)

- Existing saved Studio drafts can be explicitly included in concept-synthesis search; source-only search remains the default. Stable draft IDs, their unpublished/unverified provenance, bounded server-owned previews, and the existing snapshot hash/stale checks are preserved through prepare, generate, and save.
- Opt-in Library record chat can retrieve those same canonical drafts. Current-PDF lookup includes only drafts whose persisted references anchor them to that stable document (and page when scoped), without pretending the draft is the PDF source. Drafts link back to their exact Studio ID; original citations remain separate.
- No extra reflection template, automatic cards, new store, schema, or provider was added. Focused coverage: 6 test files / 30 tests passed; scoped lint, docs check, standard TypeScript check, and post-cache-repair production build passed. Synthetic browser relay verified default-off exclusion, opt-in discovery, stable draft return, exact bounded preview, basket retention across a changed query, opt-out clearing, Studio save/reopen, and visible synthetic PDF text at 1280×720. No AI generation was invoked. Forced Webpack dev has a PDF.js ESM runtime exception; default Turbopack renders the synthetic PDF. No dependency or app configuration change was made.

## Completed UX continuity follow-up (2026-10-07, working tree)

- Concept synthesis separates its question from related-record discovery. The selected canonical-ID basket survives new searches and question edits; final preview resolution is independent of search ranking, preserves selection order, and accepts only current server-owned source text within the existing eight-record / 8,000-character bounds.
- Question/provider/selection revisions invalidate prepared previews and proposals, while request epochs prevent stale search/preview/generation results from becoming current again. Exact outbound text stays inspectable; generated content remains a new Studio draft and saving rechecks the source snapshot hash.
- Studio exposes load/retry and save states, gates editing until a draft is installed, and labels request review as save-first. Knowledge inbox capture remains an optional separate step. No storage format, SQLite, PDF payload, or provider policy change.
- Label/navigation/help copy integration is included. Automated synthetic checks, full static checks/build, root-relayed isolated UI verification, and actual synthetic-PDF render evidence passed; no AI generation was invoked.

## Completed record-aware chat and synthesis (2026-10-03, working tree)

- PDF chat can explicitly opt in to debounced, bounded local record retrieval; OFF adds no new lookups. Current PDF is the default scope, Library search is deliberate, exact excerpts are previewed, and source changes invalidate the preview before send. Provider history already sent cannot be retracted.
- Sources can prepare a mixed-record concept proposal from explicitly selected notes and highlights. The exact outbound excerpts are shown before AI; generated output saves as a new Studio draft and still requires the existing human Knowledge review path.
- The new-draft action is bound to the generated question, provider, selected record IDs, and exact prepared snapshot; if those inputs change, the old proposal stays visible for reference but cannot be saved as if it matched the new selection.
- Saved Studio drafts can be searched by body and selected-source snapshot, are labelled as not yet in Knowledge, and reopen by stable draft ID so the exact saved reference shelf resumes. Reader-first PDF continuation remains primary.
- Concept-synthesis search shows excerpts around the query, discloses omitted/capped results, clears stale results when the question changes, and requires deliberate record selection. The AI prompt now asks for a grounded self-check and concrete source-specific next action; answer structure remains advisory and human-reviewed.
- No SQLite/sidecar/backup-manifest migration. Synthetic focused tests and scoped checks are recorded in CURRENT_STATE when complete; installed 0.9.3 release/EXE remains unchanged.

## Completed Sources / Studio (2026-10-03)

- Added `/sources` for local memo and manually pasted clip capture, kind/tag/search, immutable Knowledge/Research reuse, original/detail editing, and reuse in Studio. Existing Library, Research and Knowledge import entry points remain available.
- Added `/studio` with persistent drafts, explicit save and local recovery, selected reference snapshots with per-request inclusion, bounded request preview and existing-provider proposal, explicit compare/apply/undo, and Knowledge inbox capture that still requires the existing human review/revision pipeline.
- `.annot/sources-studio.json` is fail-closed validated and atomically replaced; pending Knowledge capture remains recoverable. Portable backup v2 already includes it as a normal `.annot` file. No SQLite or manifest change. Browser recovery remains local/non-portable.
- Validation: synthetic store, proposal-scope/staleness, and Reader source-return tests plus scoped lint/TypeScript. Production build and packaged EXE were not run for this bounded increment.
- Follow-up design pass: Sources filter rail can collapse while retaining active filters; Studio reference controls stay visible with excerpts disclosed on demand.

## Completed Sources / Studio (2026-10-03)

- Added `/sources` for local memo and manually pasted clip capture, kind/tag/search, immutable Knowledge/Research reuse, original/detail editing, and reuse in Studio. Existing Library, Research and Knowledge import entry points remain available.
- Added `/studio` with persistent drafts, explicit save and local recovery, selected reference snapshots with per-request inclusion, bounded request preview and existing-provider proposal, explicit compare/apply/undo, and Knowledge inbox capture that still requires the existing human review/revision pipeline.
- `.annot/sources-studio.json` is fail-closed validated and atomically replaced; pending Knowledge capture remains recoverable. Portable backup v2 already includes it as a normal `.annot` file. No SQLite or manifest change. Browser recovery remains local/non-portable.
- Validation: synthetic store, proposal-scope/staleness, and Reader source-return tests plus scoped lint/TypeScript. Production build and packaged EXE were not run for this bounded increment.

## Completed Knowledge retrieval follow-up (2026-10-02)

- Search the current Knowledge wiki and immutable captured source notes together, with local provenance filters and short match previews. Selecting a source displays its saved memo and links back to any topic that uses it.
- Return from a topic's source-note list to the current PDF path resolved through stable `documentId`, opening the saved page. Selection text remains a locator preview; the current Reader URL does not restore its prior selection highlight. No storage migration or new Evidence Brief format was added.

## Completed maintenance (2026-09-27)

- Hardened packaged Windows updater and shell logging against a closed parent stdout/stderr pipe without changing update behavior; unrelated errors remain visible.

## Completed Research async-state maintenance (2026-09-21)

- Guarded project bootstrap/membership and document-detail responses by selection epoch plus the latest selected project/document, so slower responses from an earlier selection—including A→B→A—cannot replace the current Research state.
- Project switching now clears and invalidates old document/detail/index polls and search results. Dirty per-document drafts survive background detail refreshes and in-flight saves; late save/rename/create/import/index/delete completions refresh only the current selection and cannot steal it. No persistence, schema, backup, or API contract changed.

## Completed Research discovery maintenance (2026-09-20)

- Added a collapsible, lawful source-finding guide below Research provider tabs: Crossref/OpenAlex for title or DOI discovery, then Unpaywall, author repositories, or institutional libraries for public copies. Unofficial paywall-bypass/mirror routes such as Sci-Hub are explicitly unsupported and never linked or recommended.
- Added a confirmation before importing a provider-marked public PDF, renamed the external metadata action to `제공처에서 열기`, and retained the existing `pdfUrl` gate and download-security checks.
- Cleared stale provider results when switching search scopes, kept local materials visible until a search is submitted, clarified empty-result next steps, and exposed provider selection to assistive technology. No persistence, schema, or API change was needed.

## Completed maintenance (2026-09-19)

- Harden visual Knowledge capture beyond magic bytes, bound multipart/JSON capture, make concurrent content-addressed publication no-overwrite, retain attachment visibility through proposal review, and verify image bytes in portable v1/v2 restore tests.
- Reset target-specific NAS receipt state on target changes, stream replica hashes, and align package targets with the Windows-only support contract.

## Implemented — 0.9.3 visual Knowledge notes (working tree)

- A short local Knowledge memo can deliberately retain one PNG/JPEG diagram, screenshot, or photo up to 10 MB. The bytes are content-addressed and integrity-checked below `.annot/knowledge-assets`; duplicate images are stored once without making a different diagram disappear behind the same caption.
- Visual note assets remain outside SQLite and the Knowledge JSON body, travel through the existing portable backup v2 collector, and appear only when their note is explicitly selected in the existing read-only Mobile Bridge PDF. They are never automatic PDF crops, OCR input, or remote-AI image payloads.

## Implemented — 0.9.2 NAS safety snapshots

- An explicit Windows-selected passive replica target can write verified PDF-excluding portable v2 ZIPs to a mapped Synology/SMB folder after local success. It is opt-in, preserves fourteen successful automatic generations, and reports copy failure without blocking local study saves.
- Active Library data remains local; direct NAS SQLite/sidecar/PDF editing, two-way sync, NAS-hosted app services, and durable image assets remain deferred. A future image-attachment data model must preserve original source bytes and a separate mobile projection without turning the NAS target into live state.

## Implemented — 0.9.1 study usability

- Current-PDF record search and semantic filters with direct source navigation; no cross-document database or automatic AI.
- Finite recall practice with optional temporary recall input, keyboard controls, source return, and stale-request protection; fixed review dates and existing card storage remain unchanged.
- Korean IME-safe chat submission and guarded comparison-note closure. Origin-independent unsaved side-chat draft recovery remains deferred and is explicitly disclosed.
- Mobile Knowledge selection and portable-backup regression coverage; refreshed Windows packaging and actual smoke verification are recorded in CURRENT_STATE.

## Implemented — provenance-gated Knowledge promotion (working tree)

- Reader highlights and anchored AI answers can enter the existing Knowledge inbox with explicit source classes, original anchors, and optional origin dates. Nothing is auto-promoted to a wiki.
- Knowledge shows origin/registration/review dates and supports a user-requested revisit that does not create a content revision. Old publications are not automatically marked stale or false.
- Reader hierarchy refinement keeps the PDF primary: compact page cue, secondary `기록 보기`, four-action selection language, unresolved-save return, exact scope/exclusion UI, and distinct AI-proposal/user-reviewed Knowledge states all reuse existing local state.
- Calm desktop polish: paper-neutral surfaces, muted semantic status colors with text/icon reinforcement, source-centered compact selection actions, clearer local-search empty states, and people-first Knowledge language. This is presentation-only and adds no persistence or AI behavior.
- Re-entry refinement: Library rows surface the existing resume page, unresolved count, and last-read cue. The Library top card keeps `이어서 읽기` as its only primary action and exposes `다시 볼 것` as a lightweight link into the existing unresolved Reader filter; the drawer can explicitly mark an item `이해 완료` after returning to its source. Settings separately labels one-way phone reading and PageDock recovery backup, while all existing backup entry points remain visible.
- Mobile Bridge: an explicit stable-document Mobile Shelf exports one phone-width, selectable-text PDF with study records, source-labelled AI answers, recall cards, anchored Knowledge, and disposable visual renders into a provider-neutral separate folder. Its convenience auto-publish is opt-in, coalesced, and rate-limited; it includes receipt/hash conflict protection and local-first verified automatic/manual backup copies, not cloud synchronization or two-way mobile editing.

## Implemented — 0.9

- Mobile Knowledge reading: explicitly selected standalone topics and captured memos can join the existing phone-width PDF without a PDF shelf. Settings provides a bounded summary picker and keeps read-only publication separate from recoverable ZIP backups; no automatic whole-library selection, side-chat inclusion, AI call, or mobile editing is added.

- Durable Visual Region Anchors: a compact Reader-only `영역 기록` mode for one user-drawn figure/table/equation/process-condition rectangle plus memo, an overlay, and a source-return list. It persists only document identity, page, normalized geometry, kind, memo, and timestamps in the existing sidecar; there are no persistent crops/thumbnails, OCR, multimodal AI, new SQLite schema, or backup format.
- Reader Follow-through / Evidence → Work Item: optional current-PDF `Finding` / `Verify` / `Discuss` / `Try` labels on source highlights, independent open/done state for follow-ups, separate learning/work record views that return to exact source text, an existing-highlight secondary AI Ask, compact Library resume/count summaries, and a structured source-linked Evidence Brief Markdown export. This is deliberately not a global task, project, meeting, or dashboard system.
- DeepSeek web bridge follow-through: persisted selection-anchored answers can always reopen the manual paste flow after reload, preserve a current-session draft per task, and show a source/question-aware comparison with shared Markdown/math rendering, keyboard focus containment, source return, and a small saved-answer selector. Session-file mutations are serialized and import retries are idempotent without changing the legacy JSON, SQLite, or backup contracts.
- Direct DeepSeek recovery: a bounded selection question is saved locally before the explicit web bridge even when the primary AI is unavailable; direct imports remain on the user anchor and show a single explanation until an actual primary assistant answer exists. Stable question retries, primary-failure recovery, and legacy assistant-owned imports are dual-read without a schema or backup change.
- Independent side-chat popup: a separate local `sidechat` session namespace now supports free PageDock AI questions, source handoff, independent provider state, per-task web answer/model draft recovery across tab/session/popup re-entry, and a compact saved-answer list without changing PDF history. DeepSeek, ChatGPT, Claude, and Gemini use explicit prompt preview/copy plus user-controlled paste/send; isolated Electron web partitions and safe system-browser fallback keep credentials and remote DOM outside PageDock. This is a semi-manual cross-check surface, not a provider API, automatic consensus, or web automation feature.
- Web-AI handoff refinement: the sidechat panel keeps the current question, provider, bounded page, and request state compactly visible, with request details and answer import progressively disclosed. Single-answer and comparison views support an optional explicitly saved sidechat-only reflection; no PDF/Knowledge/highlight propagation or new schema was added.
- Side-chat follow-up hardening: outbound requests are immutable request receipts on the user anchor, with request-bound manual imports, independent/review prompt intent, v2 prompt receipts, saved-answer comparison across any two explanations, and exact bounded source return. Session-file mutations remain additive and backup-compatible; native web-view lifecycle is single-flight and generation-guarded, while request drafts are scoped to the Library/session/request and never silently cross tasks.
- Windows smoke verification: the isolated unpacked executable now has direct evidence for the Reader loop on a synthetic two-page PDF, including readable rendering, page/zoom controls, selection-to-highlight/memo, side-chat source return, and restart persistence. Release installer refresh and real-user PDF soak remain separate release work.

## Previously implemented — 0.8

- Source-Anchored Manual Cloze: one learner-selected, exact source span per PDF-selection card; the existing Today queue, source return, portable sidecar, and fixed review dates are reused without AI generation or automatic grading.

## Previously implemented — 0.7

- Current-PDF Today Recall: fixed date-only due queue for Source-Anchored Recall; new/legacy cards are due today, `again` returns tomorrow, and `remembered` returns in three calendar days without adaptive scheduling or a global dashboard.

## Previously implemented — 0.6

- Source-Anchored Recall: manual cards from PDF selections or existing anchored AI answers, answer-hidden current-PDF review, minimal `again`/`remembered` state, editable cards, and exact Reader source return while retaining portable sidecars.

## Previously implemented — 0.5

- PDF Study Loop: selection action bar, semantic study highlights, unresolved/resolved review, durable PDF chat source contexts and return markers, plus portable page/scroll resume without new SQLite or backup formats.

## Previously implemented — 0.4

- Stable UUID/SHA-256 document identity and legacy JSON compatibility.
- Project-based research UI, SQLite/FTS5, profiles, patent metadata, lawful paper search/import, on-demand Codex analysis, evidence navigation.
- Shared PageDock header/navigation and consistent 240px library/research sidebars, controls, cards, empty states, and settings hierarchy.
- Filename suggestion, confirmed rename, external move/hash recovery and conflict confirmation.
- Device-local encrypted optional source credentials.
- Normalized backup v2 with v1 import compatibility.
- Repository handoff documents and release document checks.
- Experimental knowledge inbox with immutable source notes, review-gated Codex topic proposals, conflict surfacing, and a revisioned personal wiki.
- Knowledge safety hardening with cancellable/time-bounded single-flight processing, first-error batch stop, verified v1 rollback copies, visible bounded-context warnings, collapsed long diffs, and Markdown result preview.
- Lightweight knowledge operations with local draft recovery, next-ten processing, demand-driven OAuth status, direct user revisions, recoverable revision trash, conflict resolution notes, bounded list rendering, and storage-size visibility.
- Explicit external-content-change approval and full compensation for failed internal PDF rename/move operations.
- Friend-focused first-run actions, native library-folder selection, masked account identifiers, minimum-window research layout, project maintenance, manual patent entry, Unpaywall DOI lookup, terminology editing, and expanded local FTS.
- Restore safety snapshot and a Python-free fallback for backup archives up to 512MB.
- PageDock-wide `?` help dialog with F1 access, screen-specific tips, full usage guidance, and troubleshooting.
- Device-local recursive knowledge memo-folder scan, unchanged-file fingerprints, local long-note split preview, and current-wiki Markdown export.
- Single-flight large-PDF indexing with real page progress, extraction-only cancellation, disposable OS-temp staging, source re-verification, and atomic chunk/FTS replacement.

## Planned

- P1: optional DeepSeek API transport behind a separately configured API key and the same explicit selection-only review boundary; keep the web-manual bridge as a no-key alternative and do not automate the consumer web chat.
- P1: highlight-to-quiz after the fixed due loop and manual Cloze are validated.
- P2: Tutor/Teach Me, Source Guide, figure/table/equation questions, session recap, and adaptive spaced repetition only if real recall use proves the need.
- P1: figure/table insight capture with caption, in-text mention, user interpretation, limitation, and existing page/rect anchor; the Mobile Bridge can render the existing deliberate record into its derived phone PDF, but no crop becomes Library data.
- P2: scoped AI discussion for private work observations and personal hypotheses, with every answer labelled by source basis; Tutor/Teach Me and Source Guide after that workflow proves useful.
- P3: multi-PDF source scope, cross-document comparison, rediscovering past highlights, and Evidence Matrix.
- Extend KIPRIS Plus citation and EPO OPS family/legal-event normalization.
- Improve PDF metadata extraction.
- Add Codex-assisted query expansion and optional result reranking with the current FTS result as a no-AI fallback.
- Replace the bounded in-memory backup fallback with a fully streaming Node extractor for very large archives.
- Add selected-page figure analysis UI and richer claim/paragraph anchors.
- Code signing and a hardened public installer release workflow.
- Improve knowledge candidate retrieval, add topic merge/split, and evaluate persisted queue counters only if interrupted real-world batches prove the need.

## Deferred

- WebView2 migration/installer size reduction.
- Embedding search, weekly radar, large-scale crawling, technology maps, inventor networks, automatic Samsung terminology dictionary.
- Live cloud synchronization, shared projects, two-way mobile note merge, Inbox ingest, and internal company models/data.
- Local LLM and embedding-model integration.

## Excluded

- macOS/Linux builds, packaging, signing, compatibility work, and distribution. PageDock supports Windows 10/11 x64 only.
- Paywall bypasses, Sci-Hub/mirror discovery, publisher credential collection.
- Legal freedom-to-operate judgments.
