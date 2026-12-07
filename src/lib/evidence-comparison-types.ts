import type { EvidenceReference } from '@/lib/local-search-types';

export const MAX_COMPARISON_DOCUMENTS = 6;
export const MAX_COMPARISON_TOPICS = 6;

export interface EvidenceCandidate extends EvidenceReference {
  title: string;
  quote: string;
  provenance: string;
  location: string;
  href?: string;
}

export interface ComparisonRow {
  topic: string;
  hash: string;
  cells: Array<{ state: 'found'; evidence: EvidenceCandidate } | { state: 'empty' | 'unavailable' }>;
}

export interface EvidenceComparison {
  documents: Array<{ id: string; title: string }>;
  rows: ComparisonRow[];
}

export const COMPARISON_CELL_LABELS = { empty: '근거 없음', unavailable: '원문 또는 색인 확인 필요' };
