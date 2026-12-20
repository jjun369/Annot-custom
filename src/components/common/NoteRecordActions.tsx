'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateRecordTrash } from './RecordTrash';

export function NoteRecordActions({ id, onTrash, onFinish, topics }: {
  id: string;
  topics?: {id:string; title:string; sourceNoteIds:string[]}[];
  onTrash: () => void | Promise<void>;
  onFinish?: (topicId: string) => void | Promise<void>;
}) {
  const linked = topics?.filter((topic) => topic.sourceNoteIds.includes(id)) ?? [];
  const [drafts, setDrafts] = useState<{id:string; title:string; revision:number}[]>();
  async function chooseDraft() {
    setBusy(true);
    try {
      const response = await fetch('/api/notes', {cache:'no-store'});
      const data = await response.json();
      setDrafts(data.items.filter((item:{kind:string}) => item.kind === 'draft'));
    } catch { setError('글 목록을 가져오지 못했습니다.'); }
    finally { setBusy(false); }
  }
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const button = 'rounded-lg border border-outline-variant/25 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-surface-container disabled:opacity-50';

  async function perform(action: 'draft' | 'finish' | 'trash' | 'link', draftId?:string) {
    if (busy) return;
    if (action === 'trash' && !window.confirm('이 메모를 휴지통으로 옮길까요? 자료함과 지식 노트 목록에서 함께 숨겨집니다.')) return;
    if (action === 'finish' && !window.confirm('현재 내용으로 독립된 새 정리를 만들까요? 이후 편집은 서로 반영되지 않습니다.')) return;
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
        body: JSON.stringify(action === 'finish' ? { noteId: id, createNew: true } : action === 'link' ? { action: 'link-memo', noteId:id, draftId, revision:drafts?.find((item) => item.id === draftId)?.revision } : { action: 'copy-source-to-draft', id: `knowledge:${id}` }),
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
    <details><summary className={button}>글에 활용</summary>
      <button type="button" disabled={busy} onClick={() => void perform('draft')} className={button}>새 글에 본문 복사</button>
      <button type="button" disabled={busy} onClick={() => void chooseDraft()} className={button}>기존 글에 근거로 연결</button>
      {drafts && <select aria-label="연결할 글 선택" value="" disabled={busy} onChange={(event) => void perform('link',event.target.value)} className={button}>
        <option disabled value="">{drafts.length ? '연결할 글 선택' : '작성 중인 글 없음'}</option>
        {drafts.map((draft) => <option key={draft.id} value={draft.id}>{draft.title} · r{draft.revision}</option>)}
      </select>}
    </details>
    {onFinish && linked.length === 1 && <button type="button" className={button} onClick={() => void onFinish(linked[0].id)}>연결된 정리 보기</button>}
    {onFinish && linked.length > 1 && <select className={button} value="" onChange={(event) => void onFinish(event.target.value)}><option disabled value="">연결된 정리 보기</option>{linked.map((topic) => <option key={topic.id} value={topic.id}>{topic.title}</option>)}</select>}
    {onFinish && <button type="button" disabled={busy} onClick={() => void perform('finish')} className={button}>이 내용으로 새 정리 만들기</button>}
    <button type="button" disabled={busy} onClick={() => void perform('trash')} className={button}>휴지통으로</button>
    {error && <p role="alert" className="w-full text-xs text-error">{error}</p>}
  </div>;
}
