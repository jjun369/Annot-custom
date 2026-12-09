import { NextResponse } from 'next/server';
import { getCodexCliAuthStatus } from '@/lib/codex-exec';
import { isKnowledgeChatGptOAuth } from '@/lib/knowledge-auth';
import { getKnowledgeAccountModels, KnowledgeModelSelectionError, type KnowledgeModelCatalog } from '@/lib/knowledge-models';
import { readPortablePreferences } from '@/lib/library-preferences';

export async function GET(request: Request) {
  try {
    if (!isKnowledgeChatGptOAuth(await getCodexCliAuthStatus())) {
      return NextResponse.json({ error: '지식 정리 모델을 확인하려면 ChatGPT OAuth로 로그인해 주세요.' }, { status: 401 });
    }
    const [models, preferences] = await Promise.all([getKnowledgeAccountModels(request.signal), readPortablePreferences()]);
    const catalog: KnowledgeModelCatalog = {
      recommendedId: models[0].id,
      selectedId: typeof preferences.knowledgeModel === 'string' && preferences.knowledgeModel.trim() ? preferences.knowledgeModel : 'auto',
      models: models.map(({ id, display_name }) => ({ id, label: display_name })),
    };
    return NextResponse.json(catalog, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof KnowledgeModelSelectionError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Codex 모델 목록을 확인하지 못했습니다.' }, { status: 503 });
  }
}
