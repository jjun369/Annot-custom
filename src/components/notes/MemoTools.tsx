'use client';

import { useState } from 'react';
import type { KnowledgeNote } from '@/lib/knowledge-store';
import type { StudioSource } from '@/lib/sources-studio';
import { NoteRecordActions } from '@/components/common/NoteRecordActions';
import { buildKnowledgeSourceReaderUrl } from '@/lib/knowledge-retrieval';

export function MemoTools({source,note}: {source:StudioSource;note:{id:string} & Partial<Pick<KnowledgeNote,'studioDraft'|'summary'|'summaryVersion'|'currentVersion'>>}) {
  const [error,setError] = useState('');
  async function openTarget(target: NonNullable<StudioSource['readerTargets']>[number]) {
    try {
      const tree = await (await fetch('/api/workspace/tree', {cache:'no-store'})).json();
      const href = buildKnowledgeSourceReaderUrl(tree.root ?? tree,target);
      if (!href) throw new Error('원본 PDF를 찾을 수 없습니다.');
      location.assign(href);
    } catch { setError('원문 확인 불가 · 연결된 PDF를 확인해 주세요.'); }
  }
  return <footer className="mt-6 space-y-3 border-t border-outline-variant/25 pt-4 text-xs">
    {!!note.studioDraft?.references.length && <details><summary className="cursor-pointer font-bold">출처 {note.studioDraft.references.length}개 · 초안 r{note.studioDraft.revision}</summary>
      {note.studioDraft.references.map((ref,index) => <blockquote key={index} className="my-3 border-l-2 border-primary pl-3">
        <strong>{ref.title}</strong> · {ref.sourceUpdatedAt}
        <p className="my-2 whitespace-pre-wrap">{ref.excerpt}</p>
        <a className="text-primary underline" href={'/sources?source='+encodeURIComponent(ref.sourceId)}>저장한 자료 열기</a>
      </blockquote>)}</details>}
    {source.readerTargets?.map((target,index) => <button type="button" className="mr-2 text-primary underline" key={index} onClick={() => void openTarget(target)}>PDF {target.page}쪽 열기</button>)}
    {error && <p role="alert">{error}</p>}
    {note.summaryVersion && <p>AI 요약 · {note.summaryVersion.slice(0,8)} · {note.summaryVersion === note.currentVersion ? note.summary : '메모 변경, 재검토 필요'}</p>}
    <a className="inline-block font-bold text-primary underline" href={'/knowledge?note='+encodeURIComponent(note.id)}>AI 정리와 제안 검토</a>
    <NoteRecordActions id={note.id} onTrash={() => location.replace('/notes')} onFinish={(id) => location.assign('/knowledge?topic='+encodeURIComponent(id))}/>
  </footer>;
}
