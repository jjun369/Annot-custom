import { evidenceScopeDocuments, findLocalBacklinkCandidates, resolveLocalEvidence, searchLocalRecords } from '@/lib/local-search';
import { getResearchDb } from '@/lib/research-db';
import type { EvidenceScope, VerifiedEvidence } from '@/lib/local-search-types';
import { mcpEvidenceRecordId, startLibraryEvidenceMcp, type LibraryEvidenceMcpAccess, type LibraryEvidenceMcpScope } from '@/lib/library-evidence-mcp';
import { createLibraryEvidenceLedger } from '@/lib/library-evidence';
import { evidenceSearchScope, type LibraryEvidenceScope, type LibraryEvidenceSnapshot, type LibraryEvidenceSource } from '@/lib/library-evidence-types';

type EvidenceRequest = Parameters<LibraryEvidenceMcpAccess['read']>[0];

/** Services remain in the PageDock process so the MCP transport and initial turn can share a ledger. */
export function createLibraryEvidenceMcpAccess(scope: LibraryEvidenceMcpScope, excerpts: readonly LibraryEvidenceSource[] = []): LibraryEvidenceMcpAccess {
  const documentIds = new Set(scope.documentIds ?? []);
  const recordIds = new Set(scope.recordIds ?? []);
  const wholeLibrary = scope.wholeLibrary === true;
  const searchScope: EvidenceScope | undefined = wholeLibrary ? undefined : { documentIds: [...documentIds] };
  const approvedExcerpts = new Map(excerpts.map((source) => [mcpEvidenceRecordId(source.kind, source.id), { ...source }]));

  const read: LibraryEvidenceMcpAccess['read'] = async (reference, signal) => {
    signal.throwIfAborted();
    const recordId = mcpEvidenceRecordId(reference.kind, reference.id);
    const explicitlyAllowed = recordIds.has(recordId);
    const approved = approvedExcerpts.get(recordId);
    if (approved && reference.revision && reference.revision !== approved.revision) return { state: 'changed' };
    const result = await resolveLocalEvidence({ ...reference, revision: reference.revision ?? approved?.revision }, explicitlyAllowed ? undefined : searchScope);
    signal.throwIfAborted();
    if (!wholeLibrary && result.state === 'current') {
      const sourceDocuments = new Set(result.evidence.documentIds);
      if (result.evidence.target?.documentId) sourceDocuments.add(result.evidence.target.documentId);
      const documentsAllowed = sourceDocuments.size > 0 && [...sourceDocuments].every((id) => documentIds.has(id));
      if (!documentsAllowed) {
        if (!explicitlyAllowed || !approved) return { state: 'out_of_scope' };
        return { state: 'current', evidence: { ...result.evidence, text: approved.quote } };
      }
    }
    return result;
  };

  async function readRecords(references: readonly EvidenceRequest[], signal: AbortSignal) {
    const evidence: VerifiedEvidence[] = [];
    let changed = false;
    for (const reference of references) {
      const result = await read(reference, signal);
      if (result.state === 'current') evidence.push(result.evidence);
      else if (result.state === 'changed') changed = true;
    }
    return { evidence, changed };
  }

  return {
    async search(query, kind, limit, signal) {
      signal.throwIfAborted();
      const result = wholeLibrary || documentIds.size ? await searchLocalRecords(query, kind, { scope: searchScope, limit }) : undefined;
      const terms = query.normalize('NFKC').toLowerCase().split(/\s+/);
      const matchingExcerpts = [...approvedExcerpts.values()].filter((item) => (!kind || kind === item.kind)
        && terms.every((term) => `${item.title}\n${item.quote}`.normalize('NFKC').toLowerCase().includes(term)));
      const candidates = [...(result?.hits ?? []), ...matchingExcerpts];
      const unique = new Map(candidates.map((ref) => [mcpEvidenceRecordId(ref.kind, ref.id), ref]));
      const { evidence } = await readRecords([...unique.values()].slice(0, limit), signal);
      return { evidence, truncated: Boolean(result?.truncated) || unique.size > limit, coverage: { failedSources: result?.failedSources ?? 0,
        unavailableDocuments: result?.unavailableDocuments ?? 0, unindexedDocuments: result?.unindexedDocuments ?? 0 } };
    },
    read,
    async openPage(documentId, page, signal) {
      signal.throwIfAborted();
      if (!wholeLibrary && !documentIds.has(documentId)) return { state: 'out_of_scope' };
      const db = await getResearchDb();
      const chunks = db.prepare(`SELECT id FROM document_chunks WHERE document_id = ? AND page = ? ORDER BY ordinal LIMIT 5`)
        .all(documentId, page);
      const references = chunks.slice(0, 4).map(({ id }) => ({ kind: 'chunk' as const, id: JSON.stringify([documentId, id]) }));
      const result = await readRecords(references, signal);
      if (result.changed) return { state: 'changed' };
      if (!result.evidence.length) return { state: 'missing' };
      return { evidence: result.evidence, truncated: chunks.length > 4 };
    },
    async related(evidence, limit, signal) {
      signal.throwIfAborted();
      const target = evidence.target;
      const references: EvidenceRequest[] = [];
      if (target?.page && (wholeLibrary || documentIds.has(target.documentId))) {
        const db = await getResearchDb();
        const rows = db.prepare(`SELECT id FROM document_chunks WHERE document_id = ? AND page BETWEEN ? AND ?
          ORDER BY abs(page - ?), ordinal LIMIT ?`)
          .all(target.documentId, target.page - 1, target.page + 1, target.page, limit + 2);
        references.push(...rows.map(({ id }) => ({ kind: 'chunk' as const, id: JSON.stringify([target.documentId, id]) })));
      } else if (evidence.kind === 'note' || evidence.kind === 'topic') {
        const backlinks = await findLocalBacklinkCandidates(`${evidence.kind}:${evidence.id}`);
        references.push(...backlinks.slice(0, limit + 2));
      }
      const candidates = references.filter((ref) => ref.kind !== evidence.kind || ref.id !== evidence.id);
      const result = await readRecords(candidates.slice(0, limit), signal);
      return { evidence: result.evidence, truncated: candidates.length > limit };
    },
  };
}

/** Call only with a server-reviewed initial packet and a separately approved tool scope. */
export async function startApprovedLibraryEvidenceMcp(
  packet: LibraryEvidenceSnapshot,
  approvedToolScope?: LibraryEvidenceScope,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const initialScope = await evidenceScopeDocuments(evidenceSearchScope(packet.scope));
  const toolDocuments = approvedToolScope ? await evidenceScopeDocuments(evidenceSearchScope(approvedToolScope)) : [];
  if (initialScope && (!toolDocuments || toolDocuments.some((id) => !initialScope.includes(id)))) throw new Error('out_of_scope');
  const recordIds = packet.sources.map((entry) => mcpEvidenceRecordId(entry.kind, entry.id));
  const scope: LibraryEvidenceMcpScope = { wholeLibrary: toolDocuments === undefined, documentIds: toolDocuments, recordIds };
  return startLibraryEvidenceMcp({ scope, access: createLibraryEvidenceMcpAccess(scope, packet.sources),
    ledger: createLibraryEvidenceLedger(packet.characters, recordIds), signal });
}
