import { fetchCodexModels } from '@/lib/codex-auth';
import { AUTO_MODEL_ID } from '@/lib/ai-providers/model-policy';

export interface KnowledgeModelCatalog {
  models: Array<{ id: string; label: string }>;
  recommendedId: string;
  selectedId: string;
}

export class KnowledgeModelSelectionError extends Error {
  constructor(message: string, readonly status: 409 | 503) {
    super(message);
  }
}

export async function getKnowledgeAccountModels(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(8_000);
  const lookup = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const models = await fetchCodexModels(lookup).catch(() => null);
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
