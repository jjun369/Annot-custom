'use client';

import { rememberSearch, previousSearch } from '@/components/common/SearchReturn';
import { useEffect, useRef, useState } from 'react';
import { LOCAL_SEARCH_KINDS, type LocalSearchHit, type LocalSearchKind, type LocalSearchResult } from '@/lib/local-search-types';

export function LocalSearch({ onOpen, inDialog = false, beforeOpen }: { beforeOpen?: () => Promise<boolean>; onOpen: (hit: LocalSearchHit, signal: AbortSignal) => Promise<void>; inDialog?: boolean }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<LocalSearchKind | ''>('');
  const [composing, setComposing] = useState(false);
  const [open, setOpen] = useState(inDialog);
  const [generation, setGeneration] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [result, setResult] = useState<{ key: string; data?: LocalSearchResult; error?: string }>();
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const [rebuildStatus, setRebuildStatus] = useState('');
  const [rebuilding, setRebuilding] = useState(false);
  const selection = useRef<AbortController | null>(null);
  const rebuildRequest = useRef<AbortController | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const restore = () => {
      const state = previousSearch();
      if (state && state.dialog === inDialog) {
        setQuery(state.query); setKind(state.kind); setCursor(state.cursor); setOpen(true);
      }
    };
    const handle = window.setTimeout(restore,0);
    window.addEventListener('pageshow',restore);
    return () => { window.clearTimeout(handle); window.removeEventListener('pageshow',restore); };
  }, [inDialog]);
  const needle = query.trim();
  const key = JSON.stringify([needle, kind, generation, cursor]);
  const current = open && !composing && needle && result?.key === key ? result : undefined;

  useEffect(() => {
    if (!open || !needle || composing) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: needle });
    if (kind) params.set('kind', kind);
    if (cursor) params.set('cursor', cursor);
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/local-search?${params}`, { signal: controller.signal, cache: 'no-store' });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        if (!controller.signal.aborted) setResult({ key, data: body as LocalSearchResult });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : '검색에 실패했습니다.' });
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [composing, cursor, key, kind, needle, open]);

  useEffect(() => () => { selection.current?.abort(); rebuildRequest.current?.abort(); }, []);
  useEffect(() => { if (inDialog) searchInput.current?.focus(); }, [inDialog]);

  function clearSelection() {
    selection.current?.abort();
    setOpening(false);
    setOpenError('');
  }

  async function openHit(hit: LocalSearchHit) {
    if (beforeOpen && !(await beforeOpen())) return;
    clearSelection();
    const controller = new AbortController();
    selection.current = controller;
    setOpening(true);
    try {
      const response = await fetch('/api/local-search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ kind: hit.kind, id: hit.id, revision: hit.revision }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (controller.signal.aborted) return;
      if (body.href || inDialog || hit.kind === 'draft' || hit.kind === 'source') rememberSearch(needle, kind, cursor, hit, inDialog);
      if (typeof body.href === 'string' && /^(?:\/\?|\/(?:research|office)\?)/.test(body.href)) window.location.assign(body.href);
      else await onOpen(hit, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setOpenError(error instanceof Error ? error.message : '자료를 열지 못했습니다.');
    } finally {
      if (!controller.signal.aborted) setOpening(false);
    }
  }

  async function rebuild() {
    const controller = new AbortController();
    rebuildRequest.current = controller;
    clearSelection();
    setRebuilding(true);
    setRebuildStatus('색인을 다시 만드는 중…');
    try {
      const response = await fetch('/api/local-search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ action: 'rebuild' }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      if (!controller.signal.aborted) {
        setRebuildStatus('색인을 다시 만들었습니다.');
        setCursor(undefined); setGeneration((value) => value + 1);
      }
    } catch (error) {
      if (!controller.signal.aborted) setRebuildStatus(error instanceof Error ? error.message : '색인을 갱신하지 못했습니다.');
    } finally {
      if (!controller.signal.aborted) setRebuilding(false);
    }
  }

  return <details open={open} onToggle={(event) => { setOpen(event.currentTarget.open); if (!event.currentTarget.open) clearSelection(); }}
    className="mb-4 rounded-2xl border border-outline-variant/25 bg-white p-3">
    <summary className={inDialog ? 'sr-only' : 'cursor-pointer text-xs font-bold'}>통합 로컬 검색</summary>
    <div className="mt-3 flex flex-wrap gap-2">
      <input ref={searchInput} aria-label="통합 로컬 검색어" type="search" value={query} maxLength={160}
        onChange={(event) => { clearSelection(); setResult(undefined); setCursor(undefined); setQuery(event.target.value); }}
        onCompositionStart={() => { clearSelection(); setComposing(true); }} onCompositionEnd={(event) => {
          setQuery(event.currentTarget.value); setComposing(false);
        }} placeholder="PDF 본문, 하이라이트, 대화, 메모 검색"
        className="min-w-52 flex-1 rounded-lg bg-surface-container-low px-3 py-2 text-xs" />
      <select aria-label="로컬 검색 자료 유형" value={kind} onChange={(event) => { clearSelection(); setResult(undefined); setCursor(undefined); setKind(event.target.value as LocalSearchKind | ''); }}
        className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs">
        <option value="">모든 자료 유형</option>
        {Object.entries(LOCAL_SEARCH_KINDS).filter(([value]) => value !== 'source').map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="button" disabled={!needle || composing} title={!needle ? '검색어를 입력해 주세요.' : composing ? '한글 입력을 완료해 주세요.' : '검색 결과 새로고침'} onClick={() => { clearSelection(); setCursor(undefined); setGeneration((value) => value + 1); }}
        className="rounded-lg bg-surface-container px-3 py-2 text-xs disabled:opacity-50">새로고침</button>
      <button type="button" onClick={() => {
        if (!rebuilding) { void rebuild(); return; }
        rebuildRequest.current?.abort();
        setRebuilding(false);
        setRebuildStatus('색인 재구성 요청을 중지했습니다.');
      }} className="rounded-lg bg-surface-container px-3 py-2 text-xs">{rebuilding ? '중지' : '색인 다시 만들기'}</button>
    </div>
    {rebuildStatus && <p role="status" className="mt-2 text-xs text-on-surface-variant">{rebuildStatus}</p>}
    {open && needle && !composing && !current && <p role="status" className="mt-2 text-xs text-on-surface-variant">색인 확인 및 검색 중…</p>}
    {(current?.error || openError) && <p role="alert" className="mt-2 text-xs text-error">{openError || current?.error}</p>}
    {current?.data && <>
      <p role="status" className="mt-2 text-[11px] text-on-surface-variant">
        {current.data.fallback && <span className="block">색인을 사용할 수 없어 저장된 메모만 검색했습니다.</span>}
        메모 {current.data.counts.note} · 위키 {current.data.counts.topic} · 초안 {current.data.counts.draft}
        {' · '}하이라이트 {current.data.counts.highlight} · 영역 {current.data.counts.region} · 대화 메시지 {current.data.counts.chat}
        {' · '}Research 문서 {current.data.counts.research} · 프로젝트 {current.data.counts.project} · 분석 {current.data.counts.report} · 본문 색인 PDF {current.data.counts.chunk}
        {' · '}Excel 행 {current.data.counts.excel}{` · 검색 결과 ${current.data.hits.length}건`}{current.data.truncated ? ' · 일부 표시' : ''}
      </p>
      {(current.data.failedSources > 0 || current.data.unavailableDocuments > 0 || current.data.unindexedDocuments > 0) && <p role="status" className="mt-1 text-[11px] text-on-surface-variant">
        본문 미색인 PDF {current.data.unindexedDocuments} · 파일 없음 {current.data.unavailableDocuments} · 읽지 못한 자료 묶음 {current.data.failedSources}
      </p>}
      <ul className="mt-2 max-h-64 space-y-1 overflow-auto">
        {current.data.hits.map((hit) => <li key={`${hit.kind}:${hit.id}`}>
          <button type="button" disabled={opening} onClick={() => void openHit(hit)}
            className="w-full rounded-lg px-3 py-2 text-left hover:bg-surface-container disabled:opacity-60">
            <span className="block text-xs font-bold">{hit.title}</span>
            <span className="block text-[11px] text-primary">{LOCAL_SEARCH_KINDS[hit.kind]} · {hit.provenance}{hit.location ? ` · ${hit.location}` : ''}</span>
            <span className="line-clamp-2 whitespace-pre-wrap text-xs text-on-surface-variant">{hit.excerpt}</span>
          </button>
        </li>)}
      </ul>
      {(cursor || current.data.nextCursor) && <div className="mt-2 flex flex-wrap gap-2">
        {cursor && <button type="button" className="rounded-lg bg-surface-container px-3 py-2 text-xs" onClick={() => { clearSelection(); setCursor(undefined); }}>첫 결과</button>}
        {current.data.nextCursor && <button type="button" className="rounded-lg bg-surface-container px-3 py-2 text-xs" onClick={() => { clearSelection(); setCursor(current.data?.nextCursor); }}>다음 결과</button>}
      </div>}
    </>}
  </details>;
}
