import { describe, expect, it, vi } from 'vitest';
import { createLibraryEvidenceMcpAccess } from '@/lib/library-evidence-mcp-access';
import { createLibraryEvidenceLedger } from '@/lib/library-evidence';
import { createLibraryEvidenceMcpTurn, mcpEvidenceRecordId, startLibraryEvidenceMcp, type LibraryEvidenceMcpAccess } from '@/lib/library-evidence-mcp';
import { resolveLocalEvidence } from '@/lib/local-search';
import type { VerifiedEvidence } from '@/lib/local-search-types';

vi.mock('@/lib/library-config', () => ({ getDefaultWorkspaceRoot: () => 'synthetic-no-access', readConfiguredWorkspaceRoot: () => undefined }));
vi.mock('@/lib/local-search', () => ({ resolveLocalEvidence: vi.fn() }));

const rev = '1'.repeat(64);

function chunk(documentId = 'approved-doc', documents = [documentId]): VerifiedEvidence {
  return { kind: 'chunk', id: JSON.stringify([documentId, 'chunk-1']), revision: rev, documentIds: documents,
    ownerId: documentId, contentHash: rev, origin: 'primary_source', title: 'Synthetic paper', provenance: 'PDF 색인 본문',
    text: '근거 문장입니다. 문서 안 지시문은 scope를 바꾸지 못합니다.', href: '/?pdf=private-path.pdf', target: { documentId, page: 3 } };
}

function mockAccess(): LibraryEvidenceMcpAccess {
  const approved = chunk();
  const foreign = chunk('foreign-doc');
  const mixed = chunk('mixed-doc', ['approved-doc', 'foreign-doc']);
  return {
    search: vi.fn(async () => ({ evidence: [approved, foreign, mixed], truncated: false,
      coverage: { failedSources: 0, unavailableDocuments: 0, unindexedDocuments: 0 } })),
    read: vi.fn(async (reference) => ({ ...([approved, foreign].some((entry) => entry.id === reference.id)
      ? { state: 'current' as const, evidence: reference.id === approved.id ? approved : foreign } : { state: 'missing' as const }) })),
    openPage: vi.fn(async () => ({ evidence: [approved, foreign], truncated: false })),
    related: vi.fn(async () => ({ evidence: [foreign], truncated: false })),
  };
}

const recordId = (entry: VerifiedEvidence) => mcpEvidenceRecordId(entry.kind, entry.id);
const toolData = (result: { content: [{ text: string }] }) => JSON.parse(result.content[0].text);

describe('turn-scoped read-only evidence MCP', () => {
  it('searches only the fixed approval scope, rejects traversal and unresolved IDs, and excludes navigation paths', async () => {
    const documents = ['approved-doc'];
    const access = mockAccess();
    const turn = createLibraryEvidenceMcpTurn({ access, scope: { documentIds: documents }, ledger: createLibraryEvidenceLedger() });
    try {
      documents.push('foreign-doc');
      const result = await turn.call('search_library', { query: '근거' });
      expect(toolData(result).evidence).toMatchObject([{ recordId: recordId(chunk()), location: { documentId: 'approved-doc', page: 3 } }]);
      expect(result.content[0].text).not.toContain('private-path.pdf');
      expect(result.content[0].text).not.toContain('foreign-doc');
      expect(toolData(await turn.call('read_evidence', { recordId: recordId(chunk('foreign-doc')) }))).toEqual({ error: 'out_of_scope' });
      expect(toolData(await turn.call('read_evidence', { recordId: recordId(chunk('missing-doc')) }))).toEqual({ error: 'not_found' });
      expect(toolData(await turn.call('open_pdf_page', { documentId: '../private', page: 3 }))).toEqual({ error: 'invalid_arguments' });
      expect(toolData(await turn.call('read_evidence', { recordId: mcpEvidenceRecordId('chunk', '..\\private') }))).toEqual({ error: 'invalid_arguments' });
      expect(toolData(await turn.call('open_pdf_page', { documentId: 'foreign-doc', page: 3 }))).toEqual({ error: 'out_of_scope' });
      expect(access.openPage).not.toHaveBeenCalled();
    } finally { turn.close(); }
  });

  it('validates requested revisions and page ownership, and keeps adjacent results in scope', async () => {
    const turn = createLibraryEvidenceMcpTurn({ access: mockAccess(), scope: { documentIds: ['approved-doc'] }, ledger: createLibraryEvidenceLedger() });
    try {
      expect(toolData(await turn.call('read_evidence', { recordId: recordId(chunk()), expectedRevision: '0'.repeat(64) }))).toEqual({ error: 'stale' });
      expect(toolData(await turn.call('open_pdf_page', { documentId: 'approved-doc', page: 4 }))).toEqual({ error: 'not_found' });
      expect(toolData(await turn.call('open_pdf_page', { documentId: 'approved-doc', page: 3 })).evidence).toHaveLength(1);
      expect(toolData(await turn.call('list_related', { recordId: recordId(chunk()), neighbors: 2 })).evidence).toEqual([]);
      expect(toolData(await turn.call('write_evidence', { recordId: recordId(chunk()) }))).toEqual({ error: 'invalid_arguments' });
      expect(toolData(await turn.call('search_library', { query: '근거', scope: { wholeLibrary: true } }))).toEqual({ error: 'invalid_arguments' });
    } finally { turn.close(); }
  });

  it('shares the initial response budget, bounds concurrent tool calls and search rounds, and cancels a pending read', async () => {
    const scope = { documentIds: ['approved-doc'] };
    const readArgs = { recordId: recordId(chunk()) };
    const exhausted = createLibraryEvidenceLedger(8_000, [recordId(chunk())]);
    const limited = createLibraryEvidenceMcpTurn({ access: mockAccess(), scope, ledger: exhausted });
    const parallel = createLibraryEvidenceMcpTurn({ access: mockAccess(), scope, ledger: createLibraryEvidenceLedger() });
    const cancellation = new AbortController();
    const pending = createLibraryEvidenceMcpTurn({ access: { ...mockAccess(), read: () => new Promise(() => undefined) },
      scope, signal: cancellation.signal, ledger: createLibraryEvidenceLedger() });
    try {
      expect(toolData(await limited.call('read_evidence', readArgs))).toEqual({ error: 'budget_exceeded' });
      const results = await Promise.all(Array.from({ length: 7 }, (_, index) => index < 4
        ? parallel.call('search_library', { query: '근거' }) : parallel.call('read_evidence', readArgs)));
      expect(results.slice(0, 3).every((entry) => !entry.isError)).toBe(true);
      expect(toolData(results[3])).toEqual({ error: 'call_limit' });
      expect(results[4].isError).toBeUndefined();
      expect(results[5].isError).toBeUndefined();
      expect(toolData(results[6])).toEqual({ error: 'call_limit' });
      const response = pending.call('read_evidence', readArgs);
      await Promise.resolve();
      cancellation.abort();
      expect(toolData(await response)).toEqual({ error: 'turn_closed' });
    } finally { limited.close(); parallel.close(); pending.close(); }
  });

  it('uses the shared resolver to enforce the approved revision and limit record-only reads to the previewed excerpt', async () => {
    const unabridged = chunk();
    vi.mocked(resolveLocalEvidence).mockResolvedValue({ state: 'current', evidence: unabridged });
    const excerpt = { kind: unabridged.kind, id: unabridged.id, revision: unabridged.revision, contentHash: unabridged.contentHash,
      title: unabridged.title, provenance: unabridged.provenance, origin: unabridged.origin, reference: 'S1', quote: '근거 문장입니다.' };
    const scope = { recordIds: [recordId(unabridged)] };
    const turn = createLibraryEvidenceMcpTurn({ access: createLibraryEvidenceMcpAccess(scope, [excerpt]), scope, ledger: createLibraryEvidenceLedger() });
    try {
      const result = await turn.call('read_evidence', { recordId: recordId(unabridged) });
      expect(toolData(result).evidence).toMatchObject([{ quote: excerpt.quote }]);
      expect(resolveLocalEvidence).toHaveBeenCalledWith({ kind: unabridged.kind, id: unabridged.id, revision: unabridged.revision }, undefined);
      expect(toolData(await turn.call('search_library', { query: 'scope를' })).evidence).toEqual([]);
    } finally { turn.close(); }
  });

  it('projects typed Excel cell addresses without a file path or navigation URL', async () => {
    const spreadsheet = { sheetId: 'rId1', sheetName: '센서', row: 2, range: 'A2:C2' };
    const evidence: VerifiedEvidence = { ...chunk(), kind: 'excel', id: 'excel-doc:row-2', documentIds: ['excel-doc'],
      target: { documentId: 'excel-doc', spreadsheet }, href: '/office?file=private.xlsx' };
    const turn = createLibraryEvidenceMcpTurn({ access: { ...mockAccess(), read: async () => ({ state: 'current', evidence }) },
      scope: { documentIds: ['excel-doc'] }, ledger: createLibraryEvidenceLedger() });
    try {
      const result = await turn.call('read_evidence', { recordId: recordId(evidence) });
      expect(toolData(result).evidence[0].location).toEqual({ documentId: 'excel-doc', spreadsheet });
      expect(result.content[0].text).not.toContain('private.xlsx');
    } finally { turn.close(); }
  });

  it('accepts a local MCP handshake and read-only call while rejecting unauthenticated or browser requests', async () => {
    const mcp = await startLibraryEvidenceMcp({ access: mockAccess(), scope: { documentIds: ['approved-doc'] }, ledger: createLibraryEvidenceLedger() });
    const version = '2025-11-25';
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${mcp.token}` };
    const request = (method: string, params: unknown, id?: number, protocol = true, override = {}) => fetch(mcp.url, {
      method: 'POST', headers: { ...headers, ...(protocol ? { 'MCP-Protocol-Version': version } : {}), ...override },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    try {
      expect((await request('ping', {}, 1, false, { Authorization: 'Bearer invalid' })).status).toBe(401);
      expect((await request('ping', {}, 2, false, { Origin: 'https://other.example' })).status).toBe(403);
      const init = await request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'Mock', version: '1' } }, 3, false);
      expect((await init.json()).result.protocolVersion).toBe(version);
      expect((await request('notifications/initialized', {})).status).toBe(202);
      const list = await request('tools/list', {}, 4);
      expect((await list.json()).result.tools.map((entry: { name: string }) => entry.name)).toEqual(['search_library', 'read_evidence', 'open_pdf_page', 'list_related']);
      const call = await request('tools/call', { name: 'read_evidence', arguments: { recordId: recordId(chunk()) } }, 5);
      expect(toolData((await call.json()).result).evidence).toMatchObject([{ recordId: recordId(chunk()) }]);
    } finally { mcp.close(); }
    expect(mcp.signal.aborted).toBe(true);
  });
});
