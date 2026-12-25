# Changelog

## 0.14.0 — 노트 폴더와 폴더 지도 (로컬 빌드)

- 상위·하위 폴더를 만들고 폴더 지도에서 원하는 갈래로 이동할 수 있습니다. 상위 폴더를 선택하면 하위 폴더의 메모도 함께 보입니다.
- 선택한 폴더에 새 노트를 쓰거나 텍스트·Markdown 파일을 가져올 수 있습니다. 기존 메모는 미분류에서 찾아 한 번에 여러 개를 옮길 수 있습니다.
- 대화 답변과 지식 노트, 자료함, 글쓰기에서도 새 메모를 저장할 폴더를 선택할 수 있습니다. 노트 화면의 도움말에 폴더 사용법을 추가했습니다.
- 폴더를 지우면 안에 있던 메모와 하위 폴더는 한 단계 위로 이동합니다. 폴더 변경은 메모 본문과 편집 이력에 영향을 주지 않습니다.

Windows x64용 로컬 설치 파일은 `dist-tauri/PageDock-Native-Preview-0.14.0-x64-Setup.exe`입니다. 크기와 SHA-256은 [빌드 기록](docs/CURRENT_STATE.md)에 있습니다. GitHub 공개 릴리스는 만들지 않았습니다.

## 0.13.0 — PDF 대화 창 이동과 이어진 질문

- Reader의 PDF 대화를 전용 Tauri 창으로 옮기고 같은 세션에서 이어갈 수 있습니다. 이동 중에는 입력창 한 곳만 활성화되며, 초안과 선택 원문을 되돌릴 때 복구합니다. PDF 대화 창의 닫기 동작은 Reader로 돌려보냅니다.
- PDF 답변과 독립 SideChat 답변에서 특정 구절이나 전체 답변을 인용한 이어진 질문을 만들 수 있습니다. 갈래 안에서 중첩 질문을 이어가며, 질문 기록은 부모 대화와 분리합니다.
- 이어진 질문의 답변은 제목과 출처를 확인한 뒤 명시적으로 Knowledge 메모에 저장할 수 있습니다. PDF 팝아웃과 독립 SideChat의 세션은 계속 분리됩니다.

## 0.12.4 — Native Preview PDF 원문 읽기

- Reader에서 현재 PDF 또는 페이지 읽기를 직접 선택하면 Codex가 해당 범위의 텍스트를 도구로 읽고 페이지를 인용할 수 있습니다. 일반 질문은 기본값이며 선택 원문은 기존처럼 전달합니다.

- SideChat은 연결된 PDF 읽기를 질문별로 허용합니다. 도구를 시작할 수 없을 때는 한도가 있는 페이지 발췌를 사용합니다.

- 계정 모델 목록과 PC에만 기록된 모델을 구분합니다. PC에만 있는 모델은 계정 확인 전 선택할 수 없습니다.

## 0.12.3 — Native Preview Codex 모델과 추론 수준

- PDF 대화와 SideChat이 계정의 현재 Codex 모델 카탈로그를 새로 확인하고, 모델별 지원 추론 수준과 기본값을 사용합니다. 사라진 수동 모델이나 사용할 수 없게 된 추론 수준은 다시 선택하도록 안내합니다.
- 답변마다 요청한 모델·추론 수준과 실제 응답 메타데이터를 따로 저장하며, 모델/추론 값이 응답에서 확인됐는지 선택값에서 해석됐는지 표시합니다. `auto`는 실제 응답 모델이나 추론 수준으로 저장하지 않습니다.

## 0.12.2 — Native Preview PDF 사이드채팅 연결

- Windows Native Preview에서 PDF 선택 문장을 사이드채팅으로 보낼 때 별도 WebView2 창이 열리고, 선택 원문·문서 ID·페이지·영역이 전송 전 초안으로 연결됩니다.
- 사이드채팅 창 열기와 Reader handoff를 실제 WebView2에서 검증하는 격리 smoke helper를 추가했습니다. 합성 PDF와 임시 Library/profile을 사용하며 AI 요청은 보내지 않습니다.

## 0.12.1 — Native Preview 백업과 Markdown 반출

- 수동 전체 복구 ZIP은 portable v3로 저장합니다. `VACUUM INTO` SQLite 스냅샷과 Library 파일, 원본 PDF를 포함하고, ZIP 항목별 크기·SHA-256을 검증합니다. v3는 선택한 새 빈 폴더에 복원하며, 기존 Library는 유지됩니다. 복원 경로를 저장한 뒤 앱을 다시 시작해 전환합니다.
- 자동 백업은 PDF 없는 v2를 유지하며, v1/v2 가져오기는 현재 Library에 병합합니다. native file dialog와 Rust 파일 IO를 사용해 전체 ZIP을 WebView 메모리로 보내지 않습니다.
- Knowledge에서 선택한 메모를 민감 태그 제외와 Markdown 미리보기 검토를 거쳐 하나의 `.md` 파일로 내보낼 수 있습니다. 저장 직전에 메모 변경을 다시 확인합니다.
- Native Preview 설정에서 아직 지원하지 않는 모바일 사본과 NAS 보호 사본 UI를 숨깁니다.

## Native Preview

Windows Native Preview packages static React and Rust IPC without a Node server or Electron. Preview data and installer are separate from 0.11.0.

## 0.11.0 — 노트와 편집 복구

- 노트에서 메모, 정리, 작성 중인 글을 찾습니다. 메모 본문을 직접 편집하고 Markdown 미리보기와 저장 이력을 확인할 수 있습니다.
- 자동 저장에 실패하면 임시 복구본을 확인하세요. 다른 창에서 변경된 메모는 비교한 뒤 사본으로 저장할 수 있습니다.
- 여러 텍스트 파일을 가져오고 실패한 항목만 다시 시도할 수 있습니다.

### 함께 포함된 0.10.4 변경

- 시스템, 라이트, 다크 테마를 선택하고 PDF 종이 밝기를 따로 조절할 수 있습니다.
- 초안을 메모로 저장하면 제목, 본문과 당시 출처가 분리됩니다. 중복 수입 시 기존 편집 내용을 유지합니다.
- AI 제안은 분석 당시 메모와 대상 정리의 버전을 확인한 뒤 반영합니다. 이전 제안에 비교 기준이 없으면 재분석이 필요합니다.

## 0.10.3 — 메모 편집과 복원

- 모은 자료와 지식 노트에서 같은 편집본을 읽고 수정합니다. 저장한 편집본은 검색, AI 정리, 새 초안 및 완성본에 반영됩니다.

## 0.10.2 — 내 기록과 Codex 모델 새로고침

- 계정 모델 목록과 데스크톱에서만 확인된 항목을 구분하고, Windows에서 Codex 실행이 제한되면 ChatGPT 로그인으로 정리할 수 있도록 개선했습니다.

- Grouped collected sources, knowledge notes and writing drafts under 내 기록. Source rows show a title and metadata. Full text remains searchable in the collection.

## 0.10.1 — Knowledge processing fix

- Added a shared, restorable trash for notes and Studio drafts. Existing links to trashed records offer restoration. Source notes can seed a linked draft, and completed Markdown can be saved as a Knowledge topic without requesting an AI rewrite. Inbox lists now expand a single note to show its full body.

- Knowledge recognizes pasted Markdown and Markdown files, with a preview and a source view for drafts and saved notes.

- Knowledge offers automatic and manual selection from the signed-in account's Codex catalog. Automatic uses the recommended model. A retired manual selection requires a new choice. Structured commands pass notes through standard input and show brief errors without raw CLI logs.

## 0.10.0 — 2026-12-06

- Compare PDF and Excel evidence by topic in Library Evidence, open original pages or cells, and save selected rows as a source-linked Studio draft.
- Compare stored Studio citations with current originals and replace individual references with locally verified excerpts.
- The Windows installer now uses Tauri and WebView2 with bundled Node.js and PDF text indexing. Existing Electron libraries can be restored from a full ZIP or selected explicitly.
- Side chat keeps exact PDF source links and opens web AI providers in the default browser for manual handoff.
- Settings checks GitHub for a new Windows installer. This release uses a manual install when migrating from Electron.

## 0.9.5 — 2026-10-09 (local verification build; not publicly released)

- First-run onboarding now offers direct entry to the Library without PDF-engine installation or AI setup; those optional setup steps remain accessible from the welcome screen.
- Library load failures no longer masquerade as an empty collection. Users can retry, and failed refreshes retain the loaded tree and active Reader state. No document, sidecar, database, backup, or provider format changed.
- Knowledge source search now previews and returns through the anchor matching the query, including stable PDF identity, page, and valid saved rectangles; the canonical note is untouched.
- Local Library record search ranks matches before its result caps and clearly reports unavailable/failed PDFs, incomplete scans, and both the 300-candidate and 100-result caps in chat and concept synthesis. Discovery still scans at most 5,000 records across 200 PDFs, so larger libraries are not fully covered; explicitly selected canonical IDs are prioritized for hash-checked preview without changing the eight-record/8,000-character outbound limit.
- These targeted usability/retrieval changes improve specialist-workflow readiness; market popularity and end-to-end professional learning outcomes remain unvalidated by human research.

## 0.9.4 — Current Windows app refresh

- Package the latest Reader annotation fallback, Studio-draft retrieval, and study-workflow UI clarity changes in a freshly built Windows x64 NSIS installer. This local verification build is not a public release.

## Unreleased

- Reader에서 선택 문장을 표시로 저장하거나 기존 하이라이트를 근거 대화에 바로 담을 수 있습니다. 근거 답변을 Studio 초안으로 저장하면 전송 내용과 대조를 마친 인용을 참고 자료로 함께 보관합니다.
- 라이브러리와 Knowledge에서 같은 통합 검색을 사용합니다. 범위가 지정된 독립 근거 대화에서 전송할 출처와 인용문을 미리 보고, Codex 답변의 인용은 실제 전송 근거와 대조합니다.
- Studio의 선택 구간 수정 제안, Knowledge의 원본 메모·주제 링크와 백링크, 충돌 사본을 보존하는 Markdown 미러를 추가했습니다.
- 등록한 `.xlsx`의 헤더·행·수식·캐시 값으로 검색하고, Excel 화면에서 시트와 행 근거를 확인할 수 있습니다.

- Knowledge의 정리된 노트 화면에 통합 로컬 검색을 추가했습니다. 원본 메모, 현재 위키, Sources 편집본과 저장된 Studio 초안을 검색하고, 열기 전에 저장된 자료를 다시 확인합니다.
- 통합 검색에서 Reader 하이라이트·영역 메모·저장 대화, Research 문서·프로젝트·완료 분석과 이미 색인된 PDF 본문도 찾을 수 있습니다. 결과를 열 때 저장된 문서 식별자와 원본 해시, 지원되는 페이지 범위를 다시 확인합니다.

- Added Korean project handoff and PC-reset recovery guides with source setup, current design/work references, and separate private Library backup/restore instructions. App version, storage formats and release behavior are unchanged.
- Simplified Knowledge provenance wording and expanded manual origin choices: direct notes default to `일반 메모`, with options for ideas, firsthand observations/experiments, material read, information heard from others, and practical experience/knowhow. AI answers keep their reserved origin label. Existing provenance IDs and format-2 note/backup data remain compatible; no migration is performed.
- Reader now keeps a calm, actionable notice visible when the annotations response explicitly says native PDF annotations were not read; the link opens the existing PDF tool setup in Settings. The notice ignores raw runtime warning text and never claims that unread native annotations are absent.
- Fixed the optional PDF-annotation read fallback on Windows: prefer an installed Python executable over the inert `python3.exe` Store alias, and when no Python executable can run return an explicitly partial sidecar result instead of a 500. Ordinary PDF parse errors and sidecar read failures remain errors; native-write failure still reports `embedded: false` while preserving the PageDock sidecar.
- Polished the Sources/Studio record-synthesis screens with clearer Korean source labels, a legible unverified-draft status, less repeated selection/count copy, and default-hidden technical IDs. Added a text-only accessible info hint that opens by hover, keyboard focus, or click/touch and dismisses with Escape or outside interaction; its portal is clamped to the viewport. Existing opt-in and exact outbound preview remain visible. No storage, schema, or provider behavior changed.
- Closed one learning/reuse gap: saved Studio drafts can be deliberately included in concept-synthesis search and existing opt-in Library record chat. Drafts remain unpublished, unverified working interpretations (not literature evidence), retain stable draft IDs and source citations, and open back to the exact Studio draft. Current-PDF retrieval requires a matching saved document/page reference and does not borrow a PDF anchor. Exact server-owned previews and existing freshness checks remain in force; no new storage format or provider was added.
- Reworked concept synthesis into a continuous workspace with separate question and local search keyword, persistent explicitly selected source basket across queries, ordered canonical-ID server resolution, bounded exact-preview review, and responsive selected-source/proposal panes. Late searches and changed question/provider/source selections invalidate stale async previews and proposals; the save route rechecks the approved source snapshot before creating a new Studio draft. No live provider use or storage/schema changes.
- Protected Studio's initially empty editor from overwriting asynchronously loaded drafts; added load/retry and save states, a save-before-request-review action, readable review-inbox destination wording, and clearer distinction between local drafts and reviewed Knowledge.
- Clarified Sources/Knowledge navigation and memo/help text for the everyday draft-first flow. Existing Knowledge review remains optional and explicit.
- Added opt-in, local record-aware PDF chat: default-off questions trigger bounded, debounced retrieval only while enabled; users can exclude records and inspect the exact hashed excerpts before sending. Current-PDF scope is default, Library scope is explicit, and provider prompts share one escaped JSON data block across Codex CLI, account fallback, and Claude. Previously sent provider history cannot be recalled. Sources concept synthesis now previews the exact bounded records before AI and saves only a new Studio draft for the existing explicit Knowledge review flow. A generated proposal is bound to its question, provider, selected records, and preview hash; changing them disables saving the stale result. No SQLite, sidecar, or backup-manifest migration.
- Improved concept-synthesis picking with query-centered local excerpts, visible omitted/result-cap counts, stale-search clearing, and no automatic source selection. The synthesis prompt also asks for a source-grounded retrieval check and a concrete next-reading/verification action; output remains an editable, unverified AI proposal.
- Added local Studio-draft search across titles, draft text, and saved source snapshots, with explicit Knowledge-unpublished labels and stable draft-ID reopening for synthesized concepts. The Reader-first PDF continuation flow is unchanged.
- Added Sources and Studio workspaces: local memo/manual web clips with optional capture-time classification (personal memo and web clip by default), responsive type/tag filters with a collapsible desktop rail, and metadata over existing Knowledge/Research records; saved local drafts with a compact reference shelf, per-request inclusion, outbound preview, explicit AI proposal review/apply/undo, and capture into the existing Knowledge review inbox (never direct wiki overwrite). Store writes are atomic and malformed stores fail closed; interrupted memo capture is recoverable. Stable PDF document IDs and saved page/rect focus are reused for source return. Existing portable backup v2 collects `.annot/sources-studio.json`; browser-only unsaved recovery is not portable. No SQLite or backup-manifest migration.
- Expanded local Knowledge discovery to search curated topics and captured source memos together, with previews and source-type filters. Topic source notes now expose stable-document-id Reader links that open the current PDF at the saved page and briefly focus valid saved rectangles; invalid/missing geometry remains page-only, and source text is not recreated as a selection. No Knowledge/SQLite/backup schema changed.
- Fixed a packaged Windows startup crash where `electron-updater` logging could raise `EPIPE` after the launcher closed its stdout/stderr pipe. Only broken-pipe logging failures are suppressed; update checking and download/install behavior are unchanged.
- Guarded Research project bootstrap/membership, document-detail loads, polling, and mutation completions against slower responses from an earlier selection, including A→B→A revisits. Project switches clear stale document/detail/index/search state, dirty title/kind/patent drafts survive background refreshes and in-flight saves, and delayed deletion refreshes the current project without stealing selection. No persistence, schema, backup, or API contract changed.
- Added a calm collapsible Research source-finding guide for Crossref/OpenAlex discovery and lawful public copies via Unpaywall, author repositories, or institutional libraries. Unofficial paywall-bypass/mirror routes such as Sci-Hub are unsupported, unlinked, and not recommended.
- Added an explicit `공개 PDF 가져오기` confirmation that asks the user to verify the provider and terms before the existing `pdfUrl`-gated download path runs; renamed `원문 페이지` to `제공처에서 열기`.
- Cleared stale results when changing Research provider tabs, kept local materials visible until a query is submitted, improved empty-result guidance, and exposed the selected provider state with `aria-pressed`.
- Validate complete PNG/JPEG payloads for visual Knowledge notes and bound multipart requests before parsing.
- Publish concurrent same-hash image blobs without overwriting or swallowing unrelated filesystem errors.
- Keep original image attachments visible during Knowledge proposal review.
- Verify exact visual Knowledge asset bytes across portable v1/v2 backup restore tests.
- Bound JSON Knowledge capture by request bytes, note count, aggregate text, per-note text, and source-name length.
- Clear stale NAS status when its target changes and stream replica ZIP hashes instead of buffering whole archives.
- Remove obsolete macOS package targets from the Windows-only build configuration.

## 0.9.3 — Visual Knowledge notes

- Added deliberate local PNG/JPEG image memos for diagrams, circuit captures, and photographs: one short explanation plus a 10 MB-or-smaller image is retained in the existing Knowledge inbox without an OCR or AI vision step.
- Kept visual bytes separate from Knowledge JSON as integrity-checked content-addressed `.annot/knowledge-assets` files, so duplicate images are stored once while the same caption with another diagram is not lost to text-only deduplication.
- Projected explicitly selected image memos into the existing read-only mobile PDF and retained them through the existing portable backup v2 collector. Unselected images never enter the phone copy; a corrupt/missing image produces an honest return-to-Windows notice.
- Preserved Knowledge format 2, SQLite schema 1, annotation-sidecar version 1, portable-backup manifest v2, AI text-only boundary, and passive NAS snapshot design. Image files are never automatically sent to an AI or web provider.

## 0.9.2 — NAS safety snapshots

- Added an opt-in, device-local NAS protection target for a Windows-accessible folder such as a mapped Synology SMB share. PageDock first completes and verifies its local PDF-excluding portable v2 backup, then copies and SHA-256-checks a partial ZIP before publishing it in `PageDock-Backups/Auto`.
- The active Library, `.annot` sidecars, sessions, and SQLite database remain local. A NAS copy failure is visible in Settings but never delays a Reader save or invalidates a successful local backup. NAS credentials, URLs, account tokens, live sync, and direct NAS database/PDF access are not introduced.
- Separate snapshot retention is fourteen successful automatic generations; it never overwrites a different same-name archive. Existing local/bridge retention and portable backup v1/v2 compatibility are unchanged.

## 0.9.1 — Reading and recall usability

- Added local source-record search, semantic-kind filtering, and result navigation without changing source anchors or study state.
- Added a finite current-PDF recall practice flow, temporary answer scratchpad, keyboard actions, and guarded asynchronous loading/mutations.
- Prevented Korean IME confirmation Enter from submitting PDF/side-chat questions; comparison notes now use the latest question and guard unsaved closure.
- Bounded expanded web-AI controls and clarified the full-app-restart limitation of unsaved local drafts.
- Included explicit mobile Knowledge selection, recovery regressions, and a Korean 20-minute study quickstart; source and recoverable backups remain separate from phone reading copies.

## Unreleased — Provenance-gated Knowledge promotion

- Extended the mobile reading shelf with explicitly selected standalone Knowledge topics and captured memos, including a searchable summary picker. The existing read-only PDF/receipt and conflict safeguards remain separate from full ZIP recovery; unselected notes and side-chat history are not implicitly exported.

- Simplified the sidechat web handoff surface around independent `질문 복사` and `답변 가져오기` actions. Request details and the exact outbound preview remain recoverable, while draft answers are kept intact and visibly rejected at the 80,000-character boundary instead of being silently truncated.
- Added an optional sidechat-only `내 이해 / 아직 확인할 점` reflection on the canonical user question. It is explicitly saved with the existing locked session mutation, survives existing backup round trips, remains separate from PDF/Knowledge/highlight state, and is excluded from PageDock/web outbound prompts.
- Verified the packaged Windows Reader directly with a synthetic two-page PDF: both pages render readable text, page navigation and zoom work, text selection can be highlighted and memoed, the independent side-chat returns to the exact source page, and a restart retains the PDF/reading position/annotation. No user data or real web-AI send was used.
- Fixed a scroll-mode PDF re-entry race: document load now prepares the saved page and adjacent shells and restores the saved page after the shells mount, so a persisted page opens readable in the first Reader view instead of requiring a manual page change.
- Completed the second-AI follow-up review: side-chat web requests now persist immutable prompt/answer/source snapshots with stable ids, explicit independent-vs-review intent, copy acknowledgement, and request-bound imports. Saved requests and pasted explanations survive reload and remain portable through the existing session backup v1/v2 paths without changing SQLite or the manifest.
- Hardened side-chat re-entry and native web tabs: local question saves are single-flight/idempotent, draft keys include the Library/session/request or bounded unsaved target, edited drafts are revision-safe, stale session/request operations cannot select or clear a newer task, and the Electron `WebContentsView` controller single-flights loads, clamps bounds, hides on overlays/minimize, and cleans up each provider independently.
- Hardened side-chat re-entry: a newly typed question cannot inherit an older web target, web answer/model drafts stay scoped to their session/question/provider across popup reopen, and stale embedded-tab loads or native views cannot overwrite the current tab/overlay.
- Added an independent `사이드채팅` Electron popup. Its local `sidechat` sessions, PageDock AI turns, drafts, and provider state stay outside PDF conversation history; a bounded Reader selection can be handed over without automatic sending, and source return preserves document identity/page/rects.
- Added explicit semi-manual web-AI tabs for DeepSeek, ChatGPT, Claude, and Gemini. Each uses a separate provider partition or safe system-browser fallback, shows the exact outbound mode/prompt, and accepts only a user-pasted response. Saved explanations are additive, labelled as direct paste with unknown model metadata when applicable, and never auto-score or promote content.
- Hardened session persistence for overlapping Chat/DeepSeek writers: per-`sessions.json` locking and latest-read domain patches preserve concurrent messages, imports, and other-session updates, while delete/rename/move writers share the same boundary and cannot resurrect a removed session from stale state.
- Made the manual DeepSeek bridge recoverable before the first AI answer: an explicit bounded selection question is saved in the existing PDF session first, survives a primary quota/offline failure, retries by stable request ID, and can hold a single manual explanation on the user anchor without creating a fake assistant or provider session. Existing assistant-linked imports continue to compare only when a real primary answer exists.
- Made the DeepSeek manual bridge re-entry safe: every persisted selection-anchored answer can reopen `답변 붙여넣기`, drafts are preserved per task during the app session, question-copy and web-open recover independently, repeated identical imports are idempotent, and older imported answers remain selectable.
- Improved the comparison view with the original question, collapsible excerpt/page return, shared chat Markdown/math rendering, factual acquisition labels, response-length guidance, and keyboard Escape/focus trap/restore. Codex connection validation now checks auth/model catalogs without executing a real turn and distinguishes login-only from confirmed model availability.
- Fixed Codex connection for the OpenCodex Windows app: when the logged-in desktop app exposes only its protected internal binary, PageDock now uses the existing ChatGPT OAuth account session through the Codex account transport instead of treating the account as unavailable. Connection validation checks the authenticated model catalog without spending a turn, and fallback chat reuses the bounded saved conversation. Provider errors such as exhausted usage limits are shown as plain-language guidance.
- Fixed the collapsed library rail: the old vertical `탐색기` label could render Korean glyphs upside down or visually broken, so the narrow state now uses a stable folder icon with a tooltip instead of rotated text.
- Hardened Windows PDF rendering for otherwise valid documents that can show a blank page in Electron: PageDock now disables PDF.js worker-side OffscreenCanvas/image-decoder acceleration in favor of the stable canvas path, and it remounts the current document once after a transient page-render failure without losing Reader state.
- Refined the Reader after a screen-by-screen visual review without changing any persisted format: selection actions now anchor below the end of the selected source (and flip above only at the viewport edge); unresolved amber marks gain a subtle darker boundary so they cannot be confused with the operating system's blue live selection; and the record drawer contracts to 288px below 1440px while retaining the wider desktop reading layout.
- Made figure, table, and equation recording source-visible: the editor is now a keyboard-contained responsive right sheet rather than a source-covering popup, so a reader can keep the original page in view while assigning a type and optional memo. Escape and outside-click close it when no save is in progress.
- Re-established Reader-first navigation presentation: Library remains the sole prominent top-level work area, while existing Research and Knowledge destinations live under a compact `더보기` menu. Names, routes, data, and every existing workflow remain unchanged.
- Added an explicit DeepSeek Web Manual Bridge for a second, user-requested view of an existing selection-anchored PDF answer. It previews and copies only that selection plus the original question, opens an isolated DeepSeek web session for direct user login/send, and accepts only a user-pasted answer back into the same local session for a non-judgmental side-by-side comparison. It never automates the web chat, reads web content or credentials, promotes knowledge, resolves study state, changes SQLite, or changes the backup manifest.
- Tightened the short-session Reader return path without adding a dashboard: Library rows now show the existing saved page, unresolved count, and last-read date; opening remains a deliberate user action and restores the existing resume position.
- Made the Library re-entry choice calmer: its top `계속 읽기` card has one primary `이어서 읽기` action, while `다시 볼 것 N` is a small link that opens the same PDF's existing unresolved drawer filter. `이해 필요` remains the in-reading mark; later views use `다시 볼 것` and explicit `이해 완료` wording without creating a second queue or study state.
- Closed the visible unresolved loop in the Reader record drawer: an anchored `이해 필요` item can be returned to its source and explicitly marked understood in place. This never invokes AI or creates a recall card automatically.
- Reduced AI-first and management-heavy wording without changing storage: the application title, Research analysis action, and Knowledge navigation now foreground reading, personal memos, and user review while retaining clear pre-action remote-AI disclosure.
- Separated the Settings surface into clearly labelled `휴대폰에서 읽기` and `PageDock 복구 백업` panels. Mobile output remains a one-way read-only PDF; every existing manual/automatic backup and restore entry point remains visible.
- Added a provider-neutral Mobile Bridge for a user-selected external folder. An explicit stable-document mobile shelf generates a phone-width `PageDock-Mobile.pdf` with selectable Reader records, clearly labelled user notes/AI answers, recall cards, source-linked Knowledge, and disposable rendered visual regions. It never copies the live Library or persists visual crops.
- Refined the Mobile Bridge as a deliberate derived-artifact workflow: automatic mobile publication is opt-in and defaults off, relevant projected changes persist as a visible dirty state, and opted-in publishes use a 90-second debounce plus a ten-minute minimum interval. Original Library save, mobile-snapshot publish, and full backup now use distinct language and state feedback; normal external-folder failure receives one delayed retry, while external modification or deletion blocks automatic replacement.
- Added SHA-256 receipt/conflict handling for the mobile PDF: externally changed output blocks automatic replacement until the user explicitly preserves the modified pair under `Mobile/Conflicts`.
- Hardened automatic backup publication: local snapshots are written as partial ZIPs, fully reopened and manifest-verified before publication, then copied byte-identically to configured bridge `Backups/Auto`. Local and bridge automatic snapshots independently retain three successes; bridge manual full ZIPs include PDFs and are never auto-pruned.
- Automatic metadata backups now retain the latest three snapshots, while manually downloaded full ZIP backups remain outside automatic cleanup.
- Softened the Windows study surface from cool system blue-gray to a quiet paper-neutral hierarchy. Important, needs-understanding, resolved, AI-reference, and real-error treatments now use separate muted roles and continue to include text/icon state cues rather than relying on color.
- Made the Reader selection action bar smaller and source-centered, with compact icons and less visually dominant AI styling. Improved the no-document, inline Reader-search, and global-search guidance so a reader can take the next local action without guessing.
- Reframed Knowledge presentation without changing its provenance or review contract: `정리된 노트`, `바뀐 점`, `AI 초안 · 확인 전`, and `다시 볼 표시` communicate personal review rather than an approval workflow or AI truth claim. Research filename metadata gaps now reassure the user that reading and local saving still work.
- Refined the Reader around the source-first loop: the document title now keeps a compact current-page cue, `기록 보기` moved into secondary document tools, and a new `이해 필요` save can open the unresolved record filter directly. The selection bar now consistently reads `중요 / 이해 필요 / AI 설명 / 메모`.
- Made the PDF AI trust strip quieter and more exact: it keeps the selected PDF scope visible, states that personal/work/Knowledge memos are excluded, and avoids a repeated confirmation dialog. Knowledge review cards now visibly separate `AI 초안 · 확인 전` from the personally confirmed note and its manual recheck state.
- Made the study loop's destinations explicit: after a learning, work, or visual save, the Reader status offers `기록에서 보기` and opens the matching non-resizing record view; the PDF chat composer now labels the exact source scope sent for this turn and that personal/work/Knowledge notes are excluded by default.
- Refined the Reader command hierarchy without changing stored study data: primary selection actions are now important, needs-understanding, note, and ask-AI; semantic, review, work, and translation actions remain available from More. Reader records now use a non-resizing right overlay drawer with reading/learning, work, and visual-region views. Visual-region capture opens a compact source-adjacent editor and keeps passive region outlines subtle until selected or focused.
- Clarified the Knowledge boundary in the composer: a captured memo stays in the local inbox until the user explicitly runs `원격 AI로 정리`; provenance is labeled as source/context metadata rather than truth or trust, and the remote-AI connection state is secondary instead of a persistent warning.
- Added durable visual-region anchors for figure, table, equation, process-condition, and custom PDF areas. They use only stable document identity, page-relative rectangle, user kind/memo, and timestamps in the existing `.annot` sidecar; crop images, thumbnails, OCR, AI interpretation, SQLite schema changes, and backup-manifest changes remain out of scope.
- Added explicit, review-gated promotion from a PDF highlight or persisted AI answer into the existing local Knowledge inbox. Promotion preserves the existing source anchor and can include the highlight memo; it never creates a wiki revision directly.
- Added provenance classes for `문헌 주장`, `업무 관찰`, `개인 가설`, and `AI 추론`, plus optional original-date and AI-answer metadata. They are additive optional fields in the existing format-2 knowledge JSON; SQLite schema, backup manifest, and legacy JSON read behavior are unchanged.
- Added an intentionally narrow manual `재검토 표시` / `재검토 완료` flow. It records human attention without changing a topic body, `updatedAt`, or revision. Publication age never automatically creates expiry, stale, or truth state.

## 0.9.0 — 2026-08-31

- Added a current-PDF Evidence → Work Item loop for professional technical reading. A highlight can optionally be classified as `finding`, `verify`, `discuss`, or `try`; its existing note remains the interpretation or follow-up text, while Verify/Discuss/Try may be marked done independently of study `resolvedAt`.
- Added a compact Work filter in the existing highlight list and a separate Evidence Brief Markdown export. It includes only promoted source highlights, groups Findings/open/completed follow-ups, and links each item back to the existing `?pdf=&page=` Reader location.
- Stored only optional `workKind` and `workDoneAt` fields inside existing v1 annotation sidecars. No SQLite schema, sidecar version, backup manifest, task database, network service, or AI/Python dependency was added.
- Refined the Reader follow-through UI into independent learning/work record views, with exact-source cards, a footer-only secondary Ask for existing highlights, Library resume/unresolved/open-work summaries, and one responsive auxiliary slot for Chat or reading records. The Evidence Brief preview now uses that same work selector while preserving work-only Markdown export.

## 0.8.0 — 2026-08-31

- Added source-anchored manual Cloze cards. A learner selects a PDF sentence, then explicitly chooses one short original-text span to hide; the current-PDF Today queue, review dates, and exact source return are reused unchanged.
- Stored only optional `kind: "cloze"` plus `clozeText`/`clozeStart`/`clozeEnd` inside the existing v1 `study.cards` sidecar. Missing `kind` remains the prior basic recall card without a read-time migration; SQLite schema 1 and backup manifest v2 remain unchanged.
- Kept Cloze fully local and self-rated: no AI generation, automatic grading, multi-cloze, quiz choices, global study dashboard, or adaptive SRS.

## 0.7.0 — 2026-08-31

- Added a compact, current-PDF `오늘 복습` queue to Source-Anchored Recall. New cards are due today; `다시` returns a card tomorrow and `기억함` in three calendar days.
- Stored only optional date-only `review.nextReviewDate` state in the existing v1 `study.cards` sidecar. Existing 0.6 cards with no date remain due without a read-time migration write; SQLite schema 1 and backup manifest v2 remain unchanged.
- Kept all-card access, answer-hidden recall, editing, source return, offline/Python-free behavior, and exact document anchors. Adaptive SRS, notifications, streaks, cross-PDF queues, and a global study dashboard remain out of scope.

## 0.6.0 — 2026-08-31

- Added Source-Anchored Recall: manual, editable cards from a PDF selection or an anchored AI answer; answers stay hidden until requested and always return to the original PDF page/rect.
- Added minimal local review state (`again` / `remembered`, count, and last review time) without SM-2/FSRS scheduling, notifications, gamification, or a new database.
- Stored cards as optional `study.cards` data in the existing v1 annotation sidecar. Existing sidecars, highlights, sessions, backup manifest v2, and SQLite schema 1 remain compatible.

## 0.5.0 — 2026-08-31

- Added the local-first PDF study loop: compact text-selection actions, semantic highlight meanings, unresolved/resolved study state, and a filtered review list while retaining legacy native PDF highlight types.
- Added durable PDF chat source contexts, selection/page source chips that return to the Reader, and small PDF markers for completed anchored AI conversations.
- Added portable page-relative reading resume in paper metadata, preserving the older localStorage page fallback and avoiding FTS rebuilds for reading-position updates.
- Preserved `.annot` sidecar, legacy session, SQLite schema 1, and backup manifest v2 compatibility. AI and PyMuPDF remain optional; sidecar study state works without either.

## Large-PDF indexing (working tree)

- Replaced synchronous in-memory research indexing with a single-flight background job that reports real PDF page progress and permits cancellation while pages are being extracted.
- Streamed PyMuPDF page JSONL into disposable OS-temp NDJSON staging, re-verified the document path/stat/SHA-256 before commit, and atomically replaced chunks plus FTS so cancellation, source changes, and failures retain the prior index.
- Added clear restart recovery messaging, a commit-time cancellation boundary, idempotent same-document starts, and guarded automatic-title updates that cannot overwrite a user's later edit.
- Prefer the current `pymupdf` import in the extractor so the deprecated `fitz` compatibility warning cannot corrupt the stdout-only JSONL protocol, and prefer a concrete installed Python before Windows Store aliases; retained an older-PyMuPDF fallback and added an opt-in real-PDF integration test.

## 0.4.4 — 2026-08-02

- Added a shared `?` help button and `F1` shortcut with screen-specific tips, a full usage guide, and troubleshooting guidance.
- Added a device-local recursive knowledge memo folder scan. New small UTF-8 text files enter the inbox without changing their originals; duplicate content remains deduplicated.
- Added local long-note split previews for manual and folder imports without an extra AI call or knowledge-store migration.
- Added current-wiki Markdown export with `INDEX.md`, safe Windows filenames, atomic publication, and import-folder loop prevention.
- Added coverage for folder scanning, unchanged-file fingerprints, long-note splitting, export safety, and the existing knowledge invariants.

## Windows-only product direction (working tree)

- Declared Windows 10/11 x64 as PageDock's only supported platform.
- Retired the experimental Apple Silicon build, test, packaging, signing, and distribution plans. Historical Mac code and artifacts are unsupported and must not be distributed.

## macOS Apple Silicon port (working tree)

> Historical, superseded by the Windows-only product direction above. These artifacts are not supported or distributed.

- Added unsigned arm64 DMG/ZIP packaging and a private GitHub Actions friend-test workflow without changing the public release channel.
- Added macOS-native menus with the standard Close Window command, Dock window restoration, ICNS generation, Finder-safe Codex path detection, and ChatGPT OAuth setup guidance.
- Added a PageDock-managed Python virtual environment for PyMuPDF, macOS Keychain protection for optional research credentials, and platform-neutral application-data paths.

## Knowledge MVP (working tree)

- Added an experimental personal knowledge area with a loose-note inbox, local candidate selection, Codex-generated topic/update/conflict proposals, explicit approval, source provenance, and a revisioned Markdown wiki.
- Hardened the knowledge prototype with ChatGPT-OAuth-only server enforcement, multi-file capture and duplicate detection, bounded AI context, editable line diffs, stale-revision rejection, a non-destructive conflict queue, and restorable revision history.
- Added immediate Codex cancellation, a 285-second per-note timeout, first-error batch stopping with no automatic retries, verified byte-identical v1 rollback backups, persistent context-truncation warnings, collapsed long-document diffs, and Markdown result previews.
- Added local draft recovery, next-ten processing, demand-driven non-destructive OAuth status, bounded review/topic rendering, lazy Diff calculation, direct user wiki revisions, recoverable revision trash, conflict resolution notes, storage-size visibility, Korean user documentation, and Korean/English-only Electron locale packaging.

## 0.4.3 — 2026-07-31

- Incremented the application and Windows installer version so recipients can distinguish this build from the earlier 0.4.1 package.
- Removed duplicated Next/React/PDF production dependencies from the Electron shell package.
- Reduced the Windows installer from about 193 MB to 101.8 MB and the unpacked application from over 800 MB to 331.5 MB; Electron now packages only Korean and English locale resources.
- Unified the library, research, and settings headers and visual hierarchy; renamed the user-facing `기술 조사` area to `리서치`.
- Added explicit recovery approval when a PDF is replaced outside PageDock and completed DB/metadata/session/highlight rollback for failed internal rename or move operations.
- Added a Python-free fallback for backups up to 512MB, plus a metadata safety snapshot before every restore.
- Improved first-use and friend usability with visible PDF-add actions, optional PDF-tool setup, native library-folder selection, masked account identifiers, and a responsive research layout.
- Completed practical research gaps: persistent `전체 자료`, configured-only provider choices, Unpaywall DOI lookup, manual patent-number entry, project edit/delete, profile terminology editing, and FTS over claims and personal notes/tags.

## 0.4.0

- Added project-based `기술 조사`, local FTS5 search, editable analysis profiles, paper/patent metadata, and evidence-linked on-demand Codex reports.
- Added stable `documentId`/SHA-256 identity, safe rename, external move recovery, and ambiguity confirmation.
- Added Crossref, Unpaywall, optional OpenAlex, and patent-search/manual-import workflows.
- Added device-local encrypted optional provider credentials.
- Upgraded portable backups to normalized v2 research data while retaining v1 import and legacy `.annot` compatibility.
- Added repository direction, architecture, data-model, roadmap, state, and ADR documentation with release checks.
- Fixed standalone packaging so old installers are not recursively embedded; packaged startup now includes the Next 16 route runtimes omitted by standalone tracing.

## 0.3.0

- Added PageDock branding, desktop installer/update flow, managed library, backups/trash, selectable Codex model/reasoning, and PDF interaction fixes.
