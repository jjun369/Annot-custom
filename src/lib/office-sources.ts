import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getWorkspaceRoot } from '@/lib/annot-sessions';
import { MAX_OFFICE_WORKBOOK_BYTES, OfficeSourceError, parseOfficeWorkbook, type OfficeSheet } from '@/lib/office-xlsx';

export { OfficeSourceError };

export interface OfficeDocument {
  documentId: string;
  title: string;
  name: string;
  sha256: string;
  sheetCount: number;
  byteLength: number;
}

export interface OfficeRowLocator {
  documentId: string;
  sha256: string;
  sheetId: string;
  sheetName: string;
  row: number;
  range: string;
}

export interface OfficeRowEvidence {
  id: string;
  title: string;
  text: string;
  documentId: string;
  sha256: string;
  locator: OfficeRowLocator;
}

const DOCUMENT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const MAX_REGISTERED_DOCUMENTS = 512;
let pendingImport: Promise<unknown> = Promise.resolve();
let parsedWorkbook: { sha256: string; sheets: OfficeSheet[] } | undefined;

function isMissing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === 'ENOENT'; }

async function officeRoot(): Promise<string> {
  return path.join(await fs.realpath(getWorkspaceRoot()), '.annot', 'office');
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function requireLocalPath(target: string): Promise<string> {
  const actual = await fs.realpath(target);
  if (!samePath(target, actual)) throw new OfficeSourceError('invalid', '외부로 연결된 Office 파일 경로는 사용할 수 없습니다.');
  return actual;
}

function sourcePaths(root: string, documentId: string) {
  const folder = path.join(root, documentId);
  return { folder, source: path.join(folder, 'source.xlsx'), manifest: path.join(folder, 'source.json') };
}

function hash(bytes: Buffer) { return createHash('sha256').update(bytes).digest('hex'); }

async function readBoundedFile(file: string, maxBytes: number): Promise<Buffer> {
  const handle = await fs.open(await requireLocalPath(file));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new OfficeSourceError('invalid', 'Office 자료 파일을 열 수 없습니다.');
    if (info.size > maxBytes) throw new OfficeSourceError('too_large', 'Office 자료 파일이 허용 크기를 넘습니다.');
    const bytes = Buffer.allocUnsafe(info.size);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read);
      if (!bytesRead) throw new OfficeSourceError('stale', 'Office 자료가 읽는 동안 바뀌었습니다.');
      read += bytesRead;
    }
    const tail = await handle.stat();
    if (tail.size !== info.size || tail.mtimeMs !== info.mtimeMs) throw new OfficeSourceError('stale', 'Office 자료가 읽는 동안 바뀌었습니다.');
    return bytes;
  } finally {
    await handle.close();
  }
}

function readMetadata(value: unknown, documentId: string): OfficeDocument {
  if (!value || typeof value !== 'object') throw new OfficeSourceError('invalid', 'Office 등록 정보를 읽을 수 없습니다.');
  const item = value as OfficeDocument & { version?: number; kind?: string };
  if (item.version !== 1 || item.kind !== 'xlsx' || item.documentId !== documentId || !/^[a-f0-9]{64}$/u.test(item.sha256 ?? '')
    || typeof item.name !== 'string' || item.name.length > 200 || path.win32.basename(item.name) !== item.name || !/\.xlsx$/iu.test(item.name)
    || typeof item.title !== 'string' || !item.title || item.title.length > 200 || !Number.isInteger(item.sheetCount) || item.sheetCount < 1 || item.sheetCount > 24
    || !Number.isInteger(item.byteLength) || item.byteLength <= 0 || item.byteLength > MAX_OFFICE_WORKBOOK_BYTES) {
    throw new OfficeSourceError('invalid', 'Office 등록 정보가 올바르지 않습니다.');
  }
  const { name, title, sha256, sheetCount, byteLength } = item;
  return { name, title, sha256, sheetCount, byteLength, documentId };
}

async function readRegisteredDocument(root: string, documentId: string): Promise<OfficeDocument | null> {
  if (!DOCUMENT_ID.test(documentId)) return null;
  try {
    const metadata: unknown = JSON.parse((await readBoundedFile(sourcePaths(root, documentId).manifest, 16 * 1024)).toString('utf8'));
    return readMetadata(metadata, documentId);
  } catch (error) {
    if (isMissing(error)) return null;
    if (error instanceof OfficeSourceError) throw error;
    throw new OfficeSourceError('invalid', 'Office 등록 정보를 읽을 수 없습니다.');
  }
}

async function registeredIds(root: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(await requireLocalPath(root), { withFileTypes: true });
    return entries.filter((item) => item.isDirectory() && DOCUMENT_ID.test(item.name)).map((item) => item.name).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function documentsAt(root: string): Promise<OfficeDocument[]> {
  const documents: OfficeDocument[] = [];
  for (const id of await registeredIds(root)) {
    const document = await readRegisteredDocument(root, id).catch(() => null);
    if (document) documents.push(document);
  }
  return documents.sort((left, right) => left.title.localeCompare(right.title, 'ko') || left.documentId.localeCompare(right.documentId));
}

export async function listOfficeDocuments(): Promise<OfficeDocument[]> {
  try { return await documentsAt(await officeRoot()); } catch (error) { if (isMissing(error)) return []; throw error; }
}

export function registerOfficeWorkbook(rawName: string, bytes: Buffer): Promise<OfficeDocument> {
  const job = pendingImport.then(async () => {
    const name = path.win32.basename(rawName).replace(/[\u0000-\u001f\u007f]/gu, '').trim().toWellFormed();
    if (!/\.xlsx$/iu.test(name) || name.length > 200) throw new OfficeSourceError('invalid', 'xlsx 파일을 직접 선택해 주세요.');
    const sheets = await parseOfficeWorkbook(bytes);
    const sha256 = hash(bytes);
    await fs.mkdir(getWorkspaceRoot(), { recursive: true });
    const root = await officeRoot();
    await fs.mkdir(root, { recursive: true });
    await requireLocalPath(root);
    const registered = await documentsAt(root);
    for (const current of registered) {
      if (current.sha256 === sha256 && await readVerifiedWorkbook(root, current).catch(() => null)) return current;
    }
    if ((await registeredIds(root)).length >= MAX_REGISTERED_DOCUMENTS) throw new OfficeSourceError('too_large', '등록 가능한 Excel 자료 수를 넘었습니다.');
    const document: OfficeDocument = { documentId: randomUUID(), name, title: name.slice(0, -5) || name, sha256,
      byteLength: bytes.length, sheetCount: sheets.length };
    const staging = sourcePaths(root, `${randomUUID()}.tmp`);
    const destination = sourcePaths(root, document.documentId);
    await fs.mkdir(staging.folder);
    try {
      await fs.writeFile(staging.source, bytes, { flag: 'wx' });
      await fs.writeFile(staging.manifest, JSON.stringify({ version: 1, kind: 'xlsx', ...document }, null, 2), { flag: 'wx' });
      await fs.rename(staging.folder, destination.folder);
    } finally {
      await Promise.all([staging.source, staging.manifest].map((file) => fs.unlink(file).catch(() => undefined)));
      await fs.rmdir(staging.folder).catch(() => undefined);
    }
    parsedWorkbook = { sha256, sheets };
    return document;
  });
  pendingImport = job.catch(() => undefined);
  return job;
}

async function readVerifiedWorkbook(root: string, document: OfficeDocument): Promise<{ file: string; bytes: Buffer }> {
  const source = sourcePaths(root, document.documentId).source;
  try {
    const bytes = await readBoundedFile(source, MAX_OFFICE_WORKBOOK_BYTES);
    if (bytes.length !== document.byteLength || hash(bytes) !== document.sha256) {
      throw new OfficeSourceError('stale', '등록된 Excel 원본이 변경되었습니다. 현재 파일을 다시 등록해 주세요.');
    }
    return { file: source, bytes };
  } catch (error) {
    if (isMissing(error)) throw new OfficeSourceError('not_found', '등록된 Excel 원본 파일을 찾을 수 없습니다.');
    if (error instanceof OfficeSourceError && error.code === 'too_large') throw new OfficeSourceError('stale', '등록된 Excel 원본이 변경되었습니다.');
    throw error;
  }
}

export async function getOfficeOriginal(documentId: string) {
  const root = await officeRoot().catch((error) => { if (isMissing(error)) return null; throw error; });
  const document = root ? await readRegisteredDocument(root, documentId) : null;
  if (!document || !root) throw new OfficeSourceError('not_found', '등록된 Excel 자료를 찾을 수 없습니다.');
  return { document, ...await readVerifiedWorkbook(root, document) };
}

export async function readOfficeWorkbook(documentId: string): Promise<{ document: OfficeDocument; sheets: OfficeSheet[] }> {
  const { document, bytes } = await getOfficeOriginal(documentId);
  const sheets = parsedWorkbook?.sha256 === document.sha256 ? parsedWorkbook.sheets : await parseOfficeWorkbook(bytes);
  parsedWorkbook = { sha256: document.sha256, sheets };
  return { document, sheets };
}

function evidence(document: OfficeDocument, sheet: OfficeSheet, row: OfficeSheet['rows'][number]): OfficeRowEvidence {
  return { id: JSON.stringify([document.documentId, sheet.id, row.row]), title: `${document.title} · ${sheet.name}`, text: row.text,
    documentId: document.documentId, sha256: document.sha256,
    locator: { documentId: document.documentId, sha256: document.sha256, sheetId: sheet.id, sheetName: sheet.name, row: row.row, range: row.range } };
}

export async function listOfficeIndexOwners() {
  const root = await officeRoot().catch((error) => { if (isMissing(error)) return null; throw error; });
  if (!root) return [];
  return (await registeredIds(root)).map((id) => {
    const paths = sourcePaths(root, id);
    return { key: `office:${id}`, files: [paths.manifest, paths.source], version: 'xlsx-rows-1', load: async (): Promise<OfficeRowEvidence[]> => {
      const { document, sheets } = await readOfficeWorkbook(id);
      return sheets.flatMap((sheet) => sheet.rows.map((row) => evidence(document, sheet, row)));
    } };
  });
}

export async function resolveOfficeRowEvidence(id: string): Promise<OfficeRowEvidence | null> {
  let key: unknown;
  try { key = JSON.parse(id); } catch { return null; }
  if (!Array.isArray(key) || key.length !== 3) return null;
  const [documentId, sheetId, row]: unknown[] = key;
  if (typeof documentId !== 'string' || !DOCUMENT_ID.test(documentId) || typeof sheetId !== 'string' || !/^[1-9]\d{0,9}$/u.test(sheetId)
    || typeof row !== 'number' || !Number.isInteger(row) || row < 1 || row > 1_048_576) return null;
  try {
    const { document, sheets } = await readOfficeWorkbook(documentId);
    const sheet = sheets.find((item) => item.id === sheetId);
    const sourceRow = sheet?.rows.find((item) => item.row === row);
    return sheet && sourceRow ? evidence(document, sheet, sourceRow) : null;
  } catch (error) {
    if (error instanceof OfficeSourceError && error.code === 'not_found') return null;
    throw error;
  }
}
