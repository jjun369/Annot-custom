import { createHash } from 'node:crypto';
import { LOCAL_SEARCH_KINDS, type EvidenceReference, type EvidenceResolution } from '@/lib/local-search-types';
import { resolveLocalEvidence } from '@/lib/local-search';
import { MAX_RECORD_CONTEXT_CHARS, MAX_RECORD_CONTEXT_ITEMS } from '@/lib/record-retrieval';
import { evidenceSearchScope, type LibraryCitation, type LibraryEvidenceScope, type LibraryEvidenceSnapshot, type LibraryEvidenceSource } from '@/lib/library-evidence-types';

export class LibraryEvidenceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function validEvidenceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z\d_-]{1,200}$/i.test(value);
}

export function parseEvidenceScope(value: unknown): LibraryEvidenceScope {
  const scope = value as Partial<{ mode: string; projectId: unknown; documentIds: unknown }> | undefined;
  if (scope?.mode === 'library') return { mode: 'library' };
  if (scope?.mode === 'project' && validEvidenceId(scope.projectId)) return { mode: 'project', projectId: scope.projectId };
  const ids = scope?.documentIds;
  if (Array.isArray(ids) && ids.length > 0 && ids.length <= 50 && ids.every(validEvidenceId)) {
    const documentIds = [...new Set(ids)];
    if (scope?.mode === 'document' && documentIds.length === 1) return { mode: 'document', documentIds: [documentIds[0]] };
    if (scope?.mode === 'selection') return { mode: 'selection', documentIds };
  }
  throw new LibraryEvidenceError('라이브러리 검색 범위를 명시적으로 선택해 주세요.', 400);
}

export function parseEvidenceReference(value: unknown): EvidenceReference {
  const ref = value as Partial<EvidenceReference> | undefined;
  if (!ref || typeof ref.kind !== 'string' || !Object.hasOwn(LOCAL_SEARCH_KINDS, ref.kind) || typeof ref.id !== 'string'
    || !ref.id || ref.id.length > 512 || typeof ref.revision !== 'string' || !/^[a-f0-9]{64}$/.test(ref.revision)) {
    throw new LibraryEvidenceError('잘못된 근거 식별자입니다.', 400);
  }
  return { kind: ref.kind, id: ref.id, revision: ref.revision };
}

type Resolver = (reference: EvidenceReference, scope: ReturnType<typeof evidenceSearchScope>) => Promise<EvidenceResolution>;

export function evidencePayload(sources: LibraryEvidenceSource[]): string {
  return JSON.stringify(sources).replace(/[<>&]/g, (part) => `\\u00${part.charCodeAt(0).toString(16)}`);
}

export function createLibraryEvidenceLedger(initialCharacters = 0, initialRecordIds: string[] = []) {
  let characters = initialCharacters;
  const records = new Set(initialRecordIds);
  return { consume(recordIds: string[], addedCharacters: number): boolean {
    const combined = new Set([...records, ...recordIds]);
    if (!Number.isSafeInteger(characters) || characters < 0 || !Number.isSafeInteger(addedCharacters) || addedCharacters < 0 || characters + addedCharacters > MAX_RECORD_CONTEXT_CHARS
      || combined.size > MAX_RECORD_CONTEXT_ITEMS) return false;
    characters += addedCharacters;
    for (const id of recordIds) records.add(id);
    return true;
  } };
}

export async function prepareLibraryEvidence(question: string, scope: LibraryEvidenceScope, refs: EvidenceReference[],
  resolve: Resolver = resolveLocalEvidence): Promise<LibraryEvidenceSnapshot> {
  if (!refs.length || refs.length > MAX_RECORD_CONTEXT_ITEMS || new Set(refs.map(({ kind, id }) => JSON.stringify([kind, id]))).size !== refs.length) {
    throw new LibraryEvidenceError(`서로 다른 근거를 최대 ${MAX_RECORD_CONTEXT_ITEMS}개 선택해 주세요.`, 413);
  }
  const sources: LibraryEvidenceSource[] = [];
  for (const ref of refs) {
    const resolution = await resolve(ref, evidenceSearchScope(scope));
    if (resolution.state !== 'current') {
      throw new LibraryEvidenceError('근거가 검색 범위를 벗어났거나 수정·삭제되었습니다. 다시 선택해 주세요.', resolution.state === 'out_of_scope' ? 403 : 409);
    }
    const { evidence } = resolution;
    const exact = evidence.text.trim() ? evidence.text : evidence.title;
    const term = question.toLowerCase().match(/[\p{L}\p{N}]{2,}/u)?.[0];
    const match = term ? exact.toLowerCase().indexOf(term) : -1;
    const start = Math.max(0, match - 100);
    const { target: locator } = evidence;
    const target = locator ? { documentId: locator.documentId, ...(locator.page ? { page: locator.page } : {}),
      ...(locator.spreadsheet ? { spreadsheet: locator.spreadsheet } : {}) } : undefined;
    sources.push({ kind: ref.kind, id: ref.id, revision: ref.revision, reference: `S${sources.length + 1}`, quote: exact.slice(start, start + 660),
      title: evidence.title.slice(0, 180), contentHash: evidence.contentHash, origin: evidence.origin, provenance: evidence.provenance.slice(0, 120), target });
  }
  const payload = evidencePayload(sources);
  if (!createLibraryEvidenceLedger().consume(refs.map(({ kind, id }) => JSON.stringify([kind, id])), payload.length)) {
    throw new LibraryEvidenceError('전송할 근거가 8,000자를 넘습니다. 선택을 줄여 주세요.', 413);
  }
  return { scope, sources, characters: payload.length,
    hash: createHash('sha256').update(JSON.stringify([question, scope, payload])).digest('hex') };
}

export function verifyLibraryAnswer(text: string, snapshot: LibraryEvidenceSnapshot): { answer: string; citations: LibraryCitation[] } {
  try {
    const parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as { answer?: unknown; citations?: unknown };
    if (typeof parsed.answer !== 'string') return { answer: text, citations: [] };
    const citations = Array.isArray(parsed.citations) ? parsed.citations.slice(0, 24).flatMap((item: unknown): LibraryCitation[] => {
      if (!item || typeof item !== 'object' || !('ref' in item) || !('quote' in item)
        || typeof item.ref !== 'string' || typeof item.quote !== 'string') return [];
      const source = snapshot.sources.find((record) => record.reference === item.ref);
      const verified = Boolean(source && item.quote.trim() && source.quote.includes(item.quote)
        && Object.keys(item).every((key) => key === 'ref' || key === 'quote'));
      return [{ reference: item.ref.slice(0, 64), quote: item.quote.slice(0, 660), verified }];
    }) : [];
    return { answer: parsed.answer, citations };
  } catch {
    return { answer: text, citations: [] };
  }
}
