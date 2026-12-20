import { getCurrentNote } from '@/lib/sources-studio';
import { NextRequest, NextResponse } from 'next/server';

import {
  completeKnowledgeTopicReview,
  editKnowledgeTopic,
  publishFinishedKnowledgeNote,
  requestKnowledgeTopicReview,
  restoreKnowledgeTopicRevision,
} from '@/lib/knowledge-store';

export async function POST(request: NextRequest) {
  try {
    const { noteId, createNew } = await request.json() as { noteId?: unknown; createNew?: boolean };
    if (typeof noteId !== 'string' || !noteId || noteId.length > 220) {
      return NextResponse.json({ error: '보관할 메모를 선택해 주세요.' }, { status: 400 });
    }
    return NextResponse.json({ topic: await publishFinishedKnowledgeNote(noteId, await getCurrentNote(noteId), createNew === true) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '정리된 노트를 저장하지 못했습니다.' }, { status: 409 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json() as {
      action?: 'edit' | 'restore' | 'request-review' | 'complete-review';
      topicId?: string;
      revision?: number;
      reason?: 'manual' | 'source_changed';
      update?: { title?: string; summary?: string; bodyMarkdown?: string; changeNote?: string; expectedRevision?: number };
    };
    if (!body.topicId) return NextResponse.json({ error: 'topicId가 필요합니다.' }, { status: 400 });
    if (body.action === 'request-review') {
      return NextResponse.json({ topic: await requestKnowledgeTopicReview(body.topicId, body.reason ?? 'manual') });
    }
    if (body.action === 'complete-review') {
      return NextResponse.json({ topic: await completeKnowledgeTopicReview(body.topicId) });
    }
    if (body.action === 'edit') {
      if (!body.update?.title || !body.update.bodyMarkdown) {
        return NextResponse.json({ error: '제목과 Markdown 본문이 필요합니다.' }, { status: 400 });
      }
      return NextResponse.json({
        topic: await editKnowledgeTopic(body.topicId, {
          title: body.update.title,
          summary: body.update.summary ?? '',
          bodyMarkdown: body.update.bodyMarkdown,
          changeNote: body.update.changeNote,
          expectedRevision: body.update.expectedRevision,
        }),
      });
    }
    if (!Number.isInteger(body.revision)) {
      return NextResponse.json({ error: '복원할 revision이 필요합니다.' }, { status: 400 });
    }
    return NextResponse.json({ topic: await restoreKnowledgeTopicRevision(body.topicId, body.revision!) });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : '위키 revision을 복원하지 못했습니다.',
    }, { status: 400 });
  }
}
