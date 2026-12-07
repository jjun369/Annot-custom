'use client';

import { useEffect, useRef, useState } from 'react';
import type { EvidenceCandidate } from '@/lib/evidence-comparison-types';
import type { EvidenceReference, LocalSearchHit } from '@/lib/local-search-types';
import type { StudioReference } from '@/lib/sources-studio';

const button = 'rounded-md border border-outline-variant/30 px-2 py-1 text-[11px] font-semibold disabled:opacity-50';

export function StudioCitationReview({ reference, onReplace }: {
  reference: StudioReference & { libraryEvidenceRef: EvidenceReference };
  onReplace: (replacement: StudioReference) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<LocalSearchHit[]>([]);
  const [review, setReview] = useState<{ state: string; evidence?: EvidenceCandidate }>();
  const [preview, setPreview] = useState<EvidenceCandidate>();
  const pending = useRef<AbortController | null>(null);
  const candidate = preview ?? review?.evidence;
  useEffect(() => () => pending.current?.abort(), []);

  async function request<T>(body: unknown, apply: (result: T) => void) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/library-evidence', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (!controller.signal.aborted) apply(result);
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : '인용을 확인하지 못했습니다.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function confirmCandidate(candidate: EvidenceCandidate) {
    void request<{ candidate: EvidenceCandidate; reference: StudioReference }>({
      action: 'reference-candidate', ref: candidate, quote: candidate.quote,
    }, (result) => {
      if (result.candidate.quote !== candidate.quote) {
        setNotice('원문 발췌가 달라졌습니다. 다시 선택해 주세요.');
        return;
      }
      onReplace(result.reference);
      setOpen(false);
    });
  }

  function search() {
    if (!query.trim() || busy) return;
    setPreview(undefined);
    void request<{ hits: LocalSearchHit[] }>({ action: 'search', scope: { mode: 'library' }, query }, ({ hits }) => {
      const matches = hits.filter((hit) => hit.kind === 'chunk' || hit.kind === 'excel' || hit.kind === 'highlight'
        || hit.kind === 'note' || hit.kind === 'source' || hit.kind === 'topic');
      setHits(matches);
      if (!matches.length) setNotice('이 검색 결과에서 선택할 근거가 없습니다.');
    });
  }

  return <div className="mt-2 space-y-2 border-t border-outline-variant/20 pt-2 text-[11px]">
    <button type="button" className={button} aria-expanded={open} disabled={busy} onClick={() => {
      setOpen(!open);
      if (!open) {
        setHits([]); setPreview(undefined); setReview(undefined);
        void request<{ state: string; evidence?: EvidenceCandidate }>({ action: 'review-reference', ref: reference.libraryEvidenceRef, quote: reference.excerpt }, setReview);
      }
    }}>{open ? '인용 비교 닫기' : '인용 비교·교체'}</button>
    {open && <>
      {busy && <p role="status">원문 확인 중…</p>}
      {review && <p role="status">{review.state === 'current' ? '현재 원문과 연결되어 있습니다.'
        : review.evidence ? '저장한 뒤 원문이 변경되었습니다.' : '현재 원문을 찾을 수 없습니다. 아래에서 새 근거를 검색할 수 있습니다.'}</p>}
      <div className="grid gap-2">
        <div className="rounded-md bg-surface-container p-2"><p className="font-semibold">저장된 인용</p>
          <p className="max-h-32 overflow-auto whitespace-pre-wrap">{reference.excerpt}</p></div>
        {candidate && <div className="rounded-md bg-surface-container p-2">
            <p className="font-semibold">{preview ? '선택한 대체 근거' : '현재 원문'} · {candidate.title} {candidate.location}</p>
            <p className="max-h-32 overflow-auto whitespace-pre-wrap">{candidate.quote || '인용 가능한 본문이 없습니다.'}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {candidate.href && <a className={button} href={candidate.href} target="_blank" rel="noreferrer">원문 열기</a>}
              <button type="button" className={button} disabled={busy || !candidate.quote || !candidate.href ||
                candidate.revision === reference.libraryEvidenceRef.revision && candidate.id === reference.libraryEvidenceRef.id && candidate.kind === reference.libraryEvidenceRef.kind}
                onClick={() => confirmCandidate(candidate)}>이 근거로 교체</button>
            </div>
          </div>}
      </div>
      <div className="flex gap-1">
        <input aria-label="대체 근거 검색어" placeholder="대체 근거 검색" className="min-w-0 flex-1 rounded-md border border-outline-variant/30 px-2 py-1" maxLength={160}
          value={query} disabled={busy} onChange={(event) => { setQuery(event.target.value); setHits([]); setPreview(undefined); }}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); search(); } }} />
        <button type="button" className={button} disabled={busy || !query.trim()} onClick={search}>검색</button>
      </div>
      {hits.length > 0 && <ul className="max-h-36 space-y-1 overflow-auto">
        {hits.map((hit) => <li key={`${hit.kind}:${hit.id}`}>
          <button type="button" className={`${button} block w-full text-left`} disabled={busy} onClick={() => {
            setPreview(undefined);
            void request<{ candidate: EvidenceCandidate }>({ action: 'reference-candidate', ref: hit, query }, ({ candidate }) => setPreview(candidate));
          }}><strong className="block">{hit.title} · {hit.provenance}</strong>{hit.excerpt}</button>
        </li>)}
      </ul>}
      {notice && <p role="alert" className="text-error">{notice}</p>}
    </>}
  </div>;
}
