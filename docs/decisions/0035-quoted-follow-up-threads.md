# ADR 0035: Quoted PDF chat follow-up threads

## Status

Accepted for the 0.13.0 Native Preview implementation.

## Decision

Persist each quoted follow-up as an additive `followUpThreads[]` field on its existing session record in `.annot/sessions.json`. A thread stores its stable ID, parent answer and question message IDs, optional parent thread ID, selected answer quote, the parent's already-approved `ChatSourceContext`, created/updated times, branch-local messages, and an optional composer draft. It does not duplicate the parent messages into the owning session's top-level `messages` array.

The server validates the owning session and answer IDs before creating a branch. Nested threads can quote an answer in their parent branch. Each prompt contains only the root parent question/answer and the selected ancestor branch through the quoted answer, plus that branch's own follow-up messages and quote. It excludes other branches, local record lookup, and full PDF/page reading. Existing model and reasoning preferences remain the owning session's values. A per-process native guard rejects concurrent turns for the same branch across WebView windows.

A composer draft is stored with its branch through the existing session API boundary, so closing the panel, moving to a popout, or reopening it can recover the same text. Window handoffs carry only session, thread, and answer IDs. Existing `.annot/sessions.json` file collection already includes branches and drafts in portable backups; the session schema version and backup manifest remain unchanged, and older sessions without `followUpThreads` continue to load.

Saving an AI answer goes through the existing Knowledge note capture flow after an editable preview and explicit confirmation. Existing `sourceAnchors` store the optional PDF anchor. Bounded `ai_inference` provenance records the owning session ID, answer ID, provider/model, and generation time without putting internal references into the note body. No note is written on quote selection, command recognition, preview, or cancel.

## Consequences

- Closing a branch panel keeps its thread and draft; reopening by parent answer or thread ID reuses the same record.
- Top-level PDF/SideChat messages and unrelated branches remain unchanged.
- Backups need no manifest or database migration.
- Older clients that ignore the additive field still read the original session messages; they do not display the new branches.
- Session JSON can grow with saved branches and drafts; new threads are bounded per session and drafts are bounded by the native endpoint.

## Verification boundary

The storage and prompt boundaries are covered by focused synthetic checks and static validation. No account request, real Library, installed application, or public release is part of this decision.

Draft editing uses a per-thread owner ID. A newly opened WebView claims the branch and supersedes an older owner; native draft writes and chat turns reject stale owner IDs. The UI saves drafts after short idle periods and before close or move.
