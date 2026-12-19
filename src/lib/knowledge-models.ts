import { fetchCodexModels } from '@/lib/codex-auth';
import { AUTO_MODEL_ID } from '@/lib/ai-providers/model-policy';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface KnowledgeModelCatalog {
  models: Array<{ id: string; label: string; verified: boolean }>;
  recommendedId: string;
  selectedId: string;
  refreshedAt: string;
}

interface CachedModel { slug?: string; id?: string; display_name?: string; visibility?: string }

async function readDesktopModelCache() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  try {
    const raw = await fs.readFile(path.join(codexHome, 'models_cache.json'), 'utf8');
    const parsed = JSON.parse(raw) as { models?: CachedModel[] };
    return (parsed.models ?? []).flatMap((model) => {
      const id = model.slug || model.id;
      if (typeof id !== 'string' || !id.trim() || model.visibility === 'hide') return [];
      return [{ id, label: typeof model.display_name === 'string' && model.display_name || id, verified: false }];
    });
  } catch {
    return [];
  }
}

export async function getKnowledgeModelCatalogModels(signal?: AbortSignal) {
  const excluded = new Set<string>();
  const liveModels = await getKnowledgeAccountModels(signal, excluded);
  const models = liveModels.map(({ id, display_name }) => ({ id, label: display_name || id, verified: true }));
  for (const model of models) excluded.add(model.id);
  for (const cached of await readDesktopModelCache()) {
    if (excluded.has(cached.id)) continue;
    excluded.add(cached.id);
    models.push(cached);
  }
  return { liveModels, models };
}

export class KnowledgeModelSelectionError extends Error {
  constructor(message: string, readonly status: 409 | 503) {
    super(message);
  }
}

export async function getKnowledgeAccountModels(signal?: AbortSignal, hiddenIds?: Set<string>) {
  const timeout = AbortSignal.timeout(8_000);
  const lookup = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const models = await fetchCodexModels(lookup, hiddenIds).catch(() => null);
  signal?.throwIfAborted();
  if (!models?.length) {
    throw new KnowledgeModelSelectionError('계정의 Codex 모델 목록을 가져오지 못했습니다. 로그인 상태를 확인하고 목록을 새로고침해 주세요.', 503);
  }
  return models;
}

export function modelReselectionRequired() {
  return new KnowledgeModelSelectionError('선택했던 모델을 현재 계정에서 사용할 수 없습니다. 자동 또는 다른 모델을 다시 선택해 주세요.', 409);
}

export async function resolveKnowledgeModel(choice: string, signal?: AbortSignal, exclude?: string) {
  const models = await getKnowledgeAccountModels(signal);
  const model = choice === AUTO_MODEL_ID ? models.find(({ id }) => id !== exclude) : models.find(({ id }) => id === choice);
  if (model) return model;
  if (choice !== AUTO_MODEL_ID) throw modelReselectionRequired();
  throw new KnowledgeModelSelectionError('계정에서 사용할 수 있는 다른 Codex 모델을 찾지 못했습니다. 모델 목록을 새로고침해 주세요.', 503);
}
