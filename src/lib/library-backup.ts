import { createHash, randomUUID } from 'crypto';
import { createReadStream, createWriteStream, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { once } from 'node:events';
import { Transform } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'stream/promises';
import JSZip from 'jszip';
import { openPromise, type Entry } from 'yauzl';

import { getWorkspaceRoot } from '@/lib/annot-sessions';
import { restoreSessions } from '@/lib/annot-sessions';
import { replacePaperMetadata } from '@/lib/paper-metadata';
import { replaceSidecarHighlights } from '@/lib/highlight-sidecar';
import { Highlight, PaperMetadata, Session } from '@/types';
import { APP_VERSION } from '@/lib/app-info';
import { exportResearchData, importResearchData } from '@/lib/research-db';
import { AUTOMATIC_BACKUP_RETENTION } from '@/lib/automatic-backup';
import {
  copyPortableBackupToMobileBridge,
  pruneMobileBridgeAutomaticBackups,
  writeManualPortableBackupToMobileBridge,
} from '@/lib/mobile-bridge';
import {
  copyAutomaticBackupToReplica,
  pruneReplicaAutomaticBackups,
} from '@/lib/backup-replica';

const BACKUP_VERSION = 2;

interface BackupFileRecord {
  path: string;
  size: number;
  sha256: string;
}

interface BackupManifest {
  format: 'annot-portable-backup';
  version: number;
  createdAt: string;
  appVersion: string;
  includesPdfs: boolean;
  files: BackupFileRecord[];
}

function toZipPath(relativePath: string): string {
  return relativePath.split(path.sep).join('/');
}

function isExcluded(relativePath: string, includePdfs: boolean): boolean {
  const normalized = toZipPath(relativePath);
  if (/^\.annot\/pagedock\.sqlite(?:-wal|-shm)?$/i.test(normalized)) return true;
  if (normalized === '.annot/research-export.json') return true;
  if (normalized === '.annot/backups' || normalized.startsWith('.annot/backups/')) return true;
  if (normalized === '.annot/trash' || normalized.startsWith('.annot/trash/')) return true;
  if (normalized.toLowerCase().endsWith('.tmp')) return true;
  if (!includePdfs && normalized.toLowerCase().endsWith('.pdf')) return true;
  return false;
}

async function collectFiles(root: string, includePdfs: boolean): Promise<string[]> {
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(current, entry.name);
      const relativePath = path.relative(root, absolutePath);
      if (isExcluded(relativePath, includePdfs)) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(absolutePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  }
  await walk(root);
  return files.sort((a, b) => a.localeCompare(b));
}

export async function createPortableBackup(includePdfs = true): Promise<Buffer> {
  const root = getWorkspaceRoot();
  await fs.mkdir(root, { recursive: true });
  const zip = new JSZip();
  const files = await collectFiles(root, includePdfs);
  const records: BackupFileRecord[] = [];

  for (const relativePath of files) {
    const data = await fs.readFile(path.join(root, relativePath));
    const zipPath = toZipPath(relativePath);
    zip.file(`library/${zipPath}`, data);
    records.push({
      path: zipPath,
      size: data.byteLength,
      sha256: createHash('sha256').update(data).digest('hex'),
    });
  }

  const researchData = Buffer.from(JSON.stringify(await exportResearchData(), null, 2), 'utf8');
  zip.file('library/.annot/research-export.json', researchData);
  records.push({
    path: '.annot/research-export.json',
    size: researchData.byteLength,
    sha256: createHash('sha256').update(researchData).digest('hex'),
  });

  const manifest: BackupManifest = {
    format: 'annot-portable-backup',
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    includesPdfs: includePdfs,
    files: records,
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

async function hashFile(filePath: string): Promise<{ size: number; sha256: string }> {
  const digest = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    digest.update(chunk as Buffer);
  }
  const stats = await fs.stat(filePath);
  return { size: stats.size, sha256: digest.digest('hex') };
}

/**
 * Creates a ZIP stream without holding the PDFs or the final archive in RAM.
 * JSZip reads each file stream while generating the archive and emits the
 * result progressively when streamFiles is enabled.
 */
export async function createPortableBackupStream(includePdfs = true): Promise<NodeJS.ReadableStream> {
  const root = getWorkspaceRoot();
  await fs.mkdir(root, { recursive: true });
  const zip = new JSZip();
  const files = await collectFiles(root, includePdfs);
  const records: BackupFileRecord[] = [];

  for (const relativePath of files) {
    const absolutePath = path.join(root, relativePath);
    const record = await hashFile(absolutePath);
    const zipPath = toZipPath(relativePath);
    zip.file(`library/${zipPath}`, createReadStream(absolutePath), {
      binary: true,
      createFolders: false,
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    records.push({ path: zipPath, ...record });
  }

  const researchData = Buffer.from(JSON.stringify(await exportResearchData(), null, 2), 'utf8');
  zip.file('library/.annot/research-export.json', researchData);
  records.push({
    path: '.annot/research-export.json',
    size: researchData.byteLength,
    sha256: createHash('sha256').update(researchData).digest('hex'),
  });

  const manifest: BackupManifest = {
    format: 'annot-portable-backup',
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    includesPdfs: includePdfs,
    files: records,
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  return zip.generateNodeStream({
    type: 'nodebuffer',
    streamFiles: true,
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export async function verifyPortableBackupFile(filePath: string): Promise<void> {
  const data = await fs.readFile(filePath);
  const zip = await JSZip.loadAsync(data, { checkCRC32: true });
  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) throw new Error('백업 설명 파일을 찾지 못했습니다.');
  const manifest = JSON.parse(await manifestFile.async('string')) as BackupManifest;
  if (manifest.format !== 'annot-portable-backup' || manifest.version > BACKUP_VERSION || !Array.isArray(manifest.files)) {
    throw new Error('백업 형식을 검증하지 못했습니다.');
  }
  for (const record of manifest.files) {
    const entry = zip.file(`library/${safeArchivePath(record.path)}`);
    if (!entry) throw new Error(`백업 파일이 없습니다: ${record.path}`);
    const payload = Buffer.from(await entry.async('uint8array'));
    if (payload.byteLength !== record.size || createHash('sha256').update(payload).digest('hex') !== record.sha256) {
      throw new Error(`백업 파일 검증에 실패했습니다: ${record.path}`);
    }
  }
}

export async function writePortableBackupArchive(filePath: string, includePdfs: boolean): Promise<number> {
  const stream = await createPortableBackupStream(includePdfs);
  await pipeline(stream as Parameters<typeof pipeline>[0], createWriteStream(filePath, { flags: 'wx' }));
  await verifyPortableBackupFile(filePath);
  return (await fs.stat(filePath)).size;
}

function timestampForName(date = new Date()): string {
  return date.toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.(\d{3})Z$/, '-$1')
    .replace('T', '-');
}

export async function createAutomaticBackup(options: { forceBackupReplica?: boolean } = {}): Promise<{
  fileName: string;
  size: number;
  bridgeCopied: boolean;
  bridgeError?: string;
  replicaCopied: boolean;
  replicaError?: string;
}> {
  // Daily snapshots intentionally omit PDFs. Originals may already be protected by
  // the user's file-sync provider, and repeated full PDF copies grow very quickly.
  const backupDirectory = path.join(getWorkspaceRoot(), '.annot', 'backups');
  await fs.mkdir(backupDirectory, { recursive: true });
  const fileName = `pagedock-auto-${timestampForName()}.zip`;
  const destination = path.join(backupDirectory, fileName);
  const partial = `${destination}.${randomUUID()}.partial`;
  let size = 0;
  try {
    size = await writePortableBackupArchive(partial, false);
    try {
      await fs.rename(partial, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw error;
      await fs.rm(destination, { force: true });
      await fs.rename(partial, destination);
    }
  } finally {
    await fs.rm(partial, { force: true });
  }

  let bridgeCopied = false;
  let bridgeError: string | undefined;
  try {
    const bridge = await copyPortableBackupToMobileBridge(destination, fileName, 'auto');
    bridgeCopied = bridge.copied;
    if (bridgeCopied) await pruneMobileBridgeAutomaticBackups(AUTOMATIC_BACKUP_RETENTION);
  } catch (error) {
    bridgeError = error instanceof Error ? error.message : '연결 폴더에 자동 백업을 복사하지 못했습니다.';
  }

  let replicaCopied = false;
  let replicaError: string | undefined;
  try {
    const replica = await copyAutomaticBackupToReplica(destination, fileName, { force: options.forceBackupReplica });
    replicaCopied = replica.copied;
    if (replicaCopied) await pruneReplicaAutomaticBackups();
  } catch (error) {
    replicaError = error instanceof Error ? error.message : '보호 사본 위치에 자동 백업을 복사하지 못했습니다.';
  }

  const entries = (await fs.readdir(backupDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^(?:pagedock|annot)-auto-.*\.zip$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
  await Promise.all(entries.slice(AUTOMATIC_BACKUP_RETENTION).map((name) => (
    fs.rm(path.join(backupDirectory, name), { force: true })
  )));
  return { fileName, size, bridgeCopied, bridgeError, replicaCopied, replicaError };
}

export async function createManualBackupInMobileBridge(): Promise<{
  fileName: string;
  size: number;
  destination: string;
}> {
  return writeManualPortableBackupToMobileBridge(async (temporaryPath) => {
    await writePortableBackupArchive(temporaryPath, true);
  });
}

function safeArchivePath(value: string): string {
  const normalized = path.posix.normalize(value.replace(/\\/g, '/')).replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error(`안전하지 않은 백업 경로입니다: ${value}`);
  }
  return normalized;
}

const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

async function extractBackupArchive(archivePath: string, destination: string): Promise<BackupManifest> {
  const zip = await openPromise(archivePath, { autoClose: false, lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  try {
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith('/')) continue;
      if (entries.has(entry.fileName)) throw new Error('백업에 중복 항목이 포함되어 있습니다.');
      entries.set(entry.fileName, entry);
    }
    const manifestEntry = entries.get('manifest.json');
    if (!manifestEntry || manifestEntry.uncompressedSize > MAX_MANIFEST_BYTES) {
      throw new Error('PageDock 백업 설명 파일을 확인할 수 없습니다.');
    }
    const manifest = JSON.parse(await text(await zip.openReadStreamPromise(manifestEntry))) as BackupManifest;
    if (!manifest || manifest.format !== 'annot-portable-backup' || ![1, BACKUP_VERSION].includes(manifest.version)
      || !Array.isArray(manifest.files)) throw new Error('지원하지 않는 PageDock 백업 형식입니다.');

    for (const record of manifest.files) {
      if (!record || typeof record.path !== 'string' || !Number.isSafeInteger(record.size) || record.size < 0
        || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(record.sha256)) {
        throw new Error('백업 파일 목록에 올바르지 않은 항목이 있습니다.');
      }
      const relative = safeArchivePath(record.path);
      if (relative !== record.path || relative.split('/').some((part) =>
        !part || part === '.' || part === '..' || /[:<>"|?*\u0000-\u001f]|[. ]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))) {
        throw new Error('안전하지 않은 백업 경로입니다.');
      }
      const entry = entries.get(`library/${relative}`);
      if (!entry || entry.uncompressedSize !== record.size) throw new Error(`백업 파일 크기 검증에 실패했습니다: ${relative}`);
      const target = path.join(destination, 'library', ...relative.split('/'));
      const digest = createHash('sha256');
      await fs.mkdir(path.dirname(target), { recursive: true });
      await pipeline(await zip.openReadStreamPromise(entry), new Transform({
        transform(chunk, _encoding, callback) {
          digest.update(chunk);
          callback(null, chunk);
        },
      }), createWriteStream(target, { flags: 'wx' }));
      if (digest.digest('hex') !== record.sha256.toLowerCase()) throw new Error(`백업 파일 검증에 실패했습니다: ${relative}`);
    }
    return manifest;
  } finally {
    const closed = once(zip, 'close');
    zip.close();
    await closed;
  }
}

interface DeferredSidecar {
  pdfPath?: string;
  highlights?: Highlight[];
}

async function importExtractedBackup(extractionRoot: string, manifest: BackupManifest): Promise<{
  imported: number;
  renamed: number;
  skipped: number;
  skippedPaths: string[];
}> {
  if (manifest.format !== 'annot-portable-backup' || manifest.version > BACKUP_VERSION || !Array.isArray(manifest.files)) {
    throw new Error('지원하지 않는 PageDock 백업 형식입니다.');
  }

  const root = getWorkspaceRoot();
  await fs.mkdir(root, { recursive: true });
  const suffix = timestampForName();
  let imported = 0;
  let renamed = 0;
  let skipped = 0;
  const skippedPaths: string[] = [];
  const pdfPathMap = new Map<string, string>();
  const deferredMetadata: PaperMetadata[] = [];
  const deferredSidecars: DeferredSidecar[] = [];
  const deferredSessions: Array<{ folderPath: string; sessions: Session[] }> = [];
  let deferredResearchData: unknown;

  for (const record of manifest.files) {
    const relativePath = safeArchivePath(record.path);
    const sourcePath = path.join(extractionRoot, ...relativePath.split('/'));
    try {
      await fs.access(sourcePath);
    } catch {
      skipped += 1;
      skippedPaths.push(`${relativePath} (파일 없음)`);
      continue;
    }

    if (/^\.annot\/papers\/[^/]+\.json$/i.test(relativePath)) {
      try {
        deferredMetadata.push(JSON.parse(await fs.readFile(sourcePath, 'utf8')) as PaperMetadata);
        imported += 1;
      } catch {
        skipped += 1;
        skippedPaths.push(`${relativePath} (메타데이터 해석 실패)`);
      }
      continue;
    }

    if (relativePath === '.annot/research-export.json') {
      try {
        deferredResearchData = JSON.parse(await fs.readFile(sourcePath, 'utf8')) as unknown;
        imported += 1;
      } catch {
        skipped += 1;
        skippedPaths.push(`${relativePath} (리서치 데이터 해석 실패)`);
      }
      continue;
    }

    if (/^\.annot\/annotations\/[^/]+\.json$/i.test(relativePath)) {
      try {
        deferredSidecars.push(JSON.parse(await fs.readFile(sourcePath, 'utf8')) as DeferredSidecar);
        imported += 1;
      } catch {
        skipped += 1;
        skippedPaths.push(`${relativePath} (주석 데이터 해석 실패)`);
      }
      continue;
    }

    if (/(^|\/)\.annot\/sessions\.json$/i.test(relativePath)) {
      try {
        const marker = '/.annot/sessions.json';
        const normalized = `/${relativePath}`;
        const folderPath = normalized.slice(1, normalized.lastIndexOf(marker));
        deferredSessions.push({
          folderPath,
          sessions: JSON.parse(await fs.readFile(sourcePath, 'utf8')) as Session[],
        });
        imported += 1;
      } catch {
        skipped += 1;
        skippedPaths.push(`${relativePath} (대화 데이터 해석 실패)`);
      }
      continue;
    }

    const directPath = path.join(root, ...relativePath.split('/'));
    const destination = await uniqueDestination(root, relativePath, suffix);
    if (destination !== directPath) renamed += 1;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await pipeline(createReadStream(sourcePath), createWriteStream(destination, { flags: 'wx' }));
    if (relativePath.toLowerCase().endsWith('.pdf')) {
      pdfPathMap.set(relativePath, toZipPath(path.relative(root, destination)));
    }
    imported += 1;
  }

  for (const metadata of deferredMetadata) {
    if (!metadata?.pdfPath) {
      skipped += 1;
      skippedPaths.push('메타데이터: PDF 경로 없음');
      continue;
    }
    const targetPath = pdfPathMap.get(metadata.pdfPath) || metadata.pdfPath;
    await replacePaperMetadata(targetPath, metadata);
  }

  for (const sidecar of deferredSidecars) {
    if (!sidecar.pdfPath || !Array.isArray(sidecar.highlights)) continue;
    const targetPath = pdfPathMap.get(sidecar.pdfPath) || sidecar.pdfPath;
    await replaceSidecarHighlights(targetPath, sidecar.highlights.map((highlight) => ({
      ...highlight,
      pdfPath: targetPath,
    })));
  }

  for (const deferred of deferredSessions) {
    const sessions = deferred.sessions.map((session) => {
      const mappedPdfPath = session.pdfPath ? pdfPathMap.get(session.pdfPath) : undefined;
      const nextPdfPath = mappedPdfPath || session.pdfPath;
      const nextFolderPath = nextPdfPath
        ? (path.posix.dirname(nextPdfPath) === '.' ? '' : path.posix.dirname(nextPdfPath))
        : deferred.folderPath;
      return {
        ...session,
        folderPath: nextFolderPath,
        pdfPath: nextPdfPath,
        providerSessionId: undefined,
      };
    });
    const groups = sessions.reduce<Map<string, Session[]>>((accumulator, session) => {
      const group = accumulator.get(session.folderPath) || [];
      group.push(session);
      accumulator.set(session.folderPath, group);
      return accumulator;
    }, new Map());
    for (const [folderPath, groupedSessions] of groups) {
      await restoreSessions(folderPath, groupedSessions);
    }
  }


  if (deferredResearchData) {
    await importResearchData(deferredResearchData, pdfPathMap);
  }

  return { imported, renamed, skipped, skippedPaths };
}

export async function importPortableBackupFile(
  archivePath: string,
): Promise<{
  imported: number;
  renamed: number;
  skipped: number;
  skippedPaths: string[];
}> {
  await createAutomaticBackup();
  const extractionRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pagedock-backup-'));
  try {
    const manifest = await extractBackupArchive(archivePath, extractionRoot);
    return await importExtractedBackup(path.join(extractionRoot, 'library'), manifest);
  } finally {
    await fs.rm(extractionRoot, { recursive: true, force: true });
  }
}

async function uniqueDestination(root: string, relativePath: string, suffix: string): Promise<string> {
  const absolutePath = path.join(root, ...relativePath.split('/'));
  try {
    await fs.access(absolutePath);
  } catch {
    return absolutePath;
  }
  const parsed = path.parse(absolutePath);
  let index = 0;
  while (true) {
    const number = index === 0 ? '' : `-${index}`;
    const candidate = path.join(parsed.dir, `${parsed.name}-가져옴-${suffix}${number}${parsed.ext}`);
    try {
      await fs.access(candidate);
      index += 1;
    } catch {
      return candidate;
    }
  }
}

export async function importPortableBackup(data: Buffer): Promise<{
  imported: number;
  renamed: number;
  skipped: number;
}> {
  const zip = await JSZip.loadAsync(data, { checkCRC32: true });
  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) throw new Error('PageDock 백업 설명 파일이 없습니다.');
  const manifest = JSON.parse(await manifestFile.async('string')) as BackupManifest;
  if (manifest.format !== 'annot-portable-backup' || manifest.version > BACKUP_VERSION) {
    throw new Error('지원하지 않는 PageDock 백업 형식입니다.');
  }

  const root = getWorkspaceRoot();
  await fs.mkdir(root, { recursive: true });
  const suffix = timestampForName();
  let imported = 0;
  let renamed = 0;
  let skipped = 0;
  const pdfPathMap = new Map<string, string>();
  const deferredMetadata: PaperMetadata[] = [];
  const deferredSessions: Array<{ folderPath: string; sessions: Session[] }> = [];
  const deferredSidecars: DeferredSidecar[] = [];
  let deferredResearchData: unknown;

  for (const record of manifest.files) {
    const relativePath = safeArchivePath(record.path);
    const entry = zip.file(`library/${relativePath}`);
    if (!entry) {
      skipped += 1;
      continue;
    }
    const fileData = Buffer.from(await entry.async('uint8array'));
    const digest = createHash('sha256').update(fileData).digest('hex');
    if (digest !== record.sha256) {
      throw new Error(`백업 파일 검증에 실패했습니다: ${relativePath}`);
    }

    if (/^\.annot\/papers\/[^/]+\.json$/i.test(relativePath)) {
      try {
        deferredMetadata.push(JSON.parse(fileData.toString('utf8')) as PaperMetadata);
        imported += 1;
      } catch {
        skipped += 1;
      }
      continue;
    }

    if (relativePath === '.annot/research-export.json') {
      try {
        deferredResearchData = JSON.parse(fileData.toString('utf8')) as unknown;
        imported += 1;
      } catch {
        skipped += 1;
      }
      continue;
    }

    if (/^\.annot\/annotations\/[^/]+\.json$/i.test(relativePath)) {
      try {
        deferredSidecars.push(JSON.parse(fileData.toString('utf8')) as DeferredSidecar);
        imported += 1;
      } catch {
        skipped += 1;
      }
      continue;
    }

    if (/(^|\/)\.annot\/sessions\.json$/i.test(relativePath)) {
      try {
        const marker = '/.annot/sessions.json';
        const normalized = `/${relativePath}`;
        const folderPath = normalized.slice(1, normalized.lastIndexOf(marker));
        deferredSessions.push({
          folderPath,
          sessions: JSON.parse(fileData.toString('utf8')) as Session[],
        });
        imported += 1;
      } catch {
        skipped += 1;
      }
      continue;
    }

    const directPath = path.join(root, ...relativePath.split('/'));
    const destination = await uniqueDestination(root, relativePath, suffix);
    if (destination !== directPath) renamed += 1;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, fileData, { flag: 'wx' });
    if (relativePath.toLowerCase().endsWith('.pdf')) {
      pdfPathMap.set(relativePath, toZipPath(path.relative(root, destination)));
    }
    imported += 1;
  }

  for (const metadata of deferredMetadata) {
    if (!metadata?.pdfPath) {
      skipped += 1;
      continue;
    }
    const targetPath = pdfPathMap.get(metadata.pdfPath) || metadata.pdfPath;
    await replacePaperMetadata(targetPath, metadata);
  }

  for (const deferred of deferredSessions) {
    const sessions = deferred.sessions.map((session) => {
      const mappedPdfPath = session.pdfPath ? pdfPathMap.get(session.pdfPath) : undefined;
      const nextPdfPath = mappedPdfPath || session.pdfPath;
      const nextFolderPath = nextPdfPath
        ? (path.posix.dirname(nextPdfPath) === '.' ? '' : path.posix.dirname(nextPdfPath))
        : deferred.folderPath;
      return {
        ...session,
        folderPath: nextFolderPath,
        pdfPath: nextPdfPath,
        // Runtime session identifiers are machine-local. The visible chat
        // history remains portable and a fresh runtime session starts on send.
        providerSessionId: undefined,
      };
    });
    const groups = sessions.reduce<Map<string, Session[]>>((accumulator, session) => {
      const group = accumulator.get(session.folderPath) || [];
      group.push(session);
      accumulator.set(session.folderPath, group);
      return accumulator;
    }, new Map());
    for (const [folderPath, groupedSessions] of groups) {
      await restoreSessions(folderPath, groupedSessions);
    }
  }
  for (const sidecar of deferredSidecars) {
    if (!sidecar.pdfPath || !Array.isArray(sidecar.highlights)) continue;
    const targetPath = pdfPathMap.get(sidecar.pdfPath) || sidecar.pdfPath;
    await replaceSidecarHighlights(targetPath, sidecar.highlights.map((highlight) => ({
      ...highlight,
      pdfPath: targetPath,
    })));
  }
  if (deferredResearchData) await importResearchData(deferredResearchData, pdfPathMap);
  return { imported, renamed, skipped };
}

export async function getLibraryInfo() {
  const root = getWorkspaceRoot();
  const backupDirectory = path.join(root, '.annot', 'backups');
  let latestBackup: { fileName: string; size: number; modifiedAt: string } | null = null;
  try {
    const entries = await fs.readdir(backupDirectory, { withFileTypes: true });
    const files = await Promise.all(entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.zip'))
      .map(async (entry) => {
        const filePath = path.join(backupDirectory, entry.name);
        const stats = await fs.stat(filePath);
        return { fileName: entry.name, size: stats.size, modifiedAt: stats.mtime.toISOString() };
      }));
    latestBackup = files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))[0] || null;
  } catch {
    latestBackup = null;
  }
  return {
    root,
    oneDriveLikely: /(^|[\\/])OneDrive([\\/]|$)/i.test(root),
    backupRetention: AUTOMATIC_BACKUP_RETENTION,
    libraryExists: true,
    latestBackup,
  };
}
