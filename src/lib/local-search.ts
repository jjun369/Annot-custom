import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getWorkspaceRoot } from '@/lib/annot-sessions';
import { getKnowledgeSnapshot } from '@/lib/knowledge-store';
import { knowledgeProvenanceLabel } from '@/lib/knowledge-provenance';
import { findResearchSearchChunk, getDocumentById, getDocumentChunks, getResearchDb, listDocuments, searchDocuments, verifyResearchPdfIdentity } from '@/lib/research-db';
import { readStudioSearchInputs } from '@/lib/sources-studio';
import { LOCAL_SEARCH_KINDS, type EvidenceOrigin, type EvidenceReference, type EvidenceResolution, type EvidenceScope, type LocalSearchHit, type LocalSearchKind, type LocalSearchLocation, type LocalSearchResult } from '@/lib/local-search-types';
import { annotationOwner, conversationOwner, pdfSessionFolder, type SearchOwner, type SearchRecord } from '@/lib/local-search-reader';
import { buildKnowledgeReaderUrl } from '@/lib/knowledge-retrieval';
import { listOfficeIndexOwners, OfficeSourceError, resolveOfficeRowEvidence, type OfficeRowEvidence } from '@/lib/office-sources';
import type { ResearchDocument } from '@/types';

type IndexRow = Pick<LocalSearchHit, 'id' | 'kind' | 'revision' | 'title' | 'provenance' | 'location'> & { original: string; locator: string };
type OwnerState = { owner: SearchOwner; stamp: string; records?: SearchRecord[]; failed: boolean };

const SEARCH_LIMIT = 50;
const SEARCH_WINDOW = 300;
const CJK_RUN = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const WORDS = /[\p{L}\p{N}]+/gu;
const initialized = new WeakSet<DatabaseSync>();
const refreshes = new WeakMap<DatabaseSync, Promise<void>>();

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[‐‑‒–—−]/gu, '-').replace(/\s+/gu, ' ').trim();
}

function bigrams(word: string): string[] {
  const letters = [...word];
  return letters.slice(1).map((letter, index) => letters[index] + letter);
}

function cjkTokens(text: string): string {
  return [...text.matchAll(CJK_RUN)].map(([word]) => bigrams(word).join(' ')).join(' xboundaryx ');
}

function ftsQuery(text: string): string {
  return [...new Set(text.match(WORDS) ?? [])].slice(0, 32).map((word) => {
    // The Unicode word tokenizer supplies the only characters interpolated into FTS phrases.
    const grams = [...word.matchAll(CJK_RUN)].flatMap(([run]) => bigrams(run));
    if (grams.length && word.match(CJK_RUN)?.join('') === word) return `(words : "${word}" OR cjk : "${grams.join(' ')}")`;
    return `words : "${word}"`;
  }).join(' AND ');
}

function revisionFor(record: SearchRecord): string {
  return createHash('sha256').update(JSON.stringify(record)).digest('hex');
}

function contentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function recordDocuments(record: SearchRecord): string[] {
  return [...new Set([...(record.documentIds ?? []), ...(record.target?.documentId ? [record.target.documentId] : [])])];
}

function recordOrigin(record: Pick<SearchRecord, 'kind' | 'provenance'>): EvidenceOrigin {
  if (record.kind === 'report' || record.provenance === 'AI 답변') return 'ai_generated';
  if (record.kind === 'chunk' || record.kind === 'research' || record.kind === 'excel') return 'primary_source';
  return 'user_note';
}

async function canonicalRecords(): Promise<SearchRecord[]> {
  const [knowledge, studio] = await Promise.all([getKnowledgeSnapshot(), readStudioSearchInputs()]);
  const noteDocuments = new Map(knowledge.notes.map((note) => [note.id, (note.sourceAnchors ?? []).flatMap((anchor) => anchor.documentId ? [anchor.documentId] : [])]));
  return [
    ...knowledge.notes.flatMap((note): SearchRecord[] => {
      const source = studio.sources.get(`knowledge:${note.id}`);
      const title = note.title || note.sourceName;
      const records: SearchRecord[] = [{ kind: 'note', id: note.id, title,
        provenance: knowledgeProvenanceLabel(note.provenance?.kind), text: note.rawText,
        version: note.updatedAt, documentIds: noteDocuments.get(note.id), tags: [...(source?.tags ?? []), ...(source?.title && source.title !== title ? [source.title] : [])] }];
      if (source?.ownsText && source.textOverride?.trim() && source.textOverride !== note.rawText) {
        records.push({ kind: 'source', id: source.id, title: source.title ?? title, provenance: '사용자 편집본',
          text: source.textOverride, version: source.updatedAt, tags: source.tags, documentIds: noteDocuments.get(note.id) });
      }
      return records;
    }),
    ...knowledge.topics.map((topic): SearchRecord => ({ kind: 'topic', id: topic.id,
      title: topic.title, provenance: knowledgeProvenanceLabel(topic.provenance?.kind),
      text: topic.bodyMarkdown, version: String(topic.revision), tags: studio.sources.get(`wiki:${topic.id}`)?.tags,
      documentIds: topic.sourceNoteIds.flatMap((id) => noteDocuments.get(id) ?? []) })),
    ...studio.drafts.filter((draft) => draft.text.trim()).map((draft): SearchRecord => ({ kind: 'draft', id: draft.id,
      title: draft.title || '제목 없는 초안', provenance: 'Knowledge 미게시', text: draft.text, version: String(draft.revision),
      documentIds: draft.references.flatMap((reference) => reference.evidenceSnapshot?.anchor?.documentId ? [reference.evidenceSnapshot.anchor.documentId] : []) })),
  ];
}

async function fileVersion(file: string): Promise<string> {
  try {
    const info = await stat(file, { bigint: true });
    return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

function savedNotesOwner(root: string): SearchOwner {
  return { key: 'saved-notes', files: ['knowledge-store.json', 'sources-studio.json'].map((file) => path.join(root, '.annot', file)), load: canonicalRecords };
}

async function fingerprint(owner: SearchOwner): Promise<string> {
  return JSON.stringify([3, owner.version, ...(await Promise.all(owner.files.map(fileVersion)))]);
}

function availableDocuments(documents: ResearchDocument[]): Array<ResearchDocument & { currentPath: string }> {
  return documents.filter((document): document is ResearchDocument & { currentPath: string } =>
    Boolean(document.currentPath) && !document.missing && /^[a-z\d_-]{1,200}$/i.test(document.id));
}

function excelRecord(row: OfficeRowEvidence): SearchRecord {
  const { sheetId, sheetName, row: rowNumber, range } = row.locator;
  return { kind: 'excel', id: row.id, title: row.title, text: row.text, provenance: 'Excel 등록 원본', version: row.sha256,
    target: { documentId: row.documentId, spreadsheet: { sheetId, sheetName, row: rowNumber, range } } };
}

function evidenceLocation(target?: LocalSearchLocation): string {
  if (target?.spreadsheet) return `${target.spreadsheet.sheetName} · ${target.spreadsheet.range}`;
  return target?.page ? `p.${target.page}` : '';
}

async function listOwners(root: string): Promise<SearchOwner[]> {
  const documents = availableDocuments(await listDocuments());
  const byFolder = new Map<string, typeof documents>();
  for (const document of documents) {
    const folder = pdfSessionFolder(document.currentPath);
    if (!folder) continue;
    const members = byFolder.get(folder) ?? [];
    members.push(document);
    byFolder.set(folder, members);
  }
  const office = (await listOfficeIndexOwners()).map((owner): SearchOwner => ({ ...owner, load: async () => (await owner.load()).map(excelRecord) }));
  return [savedNotesOwner(root), ...await researchCatalogOwners(), ...office, ...documents.map(annotationOwner), conversationOwner('', documents),
    ...[...byFolder].map(([folder, members]) => conversationOwner(folder, members)),
    ...documents.filter((document) => document.indexedAt).map((document): SearchOwner => ({
      key: `chunk-tokens:${document.id}`, files: [], version: JSON.stringify([document.sha256, document.indexedAt, document.updatedAt]), chunkTokens: true,
      load: async () => (await getDocumentChunks(document.id)).flatMap((chunk) => {
        const tokens = cjkTokens(normalize(chunk.text));
        return tokens && chunk.page && chunk.page > 0 ? [researchRecord(document, { ...chunk, page: chunk.page, text: tokens })] : [];
      }),
    }))];
}

async function readResearchCatalogRecord(kind: 'project' | 'report', id: string): Promise<SearchRecord | undefined> {
  const db = await getResearchDb();
  if (kind === 'project') {
    const row = db.prepare('SELECT id, name, description, updated_at FROM projects WHERE id = ?').get(id);
    return row ? { kind, id, title: String(row.name), text: String(row.description ?? ''), provenance: '사용자 프로젝트', version: String(row.updated_at) } : undefined;
  }
  const row = db.prepare(`SELECT a.id, a.updated_at, a.report_json, d.display_title, d.id AS document_id
    FROM analysis_reports a JOIN documents d ON d.id = a.document_id WHERE a.id = ? AND a.status = 'succeeded'`).get(id);
  if (!row) return undefined;
  const items = JSON.parse(String(row.report_json)) as Record<string, unknown>;
  const text = Object.entries(items).flatMap(([key, value]) => key !== 'evidence' && typeof value === 'string' ? [value] : []).join('\n');
  return { kind, id, title: String(row.display_title), text, provenance: '저장된 AI 분석', version: String(row.updated_at), target: { documentId: String(row.document_id) } };
}

async function researchCatalogOwners(): Promise<SearchOwner[]> {
  const db = await getResearchDb();
  const rows = db.prepare(`SELECT 'project' AS kind, id, updated_at, name AS title FROM projects
    UNION ALL SELECT 'report' AS kind, a.id, a.updated_at, d.display_title AS title FROM analysis_reports a
      JOIN documents d ON d.id = a.document_id WHERE a.status = 'succeeded'`).all();
  return rows.map((row) => {
    const kind = row.kind as 'project' | 'report';
    const id = String(row.id);
    return { key: `${kind}:${id}`, files: [], version: JSON.stringify([row.updated_at, row.title]), load: async () => {
      const record = await readResearchCatalogRecord(kind, id);
      return record ? [record] : [];
    } };
  });
}

function initialize(db: DatabaseSync): void {
  if (initialized.has(db)) return;
  // These tables are derived and deliberately absent from the Research export allowlist.
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_search_owner_v2 (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, failed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS local_search_record_v2 (
      row_id INTEGER PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL,
      title TEXT NOT NULL, provenance TEXT NOT NULL, original TEXT NOT NULL, title_search TEXT NOT NULL,
      body_search TEXT NOT NULL, location TEXT NOT NULL, UNIQUE(owner, kind, id)
    );
    CREATE INDEX IF NOT EXISTS local_search_record_owner_v2 ON local_search_record_v2(owner);
    CREATE TABLE IF NOT EXISTS local_search_locator_v2 (row_id INTEGER PRIMARY KEY, locator TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS local_search_scope_v2 (row_id INTEGER NOT NULL, document_id TEXT NOT NULL, PRIMARY KEY(row_id, document_id));
    CREATE INDEX IF NOT EXISTS local_search_scope_doc_v2 ON local_search_scope_v2(document_id, row_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS local_search_fts_v2 USING fts5(words, cjk, tokenize = 'unicode61');
    CREATE TABLE IF NOT EXISTS local_search_chunk_v2 (row_id INTEGER PRIMARY KEY, owner TEXT NOT NULL, document_id TEXT NOT NULL, chunk_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS local_search_chunk_owner_v2 ON local_search_chunk_v2(owner);
    CREATE VIRTUAL TABLE IF NOT EXISTS local_search_chunk_fts_v2 USING fts5(cjk, tokenize = 'unicode61');
    DROP TABLE IF EXISTS local_search_fts_v1;
    DROP TABLE IF EXISTS local_search_record_v1;
    DROP TABLE IF EXISTS local_search_state_v1;
  `);
  initialized.add(db);
}

function updateIndex(db: DatabaseSync, changes: OwnerState[], removed: Set<string>): void {
  const deleteFts = db.prepare('DELETE FROM local_search_fts_v2 WHERE rowid IN (SELECT row_id FROM local_search_record_v2 WHERE owner = ?)');
  const deleteRecords = db.prepare('DELETE FROM local_search_record_v2 WHERE owner = ?');
  const deleteLocators = db.prepare('DELETE FROM local_search_locator_v2 WHERE row_id IN (SELECT row_id FROM local_search_record_v2 WHERE owner = ?)');
  const deleteScopes = db.prepare('DELETE FROM local_search_scope_v2 WHERE row_id IN (SELECT row_id FROM local_search_record_v2 WHERE owner = ?)');
  const deleteOwner = db.prepare('DELETE FROM local_search_owner_v2 WHERE id = ?');
  const insert = db.prepare(`INSERT INTO local_search_record_v2
    (owner, kind, id, revision, title, provenance, original, title_search, body_search, location)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING row_id`);
  const insertFts = db.prepare('INSERT INTO local_search_fts_v2(rowid, words, cjk) VALUES (?, ?, ?)');
  const setOwner = db.prepare('INSERT OR REPLACE INTO local_search_owner_v2(id, fingerprint, failed) VALUES (?, ?, ?)');
  const insertLocator = db.prepare('INSERT OR REPLACE INTO local_search_locator_v2(row_id, locator) VALUES (?, ?)');
  const insertScope = db.prepare('INSERT OR IGNORE INTO local_search_scope_v2(row_id, document_id) VALUES (?, ?)');
  const deleteChunkFts = db.prepare('DELETE FROM local_search_chunk_fts_v2 WHERE rowid IN (SELECT row_id FROM local_search_chunk_v2 WHERE owner = ?)');
  const deleteChunks = db.prepare('DELETE FROM local_search_chunk_v2 WHERE owner = ?');
  const insertChunk = db.prepare('INSERT INTO local_search_chunk_v2(owner, document_id, chunk_id) VALUES (?, ?, ?) RETURNING row_id');
  const insertChunkFts = db.prepare('INSERT INTO local_search_chunk_fts_v2(rowid, cjk) VALUES (?, ?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM local_search_locator_v2 WHERE row_id NOT IN (SELECT row_id FROM local_search_record_v2); DELETE FROM local_search_scope_v2 WHERE row_id NOT IN (SELECT row_id FROM local_search_record_v2);');
    for (const owner of removed) {
      deleteFts.run(owner);
      deleteLocators.run(owner);
      deleteScopes.run(owner);
      deleteRecords.run(owner);
      deleteChunkFts.run(owner);
      deleteChunks.run(owner);
      deleteOwner.run(owner);
    }
    for (const { owner, stamp, records, failed } of changes) {
      setOwner.run(owner.key, stamp, Number(failed));
      if (failed || !records) continue;
      if (owner.chunkTokens) {
        deleteChunkFts.run(owner.key);
        deleteChunks.run(owner.key);
        for (const record of records) {
          const [documentId, chunkId] = JSON.parse(record.id) as [string, string];
          const row = insertChunk.get(owner.key, documentId, chunkId)!;
          insertChunkFts.run(row.row_id, record.text);
        }
        continue;
      }
      deleteFts.run(owner.key);
      deleteLocators.run(owner.key);
      deleteScopes.run(owner.key);
      deleteRecords.run(owner.key);
      const unique = new Map(records.map((record) => [`${record.kind}:${record.id}`, record]));
      for (const record of unique.values()) {
        const title = normalize(record.title);
        const body = normalize(record.text);
        const words = [title, body, normalize([record.provenance, ...(record.tags ?? [])].join(' '))].join(' ');
        const location = evidenceLocation(record.target);
        const row = insert.get(owner.key, record.kind, record.id, revisionFor(record), record.title, record.provenance, record.text, title, body, location)!;
        insertFts.run(row.row_id, words, cjkTokens(words));
        insertLocator.run(row.row_id, JSON.stringify(record.target ?? null));
        for (const documentId of recordDocuments(record)) insertScope.run(row.row_id, documentId);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function refreshIndex(db: DatabaseSync, root: string, rebuild = false, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const owners = await listOwners(root);
  const states = new Map(db.prepare('SELECT * FROM local_search_owner_v2').all().map((row) => [String(row.id), row]));
  const removed = new Set(states.keys());
  const changes: OwnerState[] = [];
  for (let start = 0; start < owners.length; start += 48) {
    signal?.throwIfAborted();
    const batch = await Promise.all(owners.slice(start, start + 48).map(async (owner): Promise<OwnerState | undefined> => {
      removed.delete(owner.key);
      try {
        const state = states.get(owner.key);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const stamp = await fingerprint(owner);
          if (!rebuild && state?.fingerprint === stamp && !state.failed) return undefined;
          const records = await owner.load();
          if (await fingerprint(owner) === stamp) return { owner, stamp, records, failed: false };
        }
        throw new Error('자료가 변경 중입니다.');
      } catch (error) {
        if (owner.key === 'saved-notes') throw error;
        return { owner, stamp: '', failed: true };
      }
    }));
    for (const entry of batch) if (entry) changes.push(entry);
  }
  for (let start = 0; start < changes.length; start += 48) {
    await Promise.all(changes.slice(start, start + 48).map(async (entry) => {
      if (!entry.failed && await fingerprint(entry.owner).catch(() => null) !== entry.stamp) entry.failed = true;
    }));
  }
  signal?.throwIfAborted();
  if (getWorkspaceRoot() !== root) throw new Error('검색 도중 라이브러리가 변경되었습니다.');
  if (changes.length || removed.size) updateIndex(db, changes, removed);
}

async function currentIndex(rebuild = false, signal?: AbortSignal): Promise<DatabaseSync> {
  const root = getWorkspaceRoot();
  const db = await getResearchDb();
  initialize(db);
  if (rebuild) {
    while (refreshes.has(db)) {
      signal?.throwIfAborted();
      await refreshes.get(db)?.catch(() => undefined);
    }
  }
  const pending = refreshes.get(db) ?? refreshIndex(db, root, rebuild, signal);
  refreshes.set(db, pending);
  try {
    await pending;
    if (getWorkspaceRoot() !== root) throw new Error('검색 도중 라이브러리가 변경되었습니다.');
    return db;
  } finally {
    if (refreshes.get(db) === pending) refreshes.delete(db);
  }
}

export async function rebuildLocalSearch(signal?: AbortSignal): Promise<void> {
  await currentIndex(true, signal);
}

function excerpt(original: string, title: string, query: string): string {
  const terms = [query, ...(query.match(WORDS) ?? [])];
  const lower = original.toLowerCase();
  const match = terms.map((term) => lower.indexOf(term)).find((index) => index >= 0);
  const start = Math.max(0, (match ?? 0) - 60);
  return original ? `${start ? '…' : ''}${original.slice(start, start + 280)}${original.length > start + 280 ? '…' : ''}` : title;
}

function researchRecord(document: ResearchDocument, chunk?: { id: string; page: number; text: string }): SearchRecord {
  return {
    kind: chunk ? 'chunk' : 'research', id: chunk ? JSON.stringify([document.id, chunk.id]) : document.id,
    title: document.displayTitle, text: chunk?.text ?? document.abstractText,
    provenance: chunk ? 'PDF 색인 본문' : '리서치 문서 정보', version: chunk ? `${document.sha256}:${document.indexedAt}` : document.updatedAt,
    target: { documentId: document.id, ...(chunk ? { page: chunk.page } : {}) },
  };
}

function toHit(record: SearchRecord, query: string): LocalSearchHit {
  return { id: record.id, kind: record.kind, revision: revisionFor(record), title: record.title, provenance: record.provenance,
    ownerId: record.target?.conversation?.sessionId ?? record.target?.documentId ?? record.id, contentHash: contentHash(record.text),
    origin: recordOrigin(record), rank: 0, target: record.target,
    excerpt: excerpt(record.text, record.title, query), location: evidenceLocation(record.target) };
}

function searchKoreanChunks(db: DatabaseSync, needle: string, documents: ResearchDocument[], candidateLimit: number, scope: string | null): LocalSearchHit[] {
  const terms = needle.match(WORDS) ?? [];
  const words = terms.flatMap((term) => (term.match(CJK_RUN) ?? []).filter((run) => bigrams(run).length > 0));
  const singleCjk = [...needle].length === 1 && [...needle.matchAll(CJK_RUN)].length > 0;
  if (!words.length && !singleCjk) return [];
  const match = words.map((word) => `"${bigrams(word).join(' ')}"`).join(' AND ');
  const byId = new Map(documents.map((document) => [document.id, document]));
  const rows = singleCjk ? db.prepare(`SELECT document_id, id, text, page FROM document_chunks
    WHERE page > 0 AND instr(text, ?) > 0 AND (? IS NULL OR document_id IN (SELECT value FROM json_each(?)))
    ORDER BY ordinal, id LIMIT ?`).all(needle, scope, scope, candidateLimit)
    : db.prepare(`SELECT c.document_id, d.id, d.text, d.page FROM local_search_chunk_fts_v2
    JOIN local_search_chunk_v2 c ON c.row_id = local_search_chunk_fts_v2.rowid
    JOIN local_search_owner_v2 o ON o.id = c.owner AND o.failed = 0
    JOIN document_chunks d ON d.id = c.chunk_id AND d.document_id = c.document_id
    WHERE local_search_chunk_fts_v2 MATCH ? AND (? IS NULL OR c.document_id IN (SELECT value FROM json_each(?)))
    ORDER BY bm25(local_search_chunk_fts_v2), d.id LIMIT ?`).all(match, scope, scope, candidateLimit);
  return rows.flatMap((row) => {
    const document = byId.get(String(row.document_id));
    const body = normalize(String(row.text));
    if (!document || document.missing || !document.currentPath || !terms.every((term) => body.includes(term))) return [];
    return [toHit(researchRecord(document, { id: String(row.id), page: Number(row.page), text: String(row.text) }), needle)];
  });
}

async function searchResearch(db: DatabaseSync, documents: ResearchDocument[], needle: string, kind: LocalSearchKind | undefined,
  documentIds: string[] | undefined, candidateLimit: number) {
  if (kind && kind !== 'chunk' && kind !== 'research') return { hits: [], capped: false };
  const research = await searchDocuments(needle, undefined, documentIds);
  const hits = kind === 'research' ? [] : searchKoreanChunks(db, needle, documents, candidateLimit, documentIds === undefined ? null : JSON.stringify(documentIds));
  const indexedChunks = new Set(hits.map((hit) => hit.id));
  for (const { document } of research) {
    if (kind !== 'research' && document.currentPath && !document.missing && document.indexedAt && document.sha256) {
      const chunk = await findResearchSearchChunk(document.id, needle);
      if (chunk) {
        const hit = toHit(researchRecord(document, chunk), needle);
        if (!indexedChunks.has(hit.id)) hits.push(hit);
      }
    }
    if (kind !== 'chunk') hits.push(toHit(researchRecord(document), needle));
    if (hits.length >= candidateLimit) break;
  }
  return { hits, capped: research.length === 100 || hits.length >= candidateLimit };
}

export async function evidenceScopeDocuments(scope?: EvidenceScope): Promise<string[] | undefined> {
  if (!scope?.projectId) return scope?.documentIds;
  const members = (await listDocuments(scope.projectId)).map((document) => document.id);
  if (!scope.documentIds) return members;
  const allowed = new Set(scope.documentIds);
  return members.filter((id) => allowed.has(id));
}

interface SearchOptions { scope?: EvidenceScope; limit?: number; cursor?: string }

function emptySearch(): LocalSearchResult {
  const counts = Object.fromEntries(Object.keys(LOCAL_SEARCH_KINDS).map((name) => [name, 0])) as LocalSearchResult['counts'];
  return { hits: [], counts, truncated: false, unavailableDocuments: 0, unindexedDocuments: 0, failedSources: 0 };
}

export async function searchLocalRecords(query: string, kind?: LocalSearchKind, options: SearchOptions = {}): Promise<LocalSearchResult> {
  const needle = normalize(query);
  const terms = [...new Set(needle.match(WORDS) ?? [])].slice(0, 32);
  const singletons = terms.filter((term) => [...term].length === 1 && [...term.matchAll(CJK_RUN)].length > 0);
  const singletonSet = new Set(singletons);
  const match = ftsQuery(terms.filter((term) => !singletonSet.has(term)).join(' '));
  const { counts } = emptySearch();
  if (!match && !singletons.length) return emptySearch();
  const offset = options.cursor && /^\d{1,3}$/.test(options.cursor) ? Math.min(SEARCH_WINDOW, Number(options.cursor)) : 0;
  const limit = Number.isSafeInteger(options.limit) ? Math.max(1, Math.min(SEARCH_LIMIT, options.limit!)) : SEARCH_LIMIT;
  const candidateLimit = offset + limit + 1;
  const db = await currentIndex();
  const documentIds = await evidenceScopeDocuments(options.scope);
  const scoped = documentIds === undefined ? null : JSON.stringify(documentIds);
  const scopeFilter = `(? IS NULL OR (record.kind = 'project' AND record.id = ?) OR (
    EXISTS (SELECT 1 FROM local_search_scope_v2 s WHERE s.row_id = record.row_id)
    AND NOT EXISTS (SELECT 1 FROM local_search_scope_v2 s WHERE s.row_id = record.row_id
      AND s.document_id NOT IN (SELECT value FROM json_each(?)))))`;
  const scopeParameters = [scoped, options.scope?.projectId ?? null, scoped];
  for (const row of db.prepare(`SELECT record.kind, COUNT(*) AS count FROM local_search_record_v2 record
    JOIN local_search_owner_v2 owner ON owner.id = record.owner WHERE owner.failed = 0 AND ${scopeFilter} GROUP BY record.kind`).all(...scopeParameters)) {
    counts[row.kind as LocalSearchKind] = Number(row.count);
  }
  const filter = `owner.failed = 0 AND (? IS NULL OR record.kind = ?) AND ${scopeFilter}`;
  const shortTermFilter = `NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(record.title_search, value) = 0 AND instr(record.body_search, value) = 0)`;
  const rows = db.prepare(`SELECT record.kind, record.id, record.revision, record.title, record.provenance, record.original, record.location, locator.locator
    FROM ${match ? 'local_search_fts_v2 JOIN local_search_record_v2 AS record ON record.row_id = local_search_fts_v2.rowid' : 'local_search_record_v2 AS record'}
    JOIN local_search_owner_v2 owner ON owner.id = record.owner
    JOIN local_search_locator_v2 locator ON locator.row_id = record.row_id
    WHERE ${match ? 'local_search_fts_v2 MATCH ? AND ' : ''}${shortTermFilter} AND ${filter}
    ORDER BY CASE WHEN record.title_search = ? THEN 0 WHEN instr(record.title_search, ?) > 0 THEN 1
      WHEN instr(record.body_search, ?) > 0 THEN 2 ELSE 3 END, ${match ? 'bm25(local_search_fts_v2) / CASE WHEN record.kind = \'chat\' THEN 2.0 ELSE 1.0 END,' : ''} record.kind, record.id LIMIT ?`)
    .all(...(match ? [match] : []), JSON.stringify(singletons), kind ?? null, kind ?? null, ...scopeParameters,
      needle, needle, needle, candidateLimit) as unknown as IndexRow[];
  const documents = await listDocuments();
  const membership = documentIds && new Set(documentIds);
  const visibleDocuments = membership ? documents.filter((document) => membership.has(document.id)) : documents;
  const available = availableDocuments(visibleDocuments);
  const unindexedDocuments = available.filter((document) => !document.indexedAt).length;
  const unavailableDocuments = visibleDocuments.filter((document) => document.missing).length;
  counts.research = visibleDocuments.length;
  counts.chunk = available.length - unindexedDocuments;
  let failedSources = Number(db.prepare('SELECT COUNT(*) AS count FROM local_search_owner_v2 WHERE failed <> 0').get()?.count ?? 0);
  const { hits: research, capped } = await searchResearch(db, visibleDocuments, needle, kind, documentIds, candidateLimit).catch(() => {
    failedSources += 1; return { hits: [], capped: false };
  });
  const hits: LocalSearchHit[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < Math.max(rows.length, research.length); index += 1) {
    const row = rows[index];
    const researchHit = research[index];
    if (row && !seen.has(`${row.kind}:${row.id}`)) {
      seen.add(`${row.kind}:${row.id}`);
      const { original, locator, ...hit } = row;
      const target = JSON.parse(locator) as LocalSearchLocation | null;
      hits.push({ ...hit, target: target ?? undefined, excerpt: excerpt(original, hit.title, needle), origin: recordOrigin(hit),
        ownerId: target?.conversation?.sessionId ?? target?.documentId ?? hit.id, contentHash: contentHash(original), rank: 0 });
    }
    if (researchHit) hits.push(researchHit);
  }
  const next = offset + limit;
  return { hits: hits.slice(offset, next).map((hit, index) => ({ ...hit, rank: offset + index + 1 })), counts,
    truncated: capped || hits.length > next, ...(hits.length > next && next < SEARCH_WINDOW ? { nextCursor: String(next) } : {}),
    unavailableDocuments, unindexedDocuments, failedSources };
}

async function lookupRecord(owner: SearchOwner, kind: LocalSearchKind, id: string) {
  const before = await fingerprint(owner);
  const record = (await owner.load()).find((item) => item.kind === kind && item.id === id);
  return await fingerprint(owner) === before ? record : undefined;
}

function readerUrl(target: LocalSearchLocation, pdfPath: string, sessionFolder?: string): string | null {
  const url = buildKnowledgeReaderUrl({ path: pdfPath, documentId: target.documentId, page: target.page ?? 1, rects: target.rects });
  if (!url || !target.conversation) return url;
  const params = new URLSearchParams(url.split('?')[1]);
  params.set('readerSession', target.conversation.sessionId);
  params.set('readerMessage', target.conversation.messageId);
  params.set('readerSessionFolder', sessionFolder ?? '');
  return `/?${params}`;
}

export async function resolveLocalEvidence(reference: Omit<EvidenceReference, 'revision'> & { revision?: string }, scope?: EvidenceScope): Promise<EvidenceResolution> {
  const { kind, id, revision } = reference;
  const scoped = await evidenceScopeDocuments(scope);
  const allowed = scoped && new Set(scoped);
  function finish(record: SearchRecord | undefined, href?: string): EvidenceResolution {
    if (!record) return { state: 'missing' };
    const documentIds = recordDocuments(record);
    if (allowed && !(kind === 'project' && id === scope?.projectId)
      && (!documentIds.length || !documentIds.every((documentId) => allowed.has(documentId)))) {
      return { state: 'out_of_scope' };
    }
    if (revision && revisionFor(record) !== revision) return { state: 'changed' };
    const { excerpt: preview, rank, ...hit } = toHit(record, '');
    void preview; void rank;
    return { state: 'current', evidence: { ...hit, documentIds, text: record.text, href } };
  }
  if (kind === 'note' || kind === 'topic' || kind === 'source' || kind === 'draft') {
    const record = await lookupRecord(savedNotesOwner(getWorkspaceRoot()), kind, id);
    const href = kind === 'source' ? `/sources?source=${encodeURIComponent(id)}` : kind === 'draft' ? `/studio?draft=${encodeURIComponent(id)}`
      : `/knowledge?${kind}=${encodeURIComponent(id)}`;
    return finish(record, href);
  }
  if (kind === 'project' || kind === 'report') {
    const record = await readResearchCatalogRecord(kind, id);
    const params = kind === 'project' ? new URLSearchParams({ project: id })
      : new URLSearchParams({ document: record?.target?.documentId ?? '', report: id });
    return finish(record, `/research?${params}`);
  }
  if (kind === 'excel') {
    try {
      if (allowed) {
        let key: unknown;
        try { key = JSON.parse(id); } catch { return { state: 'missing' }; }
        if (!Array.isArray(key) || typeof key[0] !== 'string') return { state: 'missing' };
        if (!allowed.has(key[0])) return { state: 'out_of_scope' };
      }
      const row = await resolveOfficeRowEvidence(id);
      if (!row) return { state: 'missing' };
      const params = new URLSearchParams({ document: row.documentId, sheet: row.locator.sheetId, row: String(row.locator.row) });
      return finish(excelRecord(row), `/office?${params}`);
    } catch (error) {
      if (error instanceof OfficeSourceError) return { state: error.code === 'not_found' ? 'missing' : 'changed' };
      throw error;
    }
  }
  let parts: unknown;
  try { parts = kind === 'research' ? [id] : JSON.parse(id); } catch { return { state: 'missing' }; }
  if (!Array.isArray(parts) || typeof parts[0] !== 'string' || !/^[a-z\d_-]{1,200}$/i.test(parts[0])) return { state: 'missing' };
  if (allowed && !allowed.has(parts[0])) return { state: 'out_of_scope' };
  const document = await getDocumentById(parts[0]);
  if (!document) return { state: 'missing' };
  if (kind === 'research') {
    return finish(researchRecord(document), `/research?document=${encodeURIComponent(document.id)}`);
  }
  if (!document.currentPath || document.missing) return { state: 'missing' };
  const current = { ...document, currentPath: document.currentPath };
  let record: SearchRecord | undefined;
  let sessionFolder: string | undefined;
  if (kind === 'chunk' && typeof parts[1] === 'string') {
    const chunk = await findResearchSearchChunk(document.id, '', parts[1]);
    if (chunk) record = researchRecord(document, chunk);
  } else if (kind === 'chat') {
    for (const folder of new Set([pdfSessionFolder(document.currentPath), ''])) {
      record = await lookupRecord(conversationOwner(folder, [current]), kind, id);
      if (record) { sessionFolder = folder; break; }
    }
  } else if (kind === 'highlight' || kind === 'region') {
    record = await lookupRecord(annotationOwner(current), kind, id);
  }
  if (!record?.target) return { state: 'missing' };
  if ((revision && revisionFor(record) !== revision) || !(await verifyResearchPdfIdentity(document, record.target.page))) return { state: 'changed' };
  const href = readerUrl(record.target, document.currentPath, sessionFolder);
  return href ? finish(record, href) : { state: 'changed' };
}

export async function resolveLocalSearchNavigation(kind: LocalSearchKind, id: string, revision: string): Promise<{
  state: 'current' | 'missing' | 'changed'; href?: string;
}> {
  const result = await resolveLocalEvidence({ kind, id, revision });
  if (result.state !== 'current') return { state: result.state === 'out_of_scope' ? 'missing' : result.state };
  const href = ['note', 'topic', 'source', 'draft'].includes(kind) ? undefined : result.evidence.href;
  return { state: 'current', ...(href ? { href } : {}) };
}

export async function resolveLocalSearchHit(kind: LocalSearchKind, id: string, revision: string) {
  return (await resolveLocalSearchNavigation(kind, id, revision)).state;
}

export async function findLocalBacklinkCandidates(marker: string) {
  if (!/^(note|topic):[a-z\d_-]{1,200}$/i.test(marker)) return [];
  const db = await currentIndex();
  const match = ftsQuery(normalize(marker));
  const rows = db.prepare(`SELECT record.kind, record.id, record.title FROM local_search_fts_v2
    JOIN local_search_record_v2 record ON record.row_id = local_search_fts_v2.rowid
    JOIN local_search_owner_v2 owner ON owner.id = record.owner AND owner.failed = 0
    WHERE local_search_fts_v2 MATCH ? AND record.kind IN ('topic', 'note', 'draft', 'source')
    AND (instr(record.original, ?) > 0 OR instr(record.original, ?) > 0) ORDER BY record.kind, record.id LIMIT 100`)
    .all(match, `[[${marker}]]`, `[[${marker}|`);
  return rows.map((row) => ({ kind: row.kind as 'topic' | 'note' | 'draft' | 'source', id: String(row.id), title: String(row.title) }));
}

export async function searchLocalFallback(query: string, kind?: LocalSearchKind): Promise<LocalSearchResult> {
  const result = emptySearch();
  const needle = normalize(query);
  const hits = (await canonicalRecords()).slice(0, 5_000).filter((record) => (!kind || record.kind === kind)
    && normalize(`${record.title} ${record.text}`).includes(needle)).slice(0, SEARCH_LIMIT)
    .map((record, index) => ({ ...toHit(record, needle), rank: index + 1 }));
  return { ...result, hits, fallback: true, failedSources: 1 };
}
