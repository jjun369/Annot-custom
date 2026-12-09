import { NextRequest, NextResponse } from 'next/server';
import { getKnowledgeSnapshot, setKnowledgeNoteTrashed } from '@/lib/knowledge-store';
import { listTrashedStudioDrafts, setStudioDraftTrashed } from '@/lib/sources-studio';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [knowledge, drafts] = await Promise.all([getKnowledgeSnapshot({ includeTrashed: true }), listTrashedStudioDrafts()]);
    const items = [
      ...knowledge.notes.flatMap(({ id, title, trashedAt }) => trashedAt ? [{ id, title, trashedAt, kind: 'note' }] : []),
      ...drafts.flatMap(({ id, title, trashedAt }) => trashedAt ? [{ id, title, trashedAt, kind: 'draft' }] : []),
    ].sort((left, right) => right.trashedAt.localeCompare(left.trashedAt));
    return NextResponse.json({ items });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '휴지통을 불러오지 못했습니다.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const { id, kind, action, revision } = await request.json() as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > 220 || (kind !== 'note' && kind !== 'draft')
      || (action !== 'trash' && action !== 'restore')
      || (kind === 'draft' && action === 'trash' && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1))) {
      return NextResponse.json({ error: '휴지통 요청을 확인해 주세요.' }, { status: 400 });
    }
    if (kind === 'note') await setKnowledgeNoteTrashed(id, action === 'trash');
    else await setStudioDraftTrashed(id, action === 'trash', typeof revision === 'number' ? revision : undefined);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '휴지통 요청을 처리하지 못했습니다.' }, { status: 409 });
  }
}
