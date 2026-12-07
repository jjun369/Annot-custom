import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MAX_OFFICE_WORKBOOK_BYTES, parseOfficeWorkbook } from '@/lib/office-xlsx';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let root: string;
let office: typeof import('@/lib/office-sources');
let research: typeof import('@/lib/research-db');
let fixture: Buffer;

async function makeFixture(xmlPrefix = '') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file('xl/workbook.xml', '<workbook xmlns:r="urn:rels"><sheets><sheet name="시험 시트" sheetId="7" r:id="rIdSheet"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rIdSheet" Type="urn:package/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdShared" Type="urn:package/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rIdExternal" Type="urn:package/externalLink" Target="https://example.invalid/workbook" TargetMode="External"/></Relationships>');
  zip.file('xl/sharedStrings.xml', '<sst><si><t>계면센서</t></si></sst>');
  zip.file('xl/worksheets/sheet1.xml', `${xmlPrefix}<worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>측정</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>소자</t></is></c><c r="B2" t="inlineStr"><is><t>결과</t></is></c><c r="C2" t="inlineStr"><is><t>추가 식</t></is></c></row>
    <row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3"><f>7*2</f><v>14</v></c><c r="C3"><f>B3+1</f></c></row>
    </sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pagedock-office-test-'));
  vi.stubEnv('PAGEDOCK_ROOT', root);
  vi.stubEnv('ANNOT_ROOT', root);
  vi.stubEnv('PAGEDOCK_CONFIG_DIR', path.join(root, 'config'));
  await mkdir(path.join(root, '.annot'));
  fixture = await makeFixture();
  office = await import('@/lib/office-sources');
  research = await import('@/lib/research-db');
});

afterAll(async () => {
  research?.closeResearchDatabaseConnections();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

test('parses merged headers and preserves cell references, formula text and separate cached values', async () => {
  const [sheet] = await parseOfficeWorkbook(fixture);
  expect(sheet).toMatchObject({ id: '7', name: '시험 시트', headerRows: [1, 2] });
  expect(sheet.rows).toHaveLength(1);
  const [row] = sheet.rows;
  expect(row).toMatchObject({ row: 3, range: 'A3:C3' });
  expect(row.text).toContain('측정 / 소자: 계면센서');
  expect(row.text).toContain('측정 / 결과: 14 (수식 =7*2)');
  expect(row.cells[1]).toMatchObject({ reference: 'B3', value: null, formula: '7*2', cachedValue: '14' });
  expect(row.cells[2]).toMatchObject({ reference: 'C3', value: null, formula: 'B3+1', cachedValue: null });
});

test('rejects hostile XML, oversized declarations and requests beyond the actual byte limit', async () => {
  await expect(parseOfficeWorkbook(await makeFixture('<!DOCTYPE worksheet SYSTEM "https://example.invalid/external">')))
    .rejects.toMatchObject({ code: 'invalid' });
  const oversizedZip = Buffer.from(fixture);
  const end = oversizedZip.length - 22;
  const central = oversizedZip.readUInt32LE(end + 16);
  oversizedZip.writeUInt32LE(64 * 1024 * 1024, central + 24);
  await expect(parseOfficeWorkbook(oversizedZip)).rejects.toMatchObject({ code: 'too_large' });
  const { POST } = await import('@/app/api/office/route');
  const response = await POST(new NextRequest('http://127.0.0.1/api/office', { method: 'POST',
    headers: { 'Content-Type': XLSX_MIME, 'Content-Length': '1', 'X-PageDock-Workbook': 'large.xlsx' },
    body: new Uint8Array(MAX_OFFICE_WORKBOOK_BYTES + 1),
  }));
  expect(response.status).toBe(413);
  expect(await office.listOfficeDocuments()).toEqual([]);
});

test('registers an Excel file, revalidates the FTS row and previews its exact location', async () => {
  const { GET, POST } = await import('@/app/api/office/route');
  const registered = await POST(new NextRequest('http://127.0.0.1/api/office', { method: 'POST',
    headers: { 'Content-Type': XLSX_MIME, 'X-PageDock-Workbook': encodeURIComponent('측정 결과.xlsx') }, body: new Uint8Array(fixture),
  }));
  expect(registered.status).toBe(201);
  const { document } = await registered.json() as { document: import('@/lib/office-sources').OfficeDocument };
  expect(await office.registerOfficeWorkbook('duplicate.xlsx', fixture)).toEqual(document);
  const { searchLocalRecords, resolveLocalEvidence } = await import('@/lib/local-search');
  const [hit] = (await searchLocalRecords('측정 계면', 'excel')).hits;
  expect(hit).toMatchObject({ kind: 'excel', origin: 'primary_source', target: { documentId: document.documentId,
    spreadsheet: { sheetId: '7', sheetName: '시험 시트', row: 3, range: 'A3:C3' } } });
  const params = new URLSearchParams({ document: document.documentId, sheet: '7', row: '3' });
  expect(await resolveLocalEvidence(hit)).toMatchObject({ state: 'current', evidence: { href: `/office?${params}`, text: expect.stringContaining('14 (수식 =7*2)') } });
  const source = await GET(new NextRequest(`http://127.0.0.1/api/office?${params}`));
  expect(await source.json()).toMatchObject({ selectedRow: 3, rows: [{ range: 'A3:C3', cells: [
    { reference: 'A3' }, { formula: '7*2', cachedValue: '14' }, { formula: 'B3+1', cachedValue: null },
  ] }] });

  const { createPortableBackup } = await import('@/lib/library-backup');
  const portable = await JSZip.loadAsync(await createPortableBackup(false));
  const backupBase = `library/.annot/office/${document.documentId}`;
  expect(await portable.file(`${backupBase}/source.xlsx`)?.async('nodebuffer')).toEqual(fixture);
  expect(JSON.parse(await portable.file(`${backupBase}/source.json`)!.async('string'))).toMatchObject({ ...document, version: 1, kind: 'xlsx' });
  const workbookFile = path.join(root, '.annot', 'office', document.documentId, 'source.xlsx');
  expect(await readFile(workbookFile)).toEqual(fixture);
  const edited = Buffer.from(fixture);
  edited[10] ^= 1;
  await writeFile(workbookFile, edited);
  expect(await resolveLocalEvidence(hit)).toEqual({ state: 'changed' });
  await expect(office.resolveOfficeRowEvidence(JSON.stringify([document.documentId, '7', 999]))).rejects.toMatchObject({ code: 'stale' });
  expect(await office.resolveOfficeRowEvidence(JSON.stringify(['../../outside', '7', 3]))).toBeNull();
}, 30_000);
