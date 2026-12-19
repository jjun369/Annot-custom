import { NextResponse } from 'next/server';
import { getKnowledgeAuthStatus } from '@/lib/knowledge-session';
import { isKnowledgeChatGptOAuth } from '@/lib/knowledge-auth';
import { getKnowledgeModelCatalogModels, KnowledgeModelSelectionError, type KnowledgeModelCatalog } from '@/lib/knowledge-models';
import { readPortablePreferences } from '@/lib/library-preferences';

export async function GET(request: Request) {
  try {
    if (!isKnowledgeChatGptOAuth(await getKnowledgeAuthStatus())) {
      return NextResponse.json({ error: '지식 정리 모델을 확인하려면 ChatGPT OAuth로 로그인해 주세요.' }, { status: 401 });
    }
    const [{ liveModels, models }, preferences] = await Promise.all([getKnowledgeModelCatalogModels(request.signal), readPortablePreferences()]);
    const catalog: KnowledgeModelCatalog = {
      recommendedId: liveModels[0].id,
      refreshedAt: new Date().toISOString(),
      selectedId: typeof preferences.knowledgeModel === 'string' && preferences.knowledgeModel.trim() ? preferences.knowledgeModel : 'auto',
      models,
    };
    return NextResponse.json(catalog, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof KnowledgeModelSelectionError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Codex 모델 목록을 확인하지 못했습니다.' }, { status: 503 });
  }
}
