'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateRecordTrash } from './RecordTrash';

export function NoteRecordActions({ id, onTrash, onFinish }: {
  id: string;
  onTrash: () => void | Promise<void>;
  onFinish?: (topicId: string) => void | Promise<void>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const button = 'rounded-lg border border-outline-variant/25 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-surface-container disabled:opacity-50';

  async function perform(action: 'draft' | 'finish' | 'trash') {
    if (busy) return;
    if (action === 'trash' && !window.confirm('이 메모를 휴지통으로 옮길까요? 자료함과 지식 노트 목록에서 함께 숨겨집니다.')) return;
    if (action === 'finish' && !window.confirm('이 메모의 원문을 정리된 노트에 그대로 보관할까요?')) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'trash') {
        await updateRecordTrash({ id, kind: 'note', action });
        await onTrash();
        return;
      }
      const response = await fetch(action === 'finish' ? '/api/knowledge/topics' : '/api/sources-studio', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'finish' ? { noteId: id } : { action: 'copy-source-to-draft', id: `knowledge:${id}` }),
      });
      const body = await response.json() as { topic?: { id: string }; draft?: { id: string }; error?: string };
      if (!response.ok) throw new Error(body.error || '메모 요청을 처리하지 못했습니다.');
      if (body.topic) {
        if (!onFinish) throw new Error('완성본을 열 수 없습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.');
        await onFinish(body.topic.id);
      } else if (body.draft) {
        router.push(`/studio?draft=${encodeURIComponent(body.draft.id)}`);
      } else {
        throw new Error('저장은 완료했지만 다음 화면을 확인하지 못했습니다. 화면을 새로고침해 주세요.');
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '메모 요청을 처리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-3 flex flex-wrap items-center gap-1.5">
    <button type="button" disabled={busy} onClick={() => void perform('draft')} className={button}>새 초안으로 복사</button>
    {onFinish && <button type="button" disabled={busy} onClick={() => void perform('finish')} className={button}>완성본으로 보관</button>}
    <button type="button" disabled={busy} onClick={() => void perform('trash')} className={button}>휴지통으로</button>
    {error && <p role="alert" className="w-full text-xs text-error">{error}</p>}
  </div>;
}
