import type { KnowledgeProvenanceKind } from '@/lib/knowledge-store';

export const KNOWLEDGE_MANUAL_PROVENANCE_OPTIONS: ReadonlyArray<{
  value: Exclude<KnowledgeProvenanceKind, 'ai_inference'>;
  label: string;
  description: string;
}> = [
  { value: 'general_note', label: '일반 메모', description: '출처를 따로 지정하지 않은 메모' },
  { value: 'personal_hypothesis', label: '생각·아이디어', description: '내 해석, 추정, 떠오른 아이디어' },
  { value: 'work_observation', label: '직접 관찰·실험', description: '내가 직접 관찰하거나 실험해 얻은 내용' },
  { value: 'literature_claim', label: '자료에서 읽은 내용', description: '논문·책·웹 자료에 적힌 내용' },
  { value: 'learned_from_others', label: '전해 들은 내용', description: '동료·회의·수업 등에서 들은 내용' },
  { value: 'practical_knowhow', label: '경험·노하우', description: '반복 경험으로 익힌 실용적인 요령' },
];

export const KNOWLEDGE_PROVENANCE_LABELS: Readonly<Record<KnowledgeProvenanceKind, string>> = {
  general_note: '일반 메모',
  personal_hypothesis: '생각·아이디어',
  work_observation: '직접 관찰·실험',
  literature_claim: '자료에서 읽은 내용',
  learned_from_others: '전해 들은 내용',
  practical_knowhow: '경험·노하우',
  ai_inference: 'AI 답변',
};

export function knowledgePromotionKinds(defaultKind: KnowledgeProvenanceKind): readonly KnowledgeProvenanceKind[] {
  return defaultKind === 'ai_inference'
    ? ['ai_inference']
    : KNOWLEDGE_MANUAL_PROVENANCE_OPTIONS.map(({ value }) => value);
}

export function knowledgeProvenanceLabel(kind?: KnowledgeProvenanceKind): string {
  return kind ? KNOWLEDGE_PROVENANCE_LABELS[kind] : '유형 미지정 · 기존 지식';
}
