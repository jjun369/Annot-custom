import { NextRequest, NextResponse } from 'next/server';
import { rebuildLocalSearch, resolveLocalEvidence, searchLocalFallback, searchLocalRecords } from '@/lib/local-search';
import { LOCAL_SEARCH_KINDS, type LocalSearchKind } from '@/lib/local-search-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isKind(value: unknown): value is LocalSearchKind {
  return typeof value === 'string' && Object.hasOwn(LOCAL_SEARCH_KINDS, value);
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const query = searchParams.get('q')?.trim() ?? '';
  const kind = searchParams.get('kind');
  if (!query || query.length > 160 || (kind !== null && !isKind(kind))) {
    return json({ error: '검색어와 자료 유형을 확인해 주세요.' }, 400);
  }
  try {
    return json(await searchLocalRecords(query, isKind(kind) ? kind : undefined, { cursor: searchParams.get('cursor') ?? undefined }));
  } catch {
    const fallback = await searchLocalFallback(query, isKind(kind) ? kind : undefined).catch(() => null);
    if (fallback) return json(fallback);
    return json({ error: '로컬 검색을 갱신하지 못했습니다. 기존 Knowledge 검색을 사용하거나 다시 시도해 주세요.' }, 503);
  }
}

export async function POST(request: NextRequest) {
  const body: unknown = await request.json().catch(() => null);
  if (body && typeof body === 'object' && 'action' in body && body.action === 'rebuild') {
    try {
      await rebuildLocalSearch(request.signal);
      return json({ rebuilt: true });
    } catch {
      return json({ error: '색인을 다시 만들지 못했습니다.' }, 503);
    }
  }
  if (!body || typeof body !== 'object' || !('kind' in body) || !isKind(body.kind)
    || !('id' in body) || typeof body.id !== 'string' || !body.id || body.id.length > 512
    || !('revision' in body) || typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) {
    return json({ error: '검색 결과의 식별 정보가 올바르지 않습니다.' }, 400);
  }
  try {
    const result = await resolveLocalEvidence({ kind: body.kind, id: body.id, revision: body.revision });
    const state = result.state;
    if (state === 'missing') return json({ error: '저장된 자료를 찾을 수 없습니다. 다시 검색해 주세요.' }, 404);
    if (state === 'changed') return json({ error: '검색 후 자료가 변경되었습니다. 다시 검색해 주세요.' }, 409);
    const href = state === 'current' ? result.evidence.href : undefined;
    return json({ current: true, ...(href ? { href } : {}) });
  } catch {
    return json({ error: '현재 저장된 자료를 확인하지 못했습니다.' }, 503);
  }
}
