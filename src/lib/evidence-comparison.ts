import { createHash } from 'node:crypto';
import { COMPARISON_CELL_LABELS, MAX_COMPARISON_DOCUMENTS, MAX_COMPARISON_TOPICS, type ComparisonRow, type EvidenceCandidate, type EvidenceComparison } from '@/lib/evidence-comparison-types';
import { LibraryEvidenceError, validEvidenceId } from '@/lib/library-evidence';
import { resolveLocalEvidence, searchLocalRecords } from '@/lib/local-search';
import type { EvidenceReference, VerifiedEvidence } from '@/lib/local-search-types';
import { listOfficeDocuments } from '@/lib/office-sources';
import { listDocuments } from '@/lib/research-db';
import { createStudioDraft, type StudioReference } from '@/lib/sources-studio';

export function evidenceCandidate(evidence: VerifiedEvidence, query = '', savedQuote = ''): EvidenceCandidate {
  const { kind, id, revision, title, provenance, href, target } = evidence;
  const text = evidence.text.trim();
  const lower = text.toLowerCase();
  const terms = [query.trim(), ...(query.match(/[\p{L}\p{N}]+/gu) ?? [])].filter(Boolean);
  const match = terms.map((term) => lower.indexOf(term.toLowerCase())).find((index) => index >= 0) ?? 0;
  const start = Math.max(0, match - 70);
  const quote = savedQuote && evidence.text.includes(savedQuote) ? savedQuote : text.slice(start, start + 320).trim();
  const location = target?.spreadsheet ? `${target.spreadsheet.sheetName} · ${target.spreadsheet.range}`
    : target?.page ? `p.${target.page}` : '';
  return { kind, id, revision, title, quote, provenance, location, href };
}

export function studioEvidenceReference(evidence: EvidenceCandidate, title: string, sourceId?: string): StudioReference {
  const { kind, id, revision } = evidence;
  return {
    sourceId: sourceId ?? `evidence:${createHash('sha256').update(JSON.stringify([kind, id, revision])).digest('hex')}`,
    title: title.slice(0, 180).trim(),
    kind: kind === 'chunk' || kind === 'highlight' ? 'paper' : 'memo',
    originLabel: [evidence.provenance, evidence.location].filter(Boolean).join(' · ').slice(0, 200).trim(),
    sourceUpdatedAt: new Date().toISOString(),
    excerpt: evidence.quote, includeInRequest: false,
    libraryEvidenceRef: { kind, id, revision },
  };
}

export function parseComparisonInput(body: Record<string, unknown>) {
  const { documentIds, topics } = body;
  if (!Array.isArray(documentIds) || documentIds.length < 2 || documentIds.length > MAX_COMPARISON_DOCUMENTS
    || !documentIds.every(validEvidenceId) || new Set(documentIds).size !== documentIds.length) {
    throw new LibraryEvidenceError(`서로 다른 문서를 2~${MAX_COMPARISON_DOCUMENTS}개 선택해 주세요.`, 400);
  }
  if (!Array.isArray(topics) || !topics.length || topics.length > MAX_COMPARISON_TOPICS
    || !topics.every((topic) => typeof topic === 'string' && topic.trim().length <= 160 && /[\p{L}\p{N}]/u.test(topic))) {
    throw new LibraryEvidenceError(`비교 항목을 1~${MAX_COMPARISON_TOPICS}개, 각각 160자 이내로 입력해 주세요.`, 400);
  }
  return { documentIds, topics: (topics as string[]).map((topic) => topic.trim()) };
}

export async function compareEvidence(input: ReturnType<typeof parseComparisonInput>, signal: AbortSignal): Promise<EvidenceComparison> {
  const [pdfs, spreadsheets] = await Promise.all([listDocuments(), listOfficeDocuments()]);
  const available = new Map<string, { title: string; kind: 'chunk' | 'excel' }>([
    ...pdfs.map((pdf) => [pdf.id, { title: pdf.displayTitle, kind: 'chunk' }] as const),
    ...spreadsheets.map((doc) => [doc.documentId, { title: doc.title, kind: 'excel' }] as const),
  ]);
  const documents = input.documentIds.map((id) => {
    const document = available.get(id);
    if (!document) throw new LibraryEvidenceError('선택한 문서를 찾을 수 없습니다. 문서 목록을 새로고침해 주세요.', 404);
    return { id, ...document };
  });
  const rows: ComparisonRow[] = [];
  for (const topic of input.topics) {
    signal.throwIfAborted();
    const cells = await Promise.all(documents.map(async ({ id, kind }): Promise<ComparisonRow['cells'][number]> => {
      const scope = { documentIds: [id] };
      const search = await searchLocalRecords(topic, kind, { scope, limit: 6 });
      let rejected = false;
      for (const hit of search.hits) {
        signal.throwIfAborted();
        const resolved = await resolveLocalEvidence(hit, scope);
        if (resolved.state === 'current' && resolved.evidence.href && resolved.evidence.text.trim()) {
          return { state: 'found', evidence: evidenceCandidate(resolved.evidence, topic) };
        }
        rejected = true;
      }
      return { state: rejected || search.truncated || (kind === 'chunk' &&
        (search.unavailableDocuments > 0 || search.unindexedDocuments > 0)) || (kind === 'excel' && !search.counts.excel)
        ? 'unavailable' : 'empty' };
    }));
    const snapshot = cells.map((cell) => cell.state === 'found'
      ? [cell.evidence.kind, cell.evidence.id, cell.evidence.revision, cell.evidence.quote, cell.evidence.location] : cell.state);
    rows.push({ topic, cells, hash: createHash('sha256').update(JSON.stringify([documents, topic, snapshot])).digest('hex') });
  }
  return { documents: documents.map(({ id, title }) => ({ id, title })), rows };
}

function markdownCell(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]<>()#+.!|~\-]/g, '\\$&');
}

export async function saveEvidenceComparison(comparison: EvidenceComparison) {
  const references = new Map<string, StudioReference>();
  const header = ['비교 항목', ...comparison.documents.map(({ title }) => markdownCell(title))];
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`];
  for (const row of comparison.rows) {
    const cells = row.cells.map((cell, index) => {
      if (cell.state !== 'found') return COMPARISON_CELL_LABELS[cell.state];
      const { evidence } = cell;
      const key = createHash('sha256').update(JSON.stringify([evidence.kind, evidence.id, evidence.revision, evidence.quote])).digest('hex');
      const ref = studioEvidenceReference(evidence, comparison.documents[index].title, `comparison:${key}`);
      const existing = references.get(ref.sourceId);
      const label = existing?.title.match(/^\[S\d+\]/)?.[0] ?? `[S${references.size + 1}]`;
      if (!existing) references.set(ref.sourceId, { ...ref, title: `${label} ${ref.title}` });
      return markdownCell(`${label} ${evidence.quote}`);
    });
    lines.push(`| ${[markdownCell(row.topic), ...cells].join(' | ')} |`);
  }
  return createStudioDraft({ title: `문서 비교 · ${comparison.rows.map(({ topic }) => topic).join(', ')}`.slice(0, 120),
    text: lines.join('\n'), references: [...references.values()] });
}

export async function reviewEvidenceReference(reference: EvidenceReference, savedQuote: string) {
  const { kind, id } = reference;
  const current = await resolveLocalEvidence({ kind, id });
  if (current.state !== 'current') return { state: current.state };
  const evidence = evidenceCandidate(current.evidence, '', savedQuote);
  return { state: evidence.revision === reference.revision ? 'current' : 'changed', evidence };
}
