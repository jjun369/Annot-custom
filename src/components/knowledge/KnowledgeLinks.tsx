'use client';

import { useEffect, useState } from 'react';
import { knowledgeLinkHref, knowledgeLinkMarker, type KnowledgeLinkKind } from '@/lib/knowledge-links';

type Backlink = { kind: KnowledgeLinkKind | 'draft' | 'source'; id: string; title: string };

function backlinkHref(record: Backlink) {
  if (record.kind === 'draft') return `/studio?draft=${encodeURIComponent(record.id)}`;
  if (record.kind === 'source') return `/sources?source=${encodeURIComponent(record.id)}`;
  return knowledgeLinkHref(record.kind, record.id);
}

export function KnowledgeLinks({ kind, id }: { kind: KnowledgeLinkKind; id: string }) {
  const [expanded, setExpanded] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [state, setState] = useState<{ id: string; records: Backlink[]; error?: string }>();
  const marker = knowledgeLinkMarker(kind, id);

  useEffect(() => {
    if (!expanded || !marker) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ kind, id });
    void fetch(`/api/knowledge/links?${params}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as { records?: Backlink[]; error?: string };
        if (!controller.signal.aborted) setState({ id: marker, records: body.records ?? [], error: body.error });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ id: marker, records: [], error: '연결 문서를 읽지 못했습니다.' }); });
    return () => controller.abort();
  }, [expanded, id, kind, marker]);

  if (!marker) return null;
  const code = `[[${marker}]]`;
  const current = state?.id === marker ? state : undefined;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(code);
      setCopyStatus('복사했습니다.');
    } catch {
      setCopyStatus('위 링크를 선택해 복사해 주세요.');
    }
  }
  return <details className="mt-3 rounded-xl bg-surface-container-low p-4" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer text-xs font-bold">지식 링크와 백링크</summary>
    <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
      <code className="selectable-text break-all rounded-lg bg-white px-2 py-1">{code}</code>
      <button type="button" onClick={() => void copyLink()} className="font-semibold text-primary">Markdown 링크 복사</button>
      {copyStatus && <span role="status">{copyStatus}</span>}
    </div>
    {expanded && <div className="mt-3 text-xs">
      <h3 className="font-bold">이 문서를 가리키는 저장된 자료</h3>
      {!current ? <p role="status" className="mt-2">확인 중…</p> : current.error ? <p role="alert" className="mt-2 text-error">{current.error}</p>
        : current.records.length > 0 ? <ul className="mt-2 space-y-1">{current.records.map((record) => <li key={`${record.kind}:${record.id}`}><a href={backlinkHref(record)} className="text-primary underline">{record.title}</a></li>)}</ul>
          : <p className="mt-2 text-on-surface-variant">연결한 자료가 없습니다.</p>}
    </div>}
  </details>;
}
