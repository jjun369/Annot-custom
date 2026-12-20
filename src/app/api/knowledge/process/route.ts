import { getCurrentNote } from '@/lib/sources-studio';
import { NextRequest, NextResponse } from 'next/server';

import { getKnowledgeAuthStatus } from '@/lib/knowledge-session';
import { analyzeKnowledgeNote } from '@/lib/knowledge-ai';
import { isKnowledgeChatGptOAuth } from '@/lib/knowledge-auth';
import { KnowledgeModelSelectionError } from '@/lib/knowledge-models';
import {
  findKnowledgeTopicCandidates,

  markKnowledgeNoteError,
  resetKnowledgeNoteToInbox,
  saveKnowledgeProposals,
} from '@/lib/knowledge-store';

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  let noteId = '';
  try {
    const body = await request.json() as { noteId?: string; model?: unknown };
    noteId = body.noteId?.trim() ?? '';
    if (!noteId) return NextResponse.json({ error: 'noteId가 필요합니다.' }, { status: 400 });
    const modelChoice = body.model ?? 'auto';
    if (typeof modelChoice !== 'string' || !modelChoice.trim() || modelChoice.length > 160) {
      return NextResponse.json({ error: '정리에 사용할 모델을 다시 선택해 주세요.' }, { status: 400 });
    }

    // Knowledge processing is intentionally OAuth-only. Do not relax this to
    // `authenticated === true`; that would silently allow API-key billing.
    const auth = await getKnowledgeAuthStatus();
    if (!isKnowledgeChatGptOAuth(auth)) {
      return NextResponse.json({
        error: '지식 정리는 ChatGPT OAuth로 로그인한 Codex만 사용할 수 있습니다. API key 인증은 허용하지 않습니다.',
      }, { status: 401 });
    }

    const note = await getCurrentNote(noteId);
    if (!note) return NextResponse.json({ error: '메모를 찾을 수 없습니다.' }, { status: 404 });
    const candidates = await findKnowledgeTopicCandidates(note.rawText);
    const analysis = await analyzeKnowledgeNote(note, candidates, {
      signal: request.signal,
      timeoutMs: 285_000,
      modelChoice,
    });
    if (request.signal.aborted) {
      const error = new Error('사용자가 AI 정리를 취소했습니다.');
      error.name = 'AbortError';
      throw error;
    }
    const latest = await getCurrentNote(noteId);
    if (!latest || latest.rawText !== note.rawText || latest.title !== note.title) {
      return NextResponse.json({ error: '정리 중 메모가 변경되었습니다. 현재 내용으로 다시 정리해 주세요.' }, { status: 409 });
    }
    const reviews = await saveKnowledgeProposals(note.id, analysis, { note, topics: candidates });
    return NextResponse.json({ analysis, reviews });
  } catch (error) {
    if (error instanceof KnowledgeModelSelectionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const message = error instanceof Error && error.name === 'TimeoutError'
      ? 'AI 정리가 제한시간을 넘겨 중지되었습니다. 다시 시도해 주세요.'
      : error instanceof Error ? error.message : '메모를 분석하지 못했습니다.';
    if (message.includes('근거가 변경')) return NextResponse.json({error:message},{status:409});
    if (noteId) {
      try {
        if (error instanceof Error && error.name === 'AbortError') await resetKnowledgeNoteToInbox(noteId);
        else await markKnowledgeNoteError(noteId, message);
      } catch {
        // Preserve the original processing error.
      }
    }
    return NextResponse.json({ error: message }, {
      status: error instanceof Error && error.name === 'AbortError' ? 499 : 500,
    });
  }
}
