# Personal knowledge inbox

Status: Experimental implementation included in the PageDock 0.4.4 working tree.

## User goal

The user continuously writes loose Korean/English technical notes in ordinary text files. PageDock should accept those notes with almost no preparation, use Codex through the user's ChatGPT OAuth login to propose a coherent topic wiki, preserve contradictions, and keep every derived statement traceable to the untouched source note.

The user is a reviewer, not a classifier. Ordinary capture must not require a title, tag, folder, or ontology. When a Reader highlight, AI answer, or a deliberately labelled direct note enters the inbox, a single provenance class is allowed because its origin needs to remain visible later; it is not an authority score or a taxonomy.

## Optional organization in Native Preview

The Notes workspace lets readers create nested folders, view a branch together with its descendants, and move existing memos without editing the text. A visual map uses those same parent links. It creates no additional copy of a memo. New notes can be saved without a folder and collected later from 미분류. Tags remain available across folders. Folder selection is independent of provenance, wiki approval and the device-local folder used for importing text files.

The native storage contract is documented in [Data model](../DATA_MODEL.md#native-note-folders). See the [Korean guide](../KNOWLEDGE_USER_GUIDE_KO.md) for the user workflow.

## Primary flow

1. Paste text or drop multiple `.txt`, `.md`, or `.markdown` files into the inbox. Direct manual notes default to `general_note` and may optionally be marked as `personal_hypothesis`, `work_observation`, `literature_claim`, `learned_from_others`, or `practical_knowhow`. A deliberately selected PNG/JPEG diagram, screenshot, or photo (up to 10 MB) may accompany a short explanation as one local image memo.
2. A Reader highlight or persisted AI answer may use `지식 후보로 보내기` to enter the same inbox with its existing source anchor and explicit provenance class. This is not a direct wiki write.
3. Exact duplicate text contents are skipped by SHA-256 regardless of filename. Image notes additionally include immutable image hashes, so the same explanation with a different diagram remains a distinct capture; identical image bytes are stored once.
4. Choose automatic or a specific model from the account's Codex catalog. Automatic uses the recommended model. If a saved manual model disappears, choose automatic or another model before the next run. Process one note, the next ten, or the explicitly confirmed full queue. Processing is sequential and supports stop-after-current and immediate cancellation. Automatic mode can try one other catalog model within the same 285-second limit if its first model is rejected.
5. Local term matching selects at most eight candidate topics. `knowledge-ai.ts` additionally caps candidate context to about 36,000 characters total and 6,000 per topic. Long topics use explicit head/tail excerpts, and every affected review retains a visible context warning.
6. Codex returns schema-constrained `create`, `update`, or `conflict` proposals.
7. The user reviews a line diff, optionally edits the proposed title/summary/Markdown, then accepts or rejects it.
8. Accepted creates/updates and direct user edits append a monotonic topic revision. Accepted conflicts create a separate open conflict and do not modify the current wiki.

## Authentication contract

Knowledge processing is deliberately ChatGPT-OAuth-only. The server route must require both:

```text
authenticated === true
authMethod === "ChatGPT"
```

Do not weaken this check to generic Codex authentication. Generic authentication would also accept API-key billing, which directly violates the user's requirement. The UI check is explanatory only; the server check in `api/knowledge/process` is authoritative.

OAuth removes direct API-key setup and API-key billing. It does not make processing local. The UI must continue to state that the selected source note and candidate topic excerpts are sent to OpenAI through Codex.

Authentication status is demand-driven rather than polled. Check on knowledge-page entry, explicit refresh, reconnect completion, and authoritatively before each AI run. A generic error must never call logout or discard the last known good UI state; it changes the display to `연결 확인 필요` and keeps local knowledge features available.

## Selected-note Markdown export

The Knowledge page can merge explicitly selected source notes into one Markdown file for manual external use. The user can narrow the selection by tags and topics. Notes marked `sensitive` or `confidential` are excluded even when selected. Preview uses the latest saved Studio title/body overlay, reports excluded counts, and omits internal IDs and file paths from generated headers. Save rereads the sources and checks the preview hash; a changed note requires a new preview. The UI reminds the user to inspect the file for sensitive text before uploading it to an external AI service. This export is a derived `.md` convenience file, never a portable full Library backup.

## Storage and migration

Path: `.annot/knowledge-store.json`

Current format: version 2. `normalizeStore` reads both the original version-1 shape and version 2. Version 1 topics receive a synthetic current revision, notes receive a content hash/source name, pending reviews receive the current topic revision as their best-effort base, and conflicts default to an empty list.

Reading v1 is non-mutating. Immediately before the first v2 write, the exact v1 bytes are verified and preserved once as `.annot/knowledge-store.v1-backup-<sha256-prefix>.json`. The backup is published through a hard link from a completed temporary file, so a crash cannot expose a partially written rollback copy. The v2 store itself is serialized and validated, written to a temporary file, and atomically renamed. The existing portable-backup collector includes both files as ordinary library files. Do not move knowledge data into the research SQLite schema without a separate ADR, migration test, rollback plan, and backup compatibility test.

Historical revisions may be moved to `.annot/knowledge-revision-trash.json`. The current revision is protected. Trash is written before the active revision is removed; restore writes the active copy before deleting the trash entry. Both orders prefer a recoverable duplicate over data loss. Permanent deletion is a separate confirmed action. The trash file is included in portable backups.

Deliberately selected image bytes live separately at `.annot/knowledge-assets/<hash-prefix>/<sha256>.<ext>`. A `KnowledgeNote.attachments[]` entry stores only its matching SHA-256 id, MIME (`image/png` or `image/jpeg`), and byte length. Capture checks the actual file signature, writes/syncs/verifies a partial file before publish, and rechecks the bytes when serving or exporting. This is ordinary Library data, so the existing portable backup collector includes it without changing archive manifest v2. Image bytes never enter a remote Knowledge/Codex/web prompt automatically; if the user explicitly asks for remote organization, only the existing text-note contract is sent.

## State and invariants

Note states:

```text
inbox -> review -> integrated
               -> dismissed
error -> review (after retry)
```

Critical invariants:

- `rawText` is immutable after capture.
- A pending update records `baseRevision`; acceptance fails when the current topic revision differs.
- Topic revision numbers are monotonic. Restoring an old revision creates a new revision rather than deleting history.
- A conflict never changes `KnowledgeTopic.bodyMarkdown` merely because it was accepted into the conflict queue.
- Rejected proposals are retained for audit; a fully rejected note becomes `dismissed`, not silently reprocessed.
- AI output never writes storage directly. Application code validates and applies it.
- Candidate context stays bounded. Do not send the whole library to Codex.
- A cancelled Codex run returns the untouched note to `inbox`; it never creates a partial review.
- Batch processing stops at the first failed note. Retrying always requires an explicit user action.
- Direct wiki edits create a user-authored revision and preserve source-note links.
- Provenance classes say only where a note came from. They never create an automatic truth, confidence, expiry, or stale state.
- Manual review attention does not change the topic body, `updatedAt`, or revision number. A source date alone never requests a review.
- The current topic revision can never enter the revision trash.
- Review diffs are calculated only after the user opens the review detail.
- A visual attachment is deliberate user input, not an automatic PDF crop, OCR result, or inferred source. Missing/corrupt bytes are reported; they are never replaced by a guessed image.

## Code map

The inbox composer supports Markdown paste with automatic preview and a toggle back to source editing. Saved notes default to Markdown display when the content or filename identifies Markdown. Open a note to view its full body and captured attachments. A finished note can become a manually authored topic with a link to the untouched source. A copy to Studio starts a separate draft and carries a saved source reference. The record trash hides source notes and drafts from active lists, and restoration keeps their original IDs and content. Topic revision trash remains available from the wiki history.

- `src/lib/knowledge-store.ts`: versioned persistence, migration, state transitions, revision/conflict rules.
- `src/lib/knowledge-image-assets.ts`: local PNG/JPEG signature, content-addressed storage, and integrity-checked reads.
- `src/lib/knowledge-ai.ts`: bounded context and structured Codex prompt.
- `src/lib/knowledge-auth.ts`: shared OAuth-only predicate used by both UI and server.
- `src/lib/knowledge-diff.ts`: dependency-free bounded line diff.
- `src/app/api/knowledge/**`: capture, OAuth-gated processing, review editing/resolution, conflicts, restore.
- `src/app/api/knowledge/auth`: fast, no-cache CLI OAuth status for the knowledge UI; processing still rechecks authorization independently.
- The knowledge page calls the auth endpoint once on entry and again only after explicit refresh or reconnect. Ordinary data refreshes never spawn a CLI status process.
- `src/app/knowledge/page.tsx`: orchestration and top-level UX, including combined topic/source-note retrieval and stable-ID Reader return.
- `src/lib/knowledge-retrieval.ts`: local topic/memo search, provenance labels, bounded previews, and current-library PDF target resolution. Reader links open the saved page only; selection highlights are not restored.
- `src/components/knowledge/KnowledgeReviewCard.tsx`: proposal diff/edit/accept UI.
- `src/components/knowledge/KnowledgeWikiPanel.tsx`: direct editing, history, revision trash, and source UX.
- `src/components/knowledge/KnowledgeConflictCard.tsx`: conflict evidence and resolution notes.
- `docs/KNOWLEDGE_USER_GUIDE_KO.md`: end-user instructions and recovery guidance.
- `tests/knowledge-core.test.ts`: data safety invariants.
- `tests/knowledge-image-assets.test.ts`: image deduplication, immutable references, and invalid-input rejection.
- `tests/knowledge-diff.test.ts`: diff behavior.

## Known limitations and next revisions

1. Folder and browser file import use a local split preview for long compound files; users still choose whether to capture the proposed pieces.
2. Batch processing is sequential and safely stops at the first failure. The note states persist, but the visible done/total counter does not resume after an app restart.
3. Candidate retrieval is lexical and may miss semantically related Korean phrasing. Evaluate SQLite FTS/trigrams or an optional local embedding model only after real-note tests.
4. The wiki has local browsing/search, direct editing, revision restore, recoverable history cleanup, and current-projection Markdown export, but no topic merge/split yet.
5. Conflict resolution captures an explanation and can open the related wiki for a direct edit, but it does not automatically generate or apply a resolved topic proposal.
6. Line diff collapses long unchanged runs and preserves common prefixes/suffixes in the large-document fallback. It is still line-based rather than word-based.
7. Reader/AI promotion preserves a source anchor and Knowledge can return to its saved PDF page through the current stable document identity. This page-only link does not restore the original selection highlight. Knowledge still does not mix multiple private source scopes into an AI conversation.
8. The memo-folder path and fingerprint ledger are device-local; they are not restored as portable library data.
9. Image capture intentionally has no OCR, vision analysis, thumbnail cache, clipboard watcher, automatic PDF crop, or silent orphan cleanup. Use one descriptive memo per useful image and return to the PDF visual-region tool when the primary source is an existing PDF page.

## Do not do this

- Do not auto-apply AI proposals.
- Do not accept API-key authentication for knowledge processing.
- Do not overwrite a topic from a stale proposal.
- Retry automatically at most once, only for a model-availability rejection in automatic mode. All other retries require the author to start another run.
- Do not remove the v1 rollback copy or silently truncate candidate context.
- Do not turn every apparent contradiction into a replacement fact.
- Do not auto-send, OCR, classify, or derive a permanent crop from images. Do not delete unreferenced image blobs without an explicit future recovery/inspection workflow.
- Do not require tags, folders, scores, or an ontology during ordinary capture. Provenance choice stays a single optional/confirmed origin label for the narrow flows that need it.
- Do not add graphs, chat, web research, or elaborate ontologies before the capture/review loop is proven with real notes.

## Verification

Run:

```powershell
npm run docs:check
npm run lint
npx tsc --noEmit --incremental false
npm run test
npm run build
```

Real-use validation should include 30-50 mixed Korean technical notes, duplicate files, two proposals generated from the same topic revision, version-dependent facts, a genuine unresolved contradiction, interrupted batch processing, proposal editing, and revision restoration.
