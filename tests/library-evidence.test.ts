import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const provider = vi.hoisted(() => vi.fn());
vi.mock('@/lib/codex-auth', () => ({ sendCodexChat: provider }));

let root: string;
let route: typeof import('@/app/api/library-evidence/route');
let research: typeof import('@/lib/research-db');
let scope: { mode: 'document'; documentIds: [string] };

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pagedock-evidence-'));
  vi.stubEnv('PAGEDOCK_ROOT', root);
  vi.stubEnv('ANNOT_ROOT', root);
  vi.stubEnv('PAGEDOCK_CONFIG_DIR', path.join(root, 'config'));
  await mkdir(path.join(root, '.annot'));
  const pdf = await PDFDocument.create();
  pdf.addPage();
  await writeFile(path.join(root, 'fixture.pdf'), await pdf.save());
  research = await import('@/lib/research-db');
  const [document, concurrent] = await Promise.all([
    research.ensureDocumentForPath('fixture.pdf'), research.ensureDocumentForPath('fixture.pdf'),
  ]);
  expect(concurrent.id).toBe(document.id);
  scope = { mode: 'document', documentIds: [document.id] };
  const rect = { x: 0.1, y: 0.1, width: 0.1, height: 0.1 };
  const { upsertSidecarHighlights } = await import('@/lib/highlight-sidecar');
  await upsertSidecarHighlights('fixture.pdf', [{ id: 'qa-highlight', page: 1, type: 'important', text: 'Reader 합성 발췌', note: '',
    pdfPath: 'fixture.pdf', position: rect, rects: [rect] }]);
  const store = await import('@/lib/knowledge-store');
  await store.captureKnowledgeNote('계면트랩 <근거문장> SiO₂', 'Synthetic note', { sourceAnchors: [{ id: 'anchor',
    scope: 'selection', documentId: document.id, page: 1, text: '계면트랩', rects: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.1 }] }] });
  await store.captureKnowledgeNote('계면트랩 범위 밖의 노트', 'Excluded note');
  await store.captureKnowledgeNote('공동 문서 묶음 근거', 'Mixed documents', { sourceAnchors: [document.id, 'another-document'].map((documentId) => ({
    id: `anchor-${documentId}`, scope: 'page', documentId, page: 1,
  })) });
  route = await import('@/app/api/library-evidence/route');
});

afterAll(async () => {
  research?.closeResearchDatabaseConnections();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

function post(body: unknown) {
  return route.POST(new NextRequest('http://localhost/api/library-evidence', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
}

test('scopes discovery and provider text, rejects fabricated citations and stale preview, and reopens a verified source', async () => {
  const results = await (await post({ action: 'search', query: '트랩', scope })).json();
  expect(results.hits).toHaveLength(1);
  const [hit] = results.hits;
  expect(hit.title).toContain('계면트랩');
  const refs = [{ kind: hit.kind, id: hit.id, revision: hit.revision }];
  const turn = { question: 'SiO2의 근거?', scope, refs };
  const previewResponse = await post({ ...turn, action: 'preview' });
  expect(previewResponse.status).toBe(200);
  const { snapshot } = await previewResponse.json();
  expect(snapshot.sources[0].quote).toContain('<근거문장>');
  expect(provider).not.toHaveBeenCalled();
  const { session } = await (await post({ action: 'new' })).json();
  expect((await post({ ...turn, action: 'send', sessionId: session.id, hash: 'changed' })).status).toBe(409);
  expect(provider).not.toHaveBeenCalled();
  provider.mockResolvedValueOnce({ model: 'mock', content: JSON.stringify({ answer: 'Result', citations: [
    { ref: 'S1', quote: '<근거문장>' }, { ref: 'S99', quote: '<근거문장>' }, { ref: 'S1', quote: 'fabricated' },
  ] }) });
  const response = await post({ ...turn, action: 'send', sessionId: session.id, hash: snapshot.hash });
  expect(response.status).toBe(200);
  const saved = (await response.json()).session;
  const answer = saved.messages[1];
  expect(answer.libraryCitations.map((item: { verified: boolean }) => item.verified)).toEqual([true, false, false]);
  expect(saved.messages[0].libraryEvidence.hash).toBe(snapshot.hash);
  const sent = provider.mock.calls[0][2] as string;
  expect(sent.length).toBe(snapshot.characters);
  expect(sent).not.toContain('범위 밖');
  expect(sent).not.toContain('<근거문장>');
  expect(JSON.parse(sent)[0].quote).toContain('<근거문장>');
  const open = await post({ action: 'open', sessionId: saved.id, answerId: answer.id, reference: 'S1', quote: '<근거문장>' });
  expect(await open.json()).toEqual({ href: `/knowledge?note=${hit.id}` });
  expect((await post({ action: 'open', sessionId: saved.id, answerId: answer.id, reference: 'S99', quote: '<근거문장>' })).status).toBe(404);
  const studioResponse = await post({ action: 'studio', sessionId: saved.id, answerId: answer.id });
  expect(studioResponse.status).toBe(201);
  const { draftId, referenceCount } = await studioResponse.json();
  expect(referenceCount).toBe(1);
  const { readStudioSearchInputs } = await import('@/lib/sources-studio');
  const draft = (await readStudioSearchInputs()).drafts.find((item) => item.id === draftId);
  expect(draft).toMatchObject({ text: 'Result', references: [{ excerpt: '<근거문장>', includeInRequest: false, libraryEvidenceRef: refs[0] }] });
  const sessions = await import('@/lib/annot-sessions');
  expect(await sessions.listSessions('.')).toEqual([]);
});

test('transfers the canonical Reader highlight into the scoped preview without invoking a provider', async () => {
  const [documentId] = scope.documentIds;
  const response = await post({ action: 'reader-highlight', documentId, highlightId: 'qa-highlight' });
  expect(response.status).toBe(200);
  const { hit } = await response.json();
  expect(hit).toMatchObject({ kind: 'highlight', excerpt: 'Reader 합성 발췌', target: { documentId, page: 1 } });
  const preview = await post({ action: 'preview', scope, refs: [hit], question: '합성 발췌?' });
  expect(preview.status).toBe(200);
  expect((await preview.json()).snapshot.sources[0].quote).toBe('Reader 합성 발췌');
  expect((await post({ action: 'reader-highlight', documentId, highlightId: 'missing' })).status).toBe(404);
});

test('compares PDF and Excel originals, saves only selected rows, and stages an explicitly reviewed citation replacement', async () => {
  const providerCalls = provider.mock.calls.length;
  const [documentId] = scope.documentIds;
  await research.replaceDocumentChunks(documentId, [{ page: 1, text: '납기 30일, 위약금 10원.' }]);
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file('xl/workbook.xml', '<workbook xmlns:r="urn:rels"><sheets><sheet name="비용" sheetId="1" r:id="r1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Type="urn:package/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>항목</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>납기 45일</t></is></c></row></sheetData></worksheet>');
  const { registerOfficeWorkbook } = await import('@/lib/office-sources');
  const office = await registerOfficeWorkbook('비용.xlsx', await zip.generateAsync({ type: 'nodebuffer' }));
  const documentIds = [documentId, office.documentId];
  const comparison = await post({ action: 'compare', documentIds, topics: ['납기', '위약금', '취소'] });
  expect(comparison.status).toBe(200);
  const { rows } = await comparison.json();
  expect(rows[0].cells).toMatchObject([
    { state: 'found', evidence: { quote: expect.stringContaining('30일'), location: 'p.1', href: expect.stringMatching(/^\/(?:workspace|reader|\?)/) } },
    { state: 'found', evidence: { quote: expect.stringContaining('45일'), location: '비용 · A2', href: expect.stringMatching(/^\/office\?/) } },
  ]);
  expect(rows[1].cells[1]).toEqual({ state: 'empty' });
  expect(rows[2].cells).toEqual([{ state: 'empty' }, { state: 'empty' }]);
  const save = await post({ action: 'compare-studio', documentIds, topics: ['위약금'], hashes: [rows[1].hash] });
  expect(save.status).toBe(201);
  const { draftId } = await save.json();
  const { readStudioSearchInputs, saveStudioDraft } = await import('@/lib/sources-studio');
  const original = (await readStudioSearchInputs()).drafts.find((draft) => draft.id === draftId)!;
  expect(original.references).toHaveLength(1);
  expect(original.references[0].libraryEvidenceRef?.kind).toBe('chunk');
  expect(original.text).toContain('근거 없음');
  expect(original.text).not.toContain('45일');
  const reference = original.references[0];

  await research.replaceDocumentChunks(documentId, [{ page: 1, text: '개정 계약의 위약금 25원.' }]);
  expect((await post({ action: 'compare-studio', documentIds, topics: ['위약금'], hashes: [rows[1].hash] })).status).toBe(409);
  const reviewed = await (await post({ action: 'review-reference', ref: reference.libraryEvidenceRef, quote: reference.excerpt })).json();
  expect(reviewed.state).not.toBe('current');
  expect((await post({ action: 'reference-candidate', ref: reference.libraryEvidenceRef, quote: reference.excerpt })).status).toBe(409);
  const fresh = await (await post({ action: 'compare', documentIds, topics: ['위약금'] })).json();
  const selected = fresh.rows[0].cells[0].evidence;
  const { candidate, reference: replacement } = await (await post({ action: 'reference-candidate', ref: selected, quote: selected.quote })).json();
  expect(candidate.quote).toContain('25원');
  const updated = await saveStudioDraft({ id: draftId, expectedRevision: original.revision, title: original.title,
    text: original.text, references: [{ ...replacement, sourceId: reference.sourceId }] });
  expect(updated.references[0]).toMatchObject({ excerpt: candidate.quote, libraryEvidenceRef: { revision: selected.revision }, includeInRequest: false });
  expect(updated.text).toBe(original.text);
  expect(provider).toHaveBeenCalledTimes(providerCalls);
});

test('enforces approved scope and the shared cumulative character and item budgets', async () => {
  const { createLibraryEvidenceLedger } = await import('@/lib/library-evidence');
  const ledger = createLibraryEvidenceLedger(7998, ['seen']);
  expect(ledger.consume(['seen'], 2)).toBe(true);
  expect(ledger.consume(['seen'], 1)).toBe(false);
  expect(ledger.consume(Array.from({ length: 8 }, (_, index) => `new${index}`), 0)).toBe(false);
  const { hits } = await (await post({ action: 'search', query: '범위 밖', scope: { mode: 'library' } })).json();
  expect(hits).toHaveLength(1);
  expect((await post({ action: 'preview', scope, refs: hits, question: '질문' })).status).toBe(403);
  expect((await post({ action: 'preview', scope, refs: Array(9).fill(hits[0]), question: '질문' })).status).toBe(413);
  const scoped = await (await post({ action: 'search', query: '묶음', scope })).json();
  expect(scoped.hits).toEqual([]);
  const mixed = await (await post({ action: 'search', query: '묶음', scope: { mode: 'library' } })).json();
  expect(mixed.hits).toHaveLength(1);
  expect((await post({ action: 'preview', scope, refs: mixed.hits, question: '질문' })).status).toBe(403);
});
