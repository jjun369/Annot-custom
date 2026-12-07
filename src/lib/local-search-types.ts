export const LOCAL_SEARCH_KINDS = {
  note: 'Knowledge 원본 메모',
  topic: 'Knowledge 위키',
  source: 'Sources 편집본',
  draft: 'Studio 저장 초안',
  highlight: 'Reader 하이라이트',
  region: 'Reader 영역 메모',
  chat: 'Reader 저장 대화',
  research: 'Research 자료',
  project: 'Research 프로젝트',
  report: 'Research 완료 분석',
  chunk: 'PDF 본문',
  excel: 'Excel 데이터 행',
} as const;

export type LocalSearchKind = keyof typeof LOCAL_SEARCH_KINDS;

export interface EvidenceScope {
  documentIds?: string[];
  projectId?: string;
}

export interface EvidenceReference {
  kind: LocalSearchKind;
  id: string;
  revision: string;
}

export type EvidenceOrigin = 'primary_source' | 'user_note' | 'ai_generated';

export interface LocalSearchLocation {
  documentId: string;
  page?: number;
  rects?: import('@/types').HighlightRect[];
  conversation?: { sessionId: string; messageId: string };
  spreadsheet?: { sheetId: string; sheetName: string; row: number; range: string };
}

export interface LocalSearchHit {
  kind: LocalSearchKind;
  id: string;
  revision: string;
  title: string;
  provenance: string;
  excerpt: string;
  location?: string;
  ownerId: string;
  contentHash: string;
  origin: EvidenceOrigin;
  rank: number;
  target?: LocalSearchLocation;
}

export interface VerifiedEvidence extends Omit<LocalSearchHit, 'excerpt' | 'rank'> {
  text: string;
  documentIds: string[];
  href?: string;
}

export type EvidenceResolution = { state: 'current'; evidence: VerifiedEvidence }
  | { state: 'missing' | 'changed' | 'out_of_scope' };

export interface LocalSearchResult {
  hits: LocalSearchHit[];
  counts: Record<LocalSearchKind, number>;
  truncated: boolean;
  unavailableDocuments: number;
  unindexedDocuments: number;
  failedSources: number;
  nextCursor?: string;
  fallback?: boolean;
}
