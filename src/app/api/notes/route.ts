import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { getWorkspaceRoot } from '@/lib/annot-sessions';
import { captureKnowledgeNotes, getKnowledgeSnapshot, hashKnowledgeText, normalizeKnowledgeProvenance, normalizeKnowledgeSourceAnchors } from '@/lib/knowledge-store';
import { displayMemoTitle, memoDetail, readStudioSearchInputs, updateStudioSource } from '@/lib/sources-studio';
import { serializeNotes } from '@/lib/note-write';

export const dynamic = 'force-dynamic';
const scope = hashKnowledgeText(path.resolve(getWorkspaceRoot()).toLowerCase());
const dir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'PageDock', 'Recovery', scope);
const valid = /^[a-zA-Z0-9_-]{8,100}$/;
const fail = (error: string, status = 400) => Response.json({ error }, { status });

async function recoveryFiles() {
  const files = await fs.readdir(dir).catch((err) => {
    if (err.code === 'ENOENT') return [] as string[];
    throw err;
  });
  const records = [];
  for (const file of files) {
    if (!file.endsWith('.json') || !valid.test(file.slice(0,-5))) continue;
    try {
      const record = JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
      if (record.id === file.slice(0,-5) && typeof record.text === 'string' && typeof record.title === 'string' && Array.isArray(record.tags)) records.push(record);
    } catch { /* Preserve damaged files, and still offer all intact recovery records. */ }
  }
  return records;
}

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('id')?.replace(/^knowledge:/, '');
  if (id) {
    const detail = await memoDetail(id);
    return detail ? Response.json(detail) : fail('메모를 찾을 수 없습니다. 휴지통에서 복원할 수 있는지 확인하세요.', 404);
  }
  const [snapshot, studio, recovery] = await Promise.all([getKnowledgeSnapshot(), readStudioSearchInputs(), serializeNotes(recoveryFiles)]);
  const items = [
    ...snapshot.notes.map((note) => {
      const meta = studio.sources.get('knowledge:' + note.id);
      return { kind: 'memo', id: note.id, title: displayMemoTitle(note,meta), updatedAt: meta?.updatedAt ?? note.updatedAt, tags: meta?.tags ?? note.initialTags ?? [] };
    }),
    ...snapshot.topics.map(({id,title,updatedAt}) => ({kind:'topic', id,title,updatedAt,tags:[]})),
    ...studio.drafts.map(({id,title,updatedAt,revision}) => ({kind:'draft', id,title,updatedAt,revision,tags:[]})),
  ].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  return Response.json({ scope, items, recovery });
}

export async function POST(request: Request) {
  try {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 2_097_152) return fail('요청이 너무 큽니다.', 413);
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof body.id !== 'string' || !valid.test(body.id)) return fail('복구 ID가 올바르지 않습니다.');
    const file = path.join(dir, body.id + '.json');
    if (body.action === 'discard') {
      await serializeNotes(() => fs.rm(file, { force: true }));
      return Response.json({ ok: true });
    }
    const { text, title = '', noteId = '', expectedUpdatedAt = '', session } = body;
    if (![text,title,noteId,expectedUpdatedAt].every((v) => typeof v === 'string')) return fail('메모 형식 오류');
    const tags = Array.isArray(body.tags) ? [...new Set<string>(body.tags.filter((tag: unknown) => typeof tag === 'string').map((tag: string) => tag.trim()).filter(Boolean))] : [];
    if (body.action === 'recover') {
      const record = {id:body.id, title, text, tags, noteId, expectedUpdatedAt, updatedAt:new Date().toISOString()};
      await serializeNotes(async () => {
        await fs.mkdir(dir, {recursive:true});
        const temp = file + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(temp, JSON.stringify(record), {flag:'wx'});
          await fs.rename(temp, file);
        } finally { await fs.rm(temp, {force:true}); }
      });
      return Response.json(record);
    }
    if (body.action !== 'save' || !text.trim()) return fail('본문을 입력해 주세요.');
    if (tags.length > 40 || tags.some((tag) => tag.length > 80)) return fail('태그는 각각 80자, 최대 40개까지 저장할 수 있습니다.');
    const name = title.trim() || text.trim().split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0, 80);
    if (name.length > 300) return fail('제목은 300자까지 저장할 수 있습니다.');
    if (noteId) {
      const source = await updateStudioSource({ id: 'knowledge:' + noteId.replace(/^knowledge:/,''), expectedUpdatedAt,
        title:name, text, tags, session:typeof session === 'string' ? session.slice(0,100) : undefined });
      return Response.json({source, duplicate:false});
    }
    const sourceAnchors = normalizeKnowledgeSourceAnchors(body.sourceAnchors);
    const provenance = normalizeKnowledgeProvenance(body.provenance);
    const result = await captureKnowledgeNotes([{text, title:name, initialTags:tags, requestId:'memo:' + body.id, sourceName:provenance?.kind === 'ai_inference' ? 'AI 답변' : '개인 메모', sourceAnchors, provenance}]);
    if (result.duplicates[0]?.trashed) return fail('같은 메모가 휴지통에 있습니다. 먼저 복원해 주세요.', 409);
    const detail = await memoDetail(result.captured[0]?.id ?? result.duplicates[0].existingNoteId);
    if (!detail) return fail('저장 결과를 다시 확인해 주세요.', 409);
    return Response.json({source:detail.source, duplicate:!!result.duplicates.length && detail.note.requestId !== 'memo:' + body.id});
  } catch (error) {
    const message = error instanceof Error ? error.message : '저장 실패';
    return fail(message, /변경|갱신|찾을 수 없/.test(message) ? 409 : 400);
  }
}
