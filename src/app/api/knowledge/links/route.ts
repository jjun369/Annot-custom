import { NextRequest, NextResponse } from 'next/server';
import { knowledgeLinkMarker } from '@/lib/knowledge-links';
import { findLocalBacklinkCandidates } from '@/lib/local-search';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const kind = request.nextUrl.searchParams.get('kind');
  const id = request.nextUrl.searchParams.get('id') ?? '';
  const marker = kind === 'topic' || kind === 'note' ? knowledgeLinkMarker(kind, id) : undefined;
  if (!marker) return NextResponse.json({ error: '지식 링크 식별자를 확인해 주세요.' }, { status: 400 });
  try {
    const records = (await findLocalBacklinkCandidates(marker)).filter((record) => record.kind !== kind || record.id !== id);
    return NextResponse.json({ records }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: '저장된 지식 링크 색인을 읽지 못했습니다.' }, { status: 503 });
  }
}
