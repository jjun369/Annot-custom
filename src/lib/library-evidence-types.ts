import type { EvidenceOrigin, EvidenceReference, EvidenceScope, LocalSearchLocation } from '@/lib/local-search-types';

export type LibraryEvidenceScope =
  | { mode: 'library' }
  | { mode: 'document'; documentIds: [string] }
  | { mode: 'selection'; documentIds: string[] }
  | { mode: 'project'; projectId: string };

export interface LibraryEvidenceSource extends EvidenceReference {
  reference: string;
  quote: string;
  title: string;
  contentHash: string;
  origin: EvidenceOrigin;
  provenance: string;
  target?: Pick<LocalSearchLocation, 'documentId' | 'page' | 'spreadsheet'>;
}

export interface LibraryEvidenceSnapshot {
  scope: LibraryEvidenceScope;
  sources: LibraryEvidenceSource[];
  characters: number;
  hash: string;
}

export interface LibraryCitation {
  reference: string;
  quote: string;
  verified: boolean;
}

export function evidenceSearchScope(scope: LibraryEvidenceScope): EvidenceScope {
  if (scope.mode === 'project') return { projectId: scope.projectId };
  return scope.mode === 'library' ? {} : { documentIds: scope.documentIds };
}
