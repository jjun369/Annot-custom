import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { appendMessage, createSession, listSessions, mutateSession } from '@/lib/annot-sessions';
import { sendCodexChat } from '@/lib/codex-auth';
import { captureKnowledgeNote } from '@/lib/knowledge-store';
import { listDocuments, listProjects } from '@/lib/research-db';
import { listOfficeDocuments } from '@/lib/office-sources';
import { createStudioDraft, type StudioReference } from '@/lib/sources-studio';
import { resolveLocalEvidence, searchLocalRecords } from '@/lib/local-search';
import { evidencePayload, LibraryEvidenceError, parseEvidenceReference, parseEvidenceScope, prepareLibraryEvidence, validEvidenceId, verifyLibraryAnswer } from '@/lib/library-evidence';
import { evidenceSearchScope } from '@/lib/library-evidence-types';
import { compareEvidence, evidenceCandidate, parseComparisonInput, reviewEvidenceReference, saveEvidenceComparison, studioEvidenceReference } from '@/lib/evidence-comparison';
import type { ChatMessage } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const FOLDER = '.';
const MODE = 'library-evidence';
const active = new Set<string>();

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET() {
  try {
    const [sessions, documents, projects, office] = await Promise.all([listSessions(FOLDER, { sessionKind: MODE }), listDocuments(), listProjects(), listOfficeDocuments().catch(() => [])]);
    return json({ sessions, documents: [...documents.map(({ id, displayTitle }) => ({ id, title: displayTitle })),
      ...office.map(({ documentId, title }) => ({ id: documentId, title, office: true }))],
      projects: projects.map(({ id, name }) => ({ id, title: name })) });
  } catch { return json({ error: '라이브러리 대화를 불러오지 못했습니다.' }, 503); }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) throw new LibraryEvidenceError('요청 형식을 확인해 주세요.', 400);
    if (body.action === 'compare' || body.action === 'compare-studio') {
      const input = parseComparisonInput(body);
      if (body.action === 'compare') return json(await compareEvidence(input, request.signal));
      const hashes = body.hashes;
      if (!Array.isArray(hashes) || hashes.length !== input.topics.length
        || !hashes.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) {
        throw new LibraryEvidenceError('미리 본 비교 행을 선택해 주세요.', 400);
      }
      const comparison = await compareEvidence(input, request.signal);
      if (comparison.rows.some((row, index) => row.hash !== hashes[index])) {
        throw new LibraryEvidenceError('비교 이후 근거가 변경되었습니다. 다시 비교해 주세요.', 409);
      }
      request.signal.throwIfAborted();
      const draft = await saveEvidenceComparison(comparison);
      return json({ draftId: draft.id }, 201);
    }
    if (body.action === 'review-reference') {
      const ref = parseEvidenceReference(body.ref);
      const quote = typeof body.quote === 'string' ? body.quote.slice(0, 4_000) : '';
      return json(await reviewEvidenceReference(ref, quote));
    }
    if (body.action === 'reference-candidate') {
      const ref = parseEvidenceReference(body.ref);
      const resolved = await resolveLocalEvidence(ref);
      if (resolved.state !== 'current') throw new LibraryEvidenceError('선택 후 원문이 변경됐습니다. 다시 확인해 주세요.', 409);
      const query = typeof body.query === 'string' ? body.query.slice(0, 160) : '';
      const quote = typeof body.quote === 'string' ? body.quote.slice(0, 4_000) : '';
      const candidate = evidenceCandidate(resolved.evidence, query, quote);
      if (!candidate.quote || !candidate.href) throw new LibraryEvidenceError('인용할 본문과 원문 위치를 확인할 수 없습니다.', 409);
      return json({ candidate, reference: studioEvidenceReference(candidate, candidate.title) });
    }
    if (body.action === 'new') {
      const session = await createSession(FOLDER, '새 라이브러리 대화', { sessionKind: MODE });
      return json({ session }, 201);
    }
    if (body.action === 'search') {
      const scope = parseEvidenceScope(body.scope);
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query || query.length > 160) throw new LibraryEvidenceError('검색어를 160자 이내로 입력해 주세요.', 400);
      return json(await searchLocalRecords(query, undefined, { scope: evidenceSearchScope(scope) }));
    }
    if (body.action === 'reader-highlight') {
      if (!validEvidenceId(body.documentId) || !validEvidenceId(body.highlightId)) throw new LibraryEvidenceError('저장된 하이라이트를 선택해 주세요.', 400);
      const result = await resolveLocalEvidence({ kind: 'highlight', id: JSON.stringify([body.documentId, body.highlightId]) }, { documentIds: [body.documentId] });
      if (result.state !== 'current') throw new LibraryEvidenceError('저장된 하이라이트를 확인하지 못했습니다.', result.state === 'changed' ? 409 : 404);
      const { text, href, documentIds, ...reference } = result.evidence;
      void href; void documentIds;
      return json({ hit: { ...reference, excerpt: text.slice(0, 280), rank: 1 } });
    }
    if (body.action === 'open' || body.action === 'inbox' || body.action === 'studio') {
      const session = validEvidenceId(body.sessionId) && (await listSessions(FOLDER, { sessionKind: MODE })).find((item) => item.id === body.sessionId);
      const answer = session && session.messages.find((message) => message.role === 'assistant' && message.id === body.answerId);
      if (!session || !answer) throw new LibraryEvidenceError('저장된 답변을 찾을 수 없습니다.', 404);
      const snapshot = session.messages.find((message) => message.id === answer.replyToMessageId)?.libraryEvidence;
      if (body.action === 'studio') {
        const citations = answer.libraryCitations ?? [];
        const references: StudioReference[] = (snapshot?.sources ?? []).flatMap((source) => {
          const citation = citations.find((item) => item.reference === source.reference && item.verified && item.quote.trim() && source.quote.includes(item.quote));
          if (!citation) return [];
          return [{ sourceId: `evidence:${createHash('sha256').update(JSON.stringify([source.kind, source.id, source.revision])).digest('hex')}`,
            title: `${source.reference} · ${source.title}`.slice(0, 180).trim(), kind: source.kind === 'chunk' || source.kind === 'highlight' ? 'paper' : 'memo',
            originLabel: source.provenance, sourceUpdatedAt: answer.timestamp, excerpt: citation.quote, includeInRequest: false,
            libraryEvidenceRef: { kind: source.kind, id: source.id, revision: source.revision } }];
        });
        const draft = await createStudioDraft({ title: `근거 대화 · ${session.title}`.slice(0, 120), text: answer.content, references });
        return json({ draftId: draft.id, referenceCount: references.length }, 201);
      }
      if (body.action === 'inbox') {
        const note = await captureKnowledgeNote(answer.content, '라이브러리 근거 대화', { provenance: { kind: 'ai_inference' } });
        return json({ noteId: note.id });
      }
      const citation = answer.libraryCitations?.find((item) => item.reference === body.reference && item.quote === body.quote && item.verified);
      const source = citation && snapshot?.sources.find((item) => item.reference === citation.reference);
      if (!citation || !source || !snapshot || !citation.quote.trim() || !source.quote.includes(citation.quote)) {
        throw new LibraryEvidenceError('검증된 인용을 찾을 수 없습니다.', 404);
      }
      const result = await resolveLocalEvidence(source, evidenceSearchScope(snapshot.scope));
      if (result.state !== 'current' || !result.evidence.href) throw new LibraryEvidenceError('원본이 변경되었거나 현재 범위에서 열 수 없습니다.', 409);
      return json({ href: result.evidence.href });
    }
    if (body.action !== 'preview' && body.action !== 'send') throw new LibraryEvidenceError('알 수 없는 요청입니다.', 400);
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question || question.length > 4_000) throw new LibraryEvidenceError('질문을 4,000자 이내로 입력해 주세요.', 400);
    const scope = parseEvidenceScope(body.scope);
    if (!Array.isArray(body.refs) || body.refs.length > 8) throw new LibraryEvidenceError('근거를 최대 8개 선택해 주세요.', 413);
    const snapshot = await prepareLibraryEvidence(question, scope, body.refs.map(parseEvidenceReference));
    if (body.action === 'preview') return json({ snapshot });
    if (body.hash !== snapshot.hash) throw new LibraryEvidenceError('승인한 미리보기와 근거가 달라졌습니다. 다시 검토해 주세요.', 409);
    const sessionId = body.sessionId;
    if (!validEvidenceId(sessionId)) throw new LibraryEvidenceError('라이브러리 대화를 선택해 주세요.', 400);
    if (active.has(sessionId)) throw new LibraryEvidenceError('이 대화에서 이미 답변을 받고 있습니다.', 409);
    active.add(sessionId);
    try {
      if (!(await listSessions(FOLDER, { sessionKind: MODE })).some((session) => session.id === sessionId)) {
        throw new LibraryEvidenceError('해당 라이브러리 대화를 찾을 수 없습니다.', 404);
      }
      request.signal.throwIfAborted();
      const asked: ChatMessage = { id: randomUUID(), role: 'user', content: question, timestamp: new Date().toISOString(), libraryEvidence: snapshot };
      await mutateSession(FOLDER, sessionId, (session) => {
        if (session.sessionKind !== MODE) throw new LibraryEvidenceError('라이브러리 대화가 아닙니다.', 409);
        return { ...session, title: session.messages.length ? session.title : question.slice(0, 60), messages: appendMessage(session.messages, asked) };
      });
      request.signal.throwIfAborted();
      const currentScope = await prepareLibraryEvidence(question, scope, snapshot.sources);
      if (currentScope.hash !== snapshot.hash) throw new LibraryEvidenceError('전송 직전 근거가 달라졌습니다. 다시 검토해 주세요.', 409);
      const result = await sendCodexChat([{ role: 'user', content: `${question}\n\nAnswer using the approved sources only. Respond in JSON with keys answer (text) and citations (array of objects with ref (e.g. S1) and exact quote). Distinguish primary material, user observations, AI inference, conflicts, and insufficient evidence. Never invent quotes.` }],
        'auto', evidencePayload(currentScope.sources), { signal: AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]) });
      request.signal.throwIfAborted();
      const verified = verifyLibraryAnswer(result.content, snapshot);
      const answer: ChatMessage = { id: randomUUID(), role: 'assistant', content: verified.answer, replyToMessageId: asked.id,
        timestamp: new Date().toISOString(), model: result.model, libraryCitations: verified.citations };
      const session = await mutateSession(FOLDER, sessionId, (current) => ({ ...current, messages: appendMessage(current.messages, answer) }));
      return json({ session });
    } finally { active.delete(sessionId); }
  } catch (error) {
    if (error instanceof LibraryEvidenceError) return json({ error: error.message }, error.status);
    if (request.signal.aborted) return json({ error: '요청이 취소되었습니다.' }, 499);
    return json({ error: '라이브러리 근거 요청을 완료하지 못했습니다. Codex 계정 연결과 자료 상태를 확인해 주세요.' }, 502);
  }
}
