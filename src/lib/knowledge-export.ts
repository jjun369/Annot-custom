import { promises as fs } from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';

import { getWorkspaceRoot } from '@/lib/annot-sessions';
import { getKnowledgeSnapshot } from '@/lib/knowledge-store';
import { KNOWLEDGE_EXPORT_MARKER } from '@/lib/knowledge-folder';
import { readKnowledgeImportSettings } from '@/lib/knowledge-import-settings';

export interface KnowledgeExportResult {
  directory: string;
  topicCount: number;
  files: string[];
}

export interface KnowledgeMirrorResult extends KnowledgeExportResult {
  manifest: string;
  conflictCount: number;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function exportFolderName(date = new Date()): string {
  return `PageDock-Knowledge-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function safeFileName(value: string, fallback: string): string {
  let result = value.normalize('NFKC').replace(/[<>:"/\\|?*\x00-\x1F]/g, '-').replace(/[ .]+$/g, '').trim();
  if (!result) result = fallback;
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(result)) result = `_${result}`;
  return result.slice(0, 120) || fallback;
}

function uniqueFileName(base: string, used: Set<string>): string {
  let candidate = `${base}.md`;
  let suffix = 2;
  while (used.has(candidate.toLocaleLowerCase('ko-KR'))) {
    candidate = `${base} (${suffix}).md`;
    suffix += 1;
  }
  used.add(candidate.toLocaleLowerCase('ko-KR'));
  return candidate;
}

function markdownLinkTitle(value: string): string {
  return value.replace(/[\\[\]]/g, '\\$&').replace(/\r?\n/g, ' ');
}

function topicMarkdown(topic: {
  id: string;
  revision: number;
  updatedAt: string;
  title: string;
  summary: string;
  bodyMarkdown: string;
}): string {
  return [
    '---',
    `topic_id: ${JSON.stringify(topic.id)}`,
    `revision: ${topic.revision}`,
    `updated_at: ${JSON.stringify(topic.updatedAt)}`,
    '---',
    '',
    `# ${topic.title.trim() || '제목 없는 지식'}`,
    '',
    topic.summary.trim() ? `> ${topic.summary.trim().replace(/\r?\n/g, '\n> ')}` : '',
    '',
    topic.bodyMarkdown,
    '',
  ].join('\n');
}

function isSameOrInside(root: string, candidate: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`);
}

async function chooseOutputDirectory(destination: string): Promise<string> {
  const base = path.normalize(path.resolve(destination.trim()));
  const stat = await fs.stat(base);
  if (!stat.isDirectory()) throw new Error('Markdown 내보내기 목적지는 폴더여야 합니다.');
  const settings = await readKnowledgeImportSettings();
  if (settings.directory && isSameOrInside(settings.directory, base)) {
    throw new Error('연결된 메모 폴더 안으로는 내보낼 수 없습니다. 다른 폴더를 선택하세요.');
  }
  const baseName = exportFolderName();
  let folder = path.join(base, baseName);
  let suffix = 2;
  while (true) {
    try {
      await fs.access(folder);
      folder = path.join(base, `${baseName}-${suffix}`);
      suffix += 1;
    } catch {
      return folder;
    }
  }
}

export async function exportKnowledgeMarkdown(destination: string): Promise<KnowledgeExportResult> {
  const outputDirectory = await chooseOutputDirectory(destination);
  const temporaryDirectory = path.join(path.dirname(outputDirectory), `.pagedock-knowledge-export-${randomUUID()}.tmp`);
  const snapshot = await getKnowledgeSnapshot();
  const topics = [...snapshot.topics].sort((a, b) => a.title.localeCompare(b.title, 'ko'));
  const usedNames = new Set<string>();
  const entries: Array<{ title: string; fileName: string; summary: string }> = [];
  try {
    await fs.mkdir(temporaryDirectory, { recursive: true });
    await fs.writeFile(path.join(temporaryDirectory, KNOWLEDGE_EXPORT_MARKER), 'PageDock knowledge export. Do not auto-import this folder.\n', 'utf8');
    for (const topic of topics) {
      const baseName = safeFileName(topic.slug || topic.title, 'topic');
      const fileName = uniqueFileName(baseName, usedNames);
      await fs.writeFile(path.join(temporaryDirectory, fileName), topicMarkdown(topic), 'utf8');
      entries.push({ title: topic.title, fileName, summary: topic.summary });
    }
    const indexLines = [
      '# PageDock 지식 내보내기',
      '',
      `- 내보낸 시각: ${new Date().toLocaleString('ko-KR')}`,
      `- 문서 수: ${topics.length}`,
      '',
      '## 문서 목록',
      '',
      ...(entries.length ? entries.map((entry) => `- [${markdownLinkTitle(entry.title)}](${encodeURI(entry.fileName)})${entry.summary.trim() ? ` — ${markdownLinkTitle(entry.summary.split(/\r?\n/, 1)[0])}` : ''}`) : ['내보낼 위키 문서가 없습니다.']),
      '',
    ];
    await fs.writeFile(path.join(temporaryDirectory, 'INDEX.md'), indexLines.join('\n'), 'utf8');
    await fs.rename(temporaryDirectory, outputDirectory);
  } catch (error) {
    await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return { directory: outputDirectory, topicCount: topics.length, files: ['INDEX.md', ...entries.map((entry) => entry.fileName)] };
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function isInside(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function hasSameBytes(filePath: string, content: string): Promise<boolean> {
  const entry = await fs.lstat(filePath);
  if (!entry.isFile() || entry.size !== Buffer.byteLength(content)) return false;
  const file = await fs.open(filePath, 'r');
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.ino !== entry.ino || opened.dev !== entry.dev || opened.size !== entry.size) return false;
    const buffer = Buffer.alloc(entry.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return bytesRead === buffer.length && buffer.equals(Buffer.from(content));
  } finally {
    await file.close();
  }
}

async function publishMirrorFile(directory: string, fileName: string, content: string): Promise<boolean> {
  const target = path.join(directory, fileName);
  const temporary = path.join(directory, `.pagedock-${randomUUID()}.tmp`);
  const file = await fs.open(temporary, 'wx');
  try {
    try {
      await file.writeFile(content, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await fs.link(temporary, target);
      return true;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      return hasSameBytes(target, content).catch((readError) => {
        if (errorCode(readError) === 'ENOENT') return false;
        throw readError;
      });
    }
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

async function publishMirrorCopy(directory: string, name: string, extension: string, content: string) {
  const preferred = `${name}.${extension}`;
  if (await publishMirrorFile(directory, preferred, content)) return { fileName: preferred, conflict: false };
  const suffix = sha256(content).slice(0, 16);
  const conflict = `${name}-conflict-${suffix}.${extension}`;
  if (await publishMirrorFile(directory, conflict, content)) return { fileName: conflict, conflict: true };
  const safeCopy = `${name}-conflict-${randomUUID()}.${extension}`;
  if (await publishMirrorFile(directory, safeCopy, content)) return { fileName: safeCopy, conflict: true };
  throw new Error('다른 파일과 겹치지 않는 Markdown 사본을 만들지 못했습니다.');
}

export async function mirrorKnowledgeMarkdown(destination: string): Promise<KnowledgeMirrorResult> {
  if (!path.isAbsolute(destination)) throw new Error('Markdown 미러 대상 폴더를 선택해 주세요.');
  const base = await fs.realpath(destination);
  const directory = path.join(base, 'PageDock-Knowledge-Mirror');
  const settings = await readKnowledgeImportSettings();
  const library = await fs.realpath(getWorkspaceRoot()).catch(() => path.resolve(getWorkspaceRoot()));
  const imported = settings.directory ? await fs.realpath(settings.directory).catch(() => path.resolve(settings.directory!)) : null;
  if (isInside(library, directory) || (imported && isInside(imported, directory))) {
    throw new Error('현재 라이브러리나 연결된 메모 폴더 바깥에 미러를 만들 수 있습니다.');
  }
  await fs.mkdir(directory).catch((error) => { if (errorCode(error) !== 'EEXIST') throw error; });
  if (!(await fs.lstat(directory)).isDirectory() || path.relative(directory, await fs.realpath(directory))) {
    throw new Error('Markdown 미러 위치는 일반 폴더여야 합니다.');
  }
  const markerText = 'PageDock knowledge mirror. Do not auto-import this folder.\n';
  if (!await publishMirrorFile(directory, KNOWLEDGE_EXPORT_MARKER, markerText)) throw new Error('이 폴더를 PageDock 미러로 확인하지 못했습니다.');

  const snapshot = await getKnowledgeSnapshot();
  const topics = [...snapshot.topics].sort((left, right) => left.id.localeCompare(right.id));
  const entries = [];
  for (const topic of topics) {
    const content = topicMarkdown(topic);
    const fileBase = `${safeFileName(topic.title, 'topic').slice(0, 64)}-${sha256(topic.id).slice(0, 16)}-r${topic.revision}`;
    const result = await publishMirrorCopy(directory, fileBase, 'md', content);
    entries.push({ id: topic.id, revision: topic.revision, fileName: result.fileName, sha256: sha256(content), conflict: result.conflict });
  }
  const manifestContent = `${JSON.stringify({ format: 'pagedock-knowledge-markdown-mirror', version: 1, topics: entries }, null, 2)}\n`;
  const manifest = await publishMirrorCopy(directory, `manifest-${sha256(manifestContent).slice(0, 20)}`, 'json', manifestContent);
  return { directory, topicCount: topics.length, files: [manifest.fileName, ...entries.map((entry) => entry.fileName)],
    manifest: manifest.fileName, conflictCount: entries.filter((entry) => entry.conflict).length + Number(manifest.conflict) };
}
