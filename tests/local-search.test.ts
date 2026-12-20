import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';

let root: string;
let knowledgePath: string;
let studioPath: string;
let search: typeof import('@/lib/local-search');
let research: typeof import('@/lib/research-db');

const time = '2026-12-06T00:00:00.000Z';
const note = (id: string, title: string, rawText: string) => ({ id, title, rawText, createdAt: time, updatedAt: time });
const draft = (text: string, revision = 1) => ({ id: 'draft-a', title: '저장 초안', text, revision, createdAt: time, updatedAt: time, references: [] });

async function saveKnowledge(notes = [note('note-a', '산화막 관찰', '산화막센서기록: SiO₂–35 "NEAR"')]) {
  await writeFile(knowledgePath, JSON.stringify({ version: 1, notes,
    topics: [{ id: 'wiki-a', title: '위키 제목', bodyMarkdown: '위키산화막요약', revision: 2, updatedAt: time,
      revisions: [{ revision: 1, bodyMarkdown: '과거문구 전용', createdAt: time }] }], unknownField: 'preserve' }));
}

async function saveStudio(drafts = [draft('산화막초안 온도')]) {
  await writeFile(studioPath, JSON.stringify({ version: 1, drafts, sources: [
    { id: 'knowledge:note-a', title: '자료함 별칭', textOverride: '산화막편집 누설 센서 SiO₂–35 "NEAR"', ownsText: true,
      tags: ['소자'], textRevisions: [], createdAt: time, updatedAt: time },
    { id: 'pending:one', tags: [], textRevisions: [], createdAt: time, updatedAt: time,
      pendingCapture: { text: '복구대기 전용', sourceName: 'pending' } },
  ] }));
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pagedock-local-search-'));
  vi.stubEnv('PAGEDOCK_ROOT', root);
  vi.stubEnv('ANNOT_ROOT', root);
  vi.stubEnv('PAGEDOCK_CONFIG_DIR', path.join(root, 'config'));
  await mkdir(path.join(root, '.annot'));
  knowledgePath = path.join(root, '.annot', 'knowledge-store.json');
  studioPath = path.join(root, '.annot', 'sources-studio.json');
  search = await import('@/lib/local-search');
  research = await import('@/lib/research-db');
});

beforeEach(async () => { await Promise.all([saveKnowledge(), saveStudio()]); });

afterAll(async () => {
  research?.closeResearchDatabaseConnections();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

test('finds Korean substrings and mixed technical terms while preserving original text and distinct records', async () => {
  const result = await search.searchLocalRecords('산화막');
  expect(result.counts).toMatchObject({ note: 1, topic: 1, source: 0, draft: 1 });
  expect(result.hits.map((hit) => hit.kind).sort()).toEqual(['draft', 'note', 'topic']);
  expect((await search.searchLocalRecords('센서'.normalize('NFD'))).hits.map((hit) => hit.id)).toEqual(['note-a']);
  expect((await search.searchLocalRecords('SiO2-35 "NEAR"')).hits[0]?.excerpt).toContain('SiO₂–35 "NEAR"');
  expect((await search.searchLocalRecords('" OR *', 'note')).hits).toEqual([]);
  expect((await search.searchLocalRecords('온도', 'draft')).hits.map((hit) => hit.id)).toEqual(['draft-a']);
  expect((await search.searchLocalRecords('센서기록')).hits).toEqual([]);
  expect((await search.searchLocalRecords('별칭', 'note')).hits.map((hit) => hit.id)).toEqual(['note-a']);
  expect((await search.searchLocalRecords('과거문구')).hits).toEqual([]);
  expect((await search.searchLocalRecords('복구대기')).hits).toEqual([]);
});

test('refreshes after committed changes, rejects stale and deleted selections, and fails closed on invalid data', async () => {
  const [hit] = (await search.searchLocalRecords('온도')).hits;
  expect(await search.resolveLocalSearchHit(hit.kind, hit.id, hit.revision)).toBe('current');
  await saveStudio([draft('새문구 전압', 2)]);
  const [old, fresh] = await Promise.all([search.searchLocalRecords('온도'), search.searchLocalRecords('전압')]);
  expect(old.hits).toEqual([]);
  expect(fresh.hits.map((item) => item.id)).toEqual(['draft-a']);
  expect(await search.resolveLocalSearchHit(hit.kind, hit.id, hit.revision)).toBe('changed');
  await writeFile(studioPath, '{malformed');
  await expect(search.searchLocalRecords('전압')).rejects.toThrow();
  await saveStudio([]);
  expect((await search.searchLocalRecords('전압')).hits).toEqual([]);
  expect(await search.resolveLocalSearchHit(hit.kind, hit.id, hit.revision)).toBe('missing');
});

test('rebuilds the derived index and keeps the preceding index when canceled before writing', async () => {
  await search.searchLocalRecords('온도');
  const db = await research.getResearchDb();
  const readCount = () => db.prepare('SELECT COUNT(*) AS count FROM local_search_record_v2').get()?.count;
  const count = readCount();
  const controller = new AbortController();
  controller.abort();
  await expect(search.rebuildLocalSearch(controller.signal)).rejects.toThrow();
  expect(readCount()).toBe(count);
  db.exec('DELETE FROM local_search_fts_v2; DELETE FROM local_search_record_v2;');
  await search.rebuildLocalSearch();
  expect(readCount()).toBe(count);
  expect((await search.searchLocalRecords('온도')).hits.map((hit) => hit.id)).toEqual(['draft-a']);
});

test('portable backup includes both canonical stores and excludes the SQLite index file', async () => {
  await search.searchLocalRecords('온도');
  const { createPortableBackup } = await import('@/lib/library-backup');
  const archive = await JSZip.loadAsync(await createPortableBackup(false));
  expect(await archive.file('library/.annot/knowledge-store.json')?.async('nodebuffer')).toEqual(await readFile(knowledgePath));
  expect(await archive.file('library/.annot/sources-studio.json')?.async('nodebuffer')).toEqual(await readFile(studioPath));
  expect(Object.keys(archive.files).some((name) => name.includes('pagedock.sqlite'))).toBe(false);
  expect(await archive.file('library/.annot/research-export.json')!.async('string')).not.toContain('local_search');
});

test('indexes 20,000 saved notes with 1,000 registered document identities and excludes derived rows from exports', async () => {
  await saveKnowledge(Array.from({ length: 20_000 }, (_, index) => note(`note-${index}`, `Fixture ${index}`,
    index === 19_999 ? 'markerlateterm 공통검색' : 'ordinary record 공통검색')));
  const db = await research.getResearchDb();
  const register = db.prepare(`INSERT INTO documents(id,current_path,file_name,display_title,kind,missing,created_at,updated_at)
    VALUES (?,?,?,?,?,0,?,?)`);
  db.exec('BEGIN IMMEDIATE');
  for (let index = 0; index < 1_000; index += 1) register.run(`bench-${index}`, `bench-${index}.pdf`, `bench-${index}.pdf`,
    `Benchmark ${index}`, 'paper', time, time);
  db.exec('COMMIT');
  const before = await readFile(knowledgePath);
  const studioBefore = await readFile(studioPath);
  const startBuild = performance.now();
  expect((await search.searchLocalRecords('markerlateterm')).hits.map((hit) => hit.id)).toEqual(['note-19999']);
  const buildMs = performance.now() - startBuild;
  const samples: number[] = [];
  for (let index = 0; index < 25; index += 1) {
    const startQuery = performance.now();
    await search.searchLocalRecords(index % 2 ? 'markerlateterm' : 'notpresentterm');
    samples.push(performance.now() - startQuery);
  }
  samples.sort((a, b) => a - b);
  const broad = await search.searchLocalRecords('공통검색');
  expect(broad.hits).toHaveLength(50);
  expect(broad.truncated).toBe(true);
  expect(broad.counts.note).toBe(20_000);
  const backup = await research.exportResearchData();
  expect(Object.keys(backup.tables as object).every((name) => !name.startsWith('local_search'))).toBe(true);
  expect((await readFile(knowledgePath)).equals(before)).toBe(true);
  expect((await readFile(studioPath)).equals(studioBefore)).toBe(true);
  const databaseBytes = Number(db.prepare('PRAGMA page_count').get()?.page_count) * Number(db.prepare('PRAGMA page_size').get()?.page_size);
  process.stdout.write(`20,000 saved notes and 1,000 document IDs (${cpus()[0]?.model}): initial search ${buildMs.toFixed(1)} ms; 25 warm selective/no-hit p95 ${samples[23].toFixed(1)} ms; SQLite pages ${databaseBytes} bytes\n`);
}, 60_000);

test('finds Reader records beyond document 200, reuses Research FTS, and opens stable source locations', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  await writeFile(path.join(root, 'research-fixture.pdf'), await pdf.save());
  const document = await research.ensureDocumentForPath('research-fixture.pdf');
  await research.replaceDocumentChunks(document.id, [{ page: 1, text: 'filament spectroscope 광학감응기록 RTN' }]);
  const project = await research.createProject({ name: 'Fixture 프로젝트', description: '프로젝트참조' });
  const report = await research.saveAnalysisReport({ documentId: document.id, projectId: project.id,
    profileId: 'profile-general', status: 'succeeded', report: { conclusion: '분석이력근거' } });
  const db = await research.getResearchDb();
  const register = db.prepare(`INSERT INTO documents(id,current_path,file_name,display_title,kind,missing,created_at,updated_at)
    VALUES (?,?,?,?,?,0,?,?)`);
  for (let index = 0; index < 205; index += 1) register.run(`fixture-${index}`, `fixture-${index}.pdf`, `fixture-${index}.pdf`,
    `Fixture ${index}`, 'paper', time, '2999-01-01');
  const annotations = path.join(root, '.annot', 'annotations');
  await mkdir(annotations, { recursive: true });
  const sidecar = path.join(annotations, `${document.id}.json`);
  const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.1 };
  await writeFile(sidecar, JSON.stringify({ documentId: document.id, highlights: [{ id: 'h-one', page: 1, text: '광학정합', rects: [rect] }],
    visualRegions: [{ id: 'r-one', page: 1, kind: 'figure', memo: '영역정합', rect, createdAt: time, updatedAt: time }] }));
  await writeFile(path.join(root, '.annot', 'sessions.json'), JSON.stringify([{ id: 'session-a', sessionKind: 'pdf',
    documentId: document.id, pdfPath: document.currentPath, title: 'Fixture conversation', createdAt: time, updatedAt: time,
    messages: [{ id: 'answer-a', role: 'assistant', content: '대화정합', timestamp: time }] }]));

  const result = await search.searchLocalRecords('정합');
  expect(result.hits.map((hit) => hit.kind).sort()).toEqual(['chat', 'highlight', 'region']);
  expect(result.unindexedDocuments).toBeGreaterThanOrEqual(205);
  const highlight = result.hits.find((hit) => hit.kind === 'highlight')!;
  const beforeRename = await search.resolveLocalSearchNavigation(highlight.kind, highlight.id, highlight.revision);
  expect(beforeRename).toMatchObject({ state: 'current', href: expect.stringContaining('focus=') });
  const chat = result.hits.find((hit) => hit.kind === 'chat')!;
  expect(await search.resolveLocalSearchNavigation(chat.kind, chat.id, chat.revision))
    .toMatchObject({ state: 'current', href: expect.stringContaining('readerMessage=answer-a') });

  const [chunk] = (await search.searchLocalRecords('spectroscope', 'chunk')).hits;
  expect(chunk).toMatchObject({ location: 'p.1', excerpt: 'filament spectroscope 광학감응기록 RTN' });
  expect((await search.searchLocalRecords('감응 RTN', 'chunk')).hits.map((hit) => hit.id)).toEqual([chunk.id]);
  expect(await search.resolveLocalSearchNavigation(chunk.kind, chunk.id, chunk.revision))
    .toMatchObject({ state: 'current', href: expect.stringContaining('page=1') });
  const [details] = (await search.searchLocalRecords('spectroscope', 'research')).hits;
  expect(await search.resolveLocalSearchNavigation(details.kind, details.id, details.revision))
    .toEqual({ state: 'current', href: `/research?document=${document.id}` });
  const [projectHit] = (await search.searchLocalRecords('프로젝트참조', 'project')).hits;
  expect(await search.resolveLocalSearchNavigation(projectHit.kind, projectHit.id, projectHit.revision))
    .toEqual({ state: 'current', href: `/research?project=${project.id}` });
  const [reportHit] = (await search.searchLocalRecords('분석이력근거', 'report')).hits;
  expect(await search.resolveLocalSearchNavigation(reportHit.kind, reportHit.id, reportHit.revision))
    .toEqual({ state: 'current', href: `/research?document=${document.id}&report=${report.id}` });

  await rename(path.join(root, 'research-fixture.pdf'), path.join(root, 'renamed-fixture.pdf'));
  db.prepare('UPDATE documents SET current_path = ? WHERE id = ?').run('renamed-fixture.pdf', document.id);
  expect(await search.resolveLocalSearchNavigation(highlight.kind, highlight.id, highlight.revision))
    .toMatchObject({ state: 'current', href: expect.stringContaining('renamed-fixture.pdf') });
  await writeFile(path.join(root, 'renamed-fixture.pdf'), 'modified PDF bytes');
  expect(await search.resolveLocalSearchHit(highlight.kind, highlight.id, highlight.revision)).toBe('changed');
  await writeFile(sidecar, '{broken');
  const partial = await search.searchLocalRecords('정합');
  expect(partial.failedSources).toBe(1);
  expect(partial.hits.map((hit) => hit.kind)).toEqual(['chat']);
}, 30_000);
