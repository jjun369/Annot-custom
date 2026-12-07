'use client';

import { useEffect, useRef, useState } from 'react';
import { AppHeader } from '@/components/layout/AppHeader';
import type { LibraryEvidenceScope, LibraryEvidenceSnapshot } from '@/lib/library-evidence-types';
import { LOCAL_SEARCH_KINDS, type LocalSearchResult, type LocalSearchHit } from '@/lib/local-search-types';
import type { Session } from '@/types';
import { EvidenceComparisonPanel } from './EvidenceComparisonPanel';

type Catalog = { sessions: Session[]; documents: Array<{ id: string; title: string; office?: boolean }>; projects: Array<{ id: string; title: string }> };
const field = 'rounded-lg border border-outline-variant/30 bg-white px-3 py-2 text-sm';
const button = 'rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold disabled:opacity-50';

async function request<T>(body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/library-evidence', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal } : { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '요청을 처리하지 못했습니다.');
  return data as T;
}

export default function LibraryEvidencePage() {
  const [catalog, setCatalog] = useState<Catalog>({ sessions: [], documents: [], projects: [] });
  const [showComparison, setShowComparison] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [mode, setMode] = useState<LibraryEvidenceScope['mode']>('selection');
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [projectId, setProjectId] = useState('');
  const [question, setQuestion] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<LocalSearchHit[]>([]);
  const [result, setResult] = useState<LocalSearchResult | null>(null);
  const [preview, setPreview] = useState<LibraryEvidenceSnapshot | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  const session = catalog.sessions.find((item) => item.id === sessionId);
  const scope = mode === 'library' ? { mode } : mode === 'project' ? { mode, projectId } : { mode, documentIds };
  const scopeReady = mode === 'library' || (mode === 'project' ? Boolean(projectId) : documentIds.length > 0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const fromReader = params.get('document');
    const highlightId = params.get('highlight');
    void request<Catalog>(undefined, controller.signal).then(async (data) => {
      if (controller.signal.aborted) return;
      setCatalog(data);
      setSessionId(data.sessions[0]?.id ?? '');
      if (fromReader && data.documents.some((item) => item.id === fromReader && !item.office)) {
        setMode('document'); setDocumentIds([fromReader]);
        if (highlightId) {
          const { hit } = await request<{ hit: LocalSearchHit }>({ action: 'reader-highlight', documentId: fromReader, highlightId }, controller.signal);
          if (!controller.signal.aborted) setSelected([hit]);
        }
      }
    }).catch((error: Error) => { if (!controller.signal.aborted) setMessage(error.message); });
    return () => { controller.abort(); pending.current?.abort(); };
  }, []);

  function invalidateScope() { setResult(null); setSelected([]); setPreview(null); setMessage(''); }
  function installSession(next: Session) {
    setCatalog((current) => ({ ...current, sessions: [next, ...current.sessions.filter((item) => item.id !== next.id)] }));
    setSessionId(next.id);
  }

  async function run(action: string, perform: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setMessage('');
    setBusy(action);
    try { await perform(controller.signal); }
    catch (error) { setMessage(controller.signal.aborted ? '요청을 취소했습니다.' : error instanceof Error ? error.message : '요청에 실패했습니다.'); }
    finally { pending.current = null; setBusy(''); }
  }

  const turn = { question, scope, refs: selected.map(({ kind, id, revision }) => ({ kind, id, revision })) };

  return <main className="min-h-screen bg-surface text-on-surface">
    <AppHeader active="library-evidence" />
    <nav aria-label="근거 작업" className="mx-auto flex max-w-6xl gap-2 px-5 pt-5">
      <button className={button} type="button" aria-pressed={!showComparison} onClick={() => setShowComparison(false)}>근거 대화</button>
      <button className={button} type="button" aria-pressed={showComparison} onClick={() => setShowComparison(true)}>문서 비교</button>
    </nav>
    {showComparison && <div className="mx-auto max-w-6xl px-5 py-6"><EvidenceComparisonPanel documents={catalog.documents} /></div>}
    <div className={showComparison ? 'hidden' : 'mx-auto grid max-w-6xl gap-5 px-5 py-6 md:grid-cols-2'}>
      <section className="space-y-4" aria-labelledby="evidence-heading">
        <h1 id="evidence-heading" className="text-xl font-bold">라이브러리 근거 대화</h1>
        <div className="flex gap-2">
          <select className={`${field} min-w-0 flex-1`} aria-label="저장된 라이브러리 대화" value={sessionId} disabled={Boolean(busy)} onChange={(event) => { setSessionId(event.target.value); setPreview(null); }}>
            <option value="">새 대화</option>{catalog.sessions.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          <button className={button} disabled={Boolean(busy)} onClick={() => void run('new', async (signal) => {
            installSession((await request<{ session: Session }>({ action: 'new' }, signal)).session); setPreview(null);
          })}>새 대화</button>
        </div>
        <fieldset disabled={Boolean(busy)} className="space-y-2">
          <legend className="mb-1 text-sm font-semibold">로컬 검색 범위</legend>
          <select className={`${field} w-full`} aria-label="검색 범위" value={mode} onChange={(event) => {
            setMode(event.target.value as typeof mode); setDocumentIds([]); setProjectId(''); invalidateScope();
          }}><option value="selection">선택 문서</option><option value="document">PDF 한 개</option><option value="project">프로젝트</option><option value="library">전체 라이브러리</option></select>
          {mode === 'project' && <select className={`${field} w-full`} aria-label="프로젝트" value={projectId} onChange={(event) => { setProjectId(event.target.value); invalidateScope(); }}>
            <option value="">프로젝트 선택</option>{catalog.projects.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>}
          {(mode === 'document' || mode === 'selection') && <select className={`${field} w-full`} multiple={mode === 'selection'} aria-label="검색할 문서"
            value={mode === 'selection' ? documentIds : documentIds[0] ?? ''} onChange={(event) => {
              setDocumentIds([...event.currentTarget.selectedOptions].map((option) => option.value).filter(Boolean).slice(0, 50)); invalidateScope();
            }}><option value="" disabled>문서 선택</option>{catalog.documents.filter((item) => mode === 'selection' || !item.office).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select>}
        </fieldset>
        <form className="flex gap-2" onSubmit={(event) => {
          event.preventDefault();
          void run('search', async (signal) => setResult(await request<LocalSearchResult>({ action: 'search', scope, query }, signal)));
        }}>
          <input className={`${field} min-w-0 flex-1`} aria-label="근거 검색어" maxLength={160} value={query} onChange={(event) => setQuery(event.target.value)} />
          <button className={button} disabled={!query.trim() || !scopeReady || Boolean(busy)}>근거 찾기</button>
        </form>
        {result && <><p className="text-xs text-on-surface-variant" role="status">검색 결과 {result.hits.length}건{result.truncated ? ' · 일부 표시' : ''}{result.unindexedDocuments > 0 ? ` · 본문 미색인 ${result.unindexedDocuments}개` : ''}{result.failedSources > 0 ? ` · 읽기 실패 ${result.failedSources}건` : ''}</p>
          <ul className="max-h-56 space-y-2 overflow-auto">{result.hits.map((hit) => {
            const key = `${hit.kind}:${hit.id}`;
            const checked = selected.some((item) => `${item.kind}:${item.id}` === key);
            return <li key={key} className="rounded-lg border border-outline-variant/25 p-2"><label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={checked} disabled={Boolean(busy) || !checked && selected.length === 8} onChange={() => {
                setSelected((current) => checked ? current.filter((item) => `${item.kind}:${item.id}` !== key) : [...current, hit]); setPreview(null);
              }} /><span><strong>{hit.title}</strong><span className="block text-xs">{LOCAL_SEARCH_KINDS[hit.kind]} · {hit.provenance} {hit.location}</span><span className="line-clamp-2 text-xs text-on-surface-variant">{hit.excerpt}</span></span>
            </label></li>;
          })}</ul></>}
        <div className="flex flex-wrap gap-2" aria-label="선택한 근거">{selected.map((hit) => <button key={`${hit.kind}:${hit.id}`} type="button" className={button} disabled={Boolean(busy)} onClick={() => {
          setSelected((current) => current.filter((item) => item.kind !== hit.kind || item.id !== hit.id)); setPreview(null);
        }}>{hit.title} ×</button>)}</div>
        <textarea className={`${field} w-full`} aria-label="Codex에 물을 질문" maxLength={4000} rows={3} value={question} disabled={Boolean(busy)} onChange={(event) => { setQuestion(event.target.value); setPreview(null); }} />
        <button className={button} disabled={!scopeReady || !selected.length || !question.trim() || Boolean(busy)} onClick={() => void run('preview', async (signal) => {
          setPreview((await request<{ snapshot: LibraryEvidenceSnapshot }>({ action: 'preview', ...turn }, signal)).snapshot);
        })}>외부 전송 미리보기</button>
        {preview && <section className="space-y-2 rounded-xl border border-primary/35 p-3" aria-label="외부 전송 미리보기">
          <h2 className="text-sm font-semibold">Codex에 보낼 근거 {preview.sources.length}건 · {preview.characters.toLocaleString()}자</h2>
          {preview.sources.map((source) => <blockquote key={source.reference} className="border-l-2 border-primary/40 pl-2 text-xs whitespace-pre-wrap"><strong>{source.reference} · {source.title} · {source.provenance}</strong><p>{source.quote}</p></blockquote>)}
          <button className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void run('send', async (signal) => {
            let id = sessionId;
            if (!id) {
              const created = (await request<{ session: Session }>({ action: 'new' }, signal)).session;
              installSession(created); id = created.id;
            }
            const data = await request<{ session: Session }>({ action: 'send', sessionId: id, hash: preview.hash, ...turn }, signal);
            installSession(data.session); setQuestion(''); setPreview(null);
          })}>이 근거로 Codex 요청 승인</button>
        </section>}
        {busy && <p role="status" className="text-xs">처리 중… <button type="button" className={button} onClick={() => pending.current?.abort()}>취소</button></p>}
        {message && <p role="status" className="text-sm text-on-surface-variant">{message}</p>}
      </section>
      <section className="space-y-3" aria-label="대화 기록">
        {session?.messages.map((item) => <article key={item.id} className="rounded-xl border border-outline-variant/25 bg-white p-3">
          <h2 className="mb-1 text-xs font-semibold">{item.role === 'user' ? '질문' : 'Codex 답변'}</h2><p className="whitespace-pre-wrap text-sm">{item.content}</p>
          {item.libraryCitations?.map((citation, index) => <blockquote key={`${citation.reference}:${index}`} className="mt-2 border-l-2 border-outline-variant pl-2 text-xs">
            {citation.verified ? '전송 근거와 인용 일치' : '검증되지 않은 인용'} · {citation.reference}<p>{citation.quote}</p>
            {citation.verified && <button className={button} disabled={Boolean(busy)} onClick={() => void run('open', async (signal) => {
              const { href } = await request<{ href: string }>({ action: 'open', sessionId, answerId: item.id, ...citation }, signal);
              if (/^\/(?!\/)/.test(href)) window.location.assign(href);
            })}>원본 열기</button>}
          </blockquote>)}
          {item.role === 'assistant' && <button className={`${button} mt-2`} disabled={Boolean(busy)} onClick={() => void run('inbox', async (signal) => {
            await request({ action: 'inbox', sessionId, answerId: item.id }, signal); setMessage('지식 노트 검토함에 저장했습니다.');
          })}>Knowledge 검토함에 저장</button>}
          {item.role === 'assistant' && <button className={`${button} ml-2 mt-2`} disabled={Boolean(busy)} onClick={() => void run('studio', async (signal) => {
            const { draftId } = await request<{ draftId: string }>({ action: 'studio', sessionId, answerId: item.id }, signal);
            window.location.assign(`/studio?draft=${encodeURIComponent(draftId)}`);
          })}>Studio 초안으로 저장</button>}
        </article>)}
      </section>
    </div>
  </main>;
}
