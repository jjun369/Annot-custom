'use client';

import { ExternalLink, FilePlus2, FolderOpen, Link2, LoaderCircle, Pencil, Plus, Search, X } from 'lucide-react';
import { Link } from '@/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AppHeader } from '@/components/layout/AppHeader';
import { ConceptSynthesisDialog } from '@/components/sources/ConceptSynthesisDialog';
import { buildKnowledgeSourceReaderUrl } from '@/lib/knowledge-retrieval';
import { sourceOriginForDisplay } from '@/lib/record-display';
import { shouldCloseStudioEscape, SOURCE_KINDS } from '@/lib/sources-studio-shared';
import { NoteRecordActions } from '@/components/common/NoteRecordActions';
import { RecordTrashButton, TrashedRecordNotice } from '@/components/common/RecordTrash';
import { KnowledgeNoteText } from '@/components/knowledge/KnowledgeNoteMarkdown';
import { FolderDestination } from '@/components/notes/FolderDestination';
import { recordDisplayTitle } from '@/lib/knowledge-markdown';
import type { StudioSource, StudioSourceKind } from '@/lib/sources-studio';
import type { TreeNode } from '@/types';

type SourcePayload = { sources: StudioSource[]; warnings: string[] };
type ComposeKind = 'memo' | 'clip' | 'edit' | null;

const KIND_LABELS: Record<StudioSourceKind, string> = {
  memo: '개인 메모', paper: '논문·학회', official_article: '공식·기술 자료', web_clip: '웹 클립', patent: '특허',
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : '요청을 처리하지 못했습니다.');
  return body;
}

export function SourceDialog({
  mode, source, onClose, onCreated, onUpdated,
}: {
  mode: Exclude<ComposeKind, null>;
  source?: StudioSource;
  onClose: () => void;
  onCreated?: (source: StudioSource) => void;
  onUpdated: (source: StudioSource) => void;
}) {
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(busy);
  const closeRef = useRef(onClose);
  const [title, setTitle] = useState(source?.title ?? '');
  const [url, setUrl] = useState(source?.url ?? '');
  const [kind, setKind] = useState<StudioSourceKind>(source?.kind ?? (mode === 'clip' ? 'web_clip' : 'memo'));
  const [tags, setTags] = useState(source?.tags.join(', ') ?? '');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [text, setText] = useState(mode === 'edit' && source?.ownsText ? source.text : '');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<Array<{ title?: string; text: string; savedAt: string }>>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (mode !== 'edit' || !source?.ownsText) return;
    let cancelled = false;
    void fetch(`/api/sources-studio?history=${encodeURIComponent(source.id)}`, { cache: 'no-store' })
      .then(readJson)
      .then((body) => {
        if (!cancelled && Array.isArray(body.textRevisions)) setHistory(body.textRevisions as typeof history);
      })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : '수정 이력을 불러오지 못했습니다.'); });
    return () => { cancelled = true; };
  }, [mode, source?.id, source?.ownsText]);

  const requestClose = () => {
    if (busy) return;
    const dirty = mode === 'edit' && source && (title !== source.title || (source.ownsText && text !== source.text)
      || kind !== source.kind || url !== (source.url ?? '') || tags !== source.tags.join(', '));
    if (!dirty || window.confirm('저장하지 않은 수정이 있습니다. 닫을까요?')) onClose();
  };
  useEffect(() => { busyRef.current = busy; closeRef.current = requestClose; });

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (shouldCloseStudioEscape(event) && !busyRef.current) closeRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      returnFocusRef.current?.focus();
    };
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const tagList = tags.split(',').map((tag) => tag.trim()).filter(Boolean);
      if (mode === 'memo' || mode === 'clip') {
        const response = await fetch('/api/sources-studio', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: mode, title, url, kind, text, tags: tagList, folderId }),
        });
        const body = await readJson(response);
        onCreated?.(body.source as StudioSource);
      } else if (source) {
        const response = await fetch('/api/sources-studio', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'source', id: source.id, expectedUpdatedAt: source.updatedAt, title, url, kind, tags: tagList, ...(source.ownsText ? { text } : {}) }),
        });
        const body = await readJson(response);
        onUpdated(body.source as StudioSource);
      }
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '저장하지 못했습니다.');
      setBusy(false);
    }
  };

  const heading = mode === 'memo' ? '새 개인 메모' : mode === 'clip' ? '클립 추가' : source?.ownsText ? '메모 수정' : '자료 정보 수정';
  const original = source?.originalText ?? '';
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/35 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) requestClose(); }}>
      <form role="dialog" aria-modal="true" aria-labelledby="source-dialog-title" onSubmit={submit} className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-outline-variant/30 bg-surface-container-lowest p-5 shadow-ambient">
        <div className="flex items-start justify-between gap-4">
          <div><p className="text-[10px] font-bold uppercase tracking-[.14em] text-primary">자료함</p><h2 id="source-dialog-title" className="mt-1 text-lg font-bold text-on-surface">{heading}</h2></div>
          <button type="button" onClick={requestClose} disabled={busy} className="rounded-lg p-2 text-on-surface-variant hover:bg-surface-container" aria-label="닫기"><X size={17} /></button>
        </div>
        <label className="mt-4 block text-xs font-semibold text-on-surface">제목
          <input ref={titleRef} required maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 w-full rounded-lg border border-outline-variant/30 bg-surface-container-low px-3 py-2.5 outline-none focus:border-primary" />
        </label>
        {mode !== 'memo' && <label className="mt-3 block text-xs font-semibold text-on-surface">원문 URL · 선택
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://…" inputMode="url" className="mt-1 w-full rounded-lg border border-outline-variant/30 bg-surface-container-low px-3 py-2.5 outline-none focus:border-primary" />
        </label>}
        <label className="mt-3 block text-xs font-semibold text-on-surface">자료 분류
          <select value={kind} onChange={(event) => setKind(event.target.value as StudioSourceKind)} className="mt-1 w-full rounded-lg border border-outline-variant/30 bg-surface-container-low px-3 py-2.5">
            {SOURCE_KINDS.map((value) => <option key={value} value={value}>{KIND_LABELS[value]}</option>)}
          </select>
          {mode !== 'edit' && <span className="mt-1 block text-[10px] font-normal text-on-surface-variant">필요할 때만 바꾸세요. 기본값은 {mode === 'clip' ? '웹 클립' : '개인 메모'}입니다.</span>}
        </label>
        <label className="mt-3 block text-xs font-semibold text-on-surface">태그 · 쉼표로 구분
          <input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="예: 센서, 공정 윈도우" className="mt-1 w-full rounded-lg border border-outline-variant/30 bg-surface-container-low px-3 py-2.5 outline-none focus:border-primary" />
        </label>
        {mode !== 'edit' && <label className="mt-3 block text-xs font-semibold text-on-surface">붙여 넣은 원문
          <textarea required maxLength={200_000} value={text} onChange={(event) => setText(event.target.value)} rows={9} className="mt-1 w-full resize-y rounded-lg border border-outline-variant/30 bg-surface-container-low px-3 py-2.5 font-normal leading-6 outline-none focus:border-primary" placeholder="PDF 없이도 저장할 수 있습니다. 웹페이지는 직접 복사한 텍스트만 붙여 넣습니다." />
        </label>}
        {mode !== 'edit' && <div className="mt-3"><FolderDestination value={folderId} onChange={setFolderId} disabled={busy} /></div>}
        {mode === 'edit' && source && <>
          {source.ownsText ? <>
          <label className="mt-3 block text-xs font-semibold text-on-surface">본문
            <textarea required maxLength={200_000} value={text} onChange={(event) => setText(event.target.value)} rows={9} className="mt-1 w-full resize-y rounded-lg border border-outline-variant/30 bg-surface-container-low px-3 py-2.5 font-normal leading-6 outline-none focus:border-primary" />
            <span className="mt-1 block text-[10px] font-normal text-on-surface-variant">모은 자료와 지식 노트에 함께 반영됩니다. 이전 글은 수정 이력에서 복원할 수 있습니다.</span>
          </label>
          {original && <button type="button" onClick={() => { setText(original); setNotice('원문을 편집란에 불러왔습니다. 저장을 눌러 적용하세요.'); }} className="mt-2 rounded-lg border border-outline-variant/25 px-3 py-2 text-xs font-semibold hover:bg-surface-container">원문으로 되돌리기</button>}
          {history.length > 0 && <fieldset className="mt-4 rounded-xl border border-outline-variant/25 p-3"><legend className="px-1 text-xs font-semibold">이전 수정본</legend><div className="max-h-40 space-y-1 overflow-auto">{[...history].reverse().map((revision, index) => <button key={`${revision.savedAt}-${index}`} type="button" onClick={() => { setText(revision.text); if (revision.title) setTitle(revision.title); setNotice('이전 수정본을 불러왔습니다. 저장을 눌러 복원하세요.'); }} className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-container">{new Date(revision.savedAt).toLocaleString()} · {revision.title || '본문 수정본'} · {revision.text.slice(0, 48)}</button>)}</div></fieldset>}
          </> : <div className="mt-3 rounded-xl bg-surface-container-low p-3 text-xs leading-5 text-on-surface-variant">원문은 기존 {source.origin === 'research' ? '리서치 자료' : '지식 메모'}에 보관됩니다. 여기서는 제목·분류·태그만 바꾸며 원문은 그대로 둡니다.{original ? <span className="mt-2 block max-h-32 overflow-auto whitespace-pre-wrap text-[11px]">{original.slice(0, 1200)}</span> : null}</div>}
        </>}
        {notice && <p role="status" className="mt-3 rounded-lg bg-primary-container/50 px-3 py-2 text-xs text-primary">{notice}</p>}
        {error && <p role="alert" className="mt-3 rounded-lg bg-error-container px-3 py-2 text-xs text-on-error-container">{error}</p>}
        <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={requestClose} disabled={busy} className="rounded-lg px-3 py-2 text-xs font-semibold text-on-surface-variant hover:bg-surface-container">취소</button><button type="submit" disabled={busy} className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-bold text-on-primary disabled:opacity-50">{busy && <LoaderCircle size={14} className="animate-spin" />}{busy ? '저장 중…' : '저장'}</button></div>
      </form>
    </div>
  );
}

export function SourcesWorkspace() {
  const [sources, setSources] = useState<StudioSource[]>([]);
  const [root, setRoot] = useState<TreeNode | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [duplicateId,setDuplicateId] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<StudioSourceKind | 'all'>('all');
  const [tagFilter, setTagFilter] = useState('');
  const [dialog, setDialog] = useState<ComposeKind>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [synthesisOpen, setSynthesisOpen] = useState(false);
  const [savedId, setSavedId] = useState('');
  const [loadError, setLoadError] = useState('');
  const importRef = useRef<HTMLDivElement>(null);
  const initialSourceRead = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const [response, treeResponse] = await Promise.all([
        fetch('/api/sources-studio', { cache: 'no-store' }),
        fetch('/api/workspace/tree', { cache: 'no-store' }).catch(() => null),
      ]);
      const body = await readJson(response);
      if (treeResponse?.ok) setRoot(await treeResponse.json() as TreeNode);
      const data = body as unknown as SourcePayload;
      setSources(data.sources ?? []);
      setWarnings(data.warnings ?? []);
      const requested = initialSourceRead.current ? null : new URLSearchParams(window.location.search).get('source');
      initialSourceRead.current = true;
      setSelectedId((previous) => {
        const preferred = requested ?? previous;
        if (preferred.startsWith('knowledge:')) return preferred;
        return (data.sources ?? []).some((source) => source.id === preferred) ? preferred : data.sources?.[0]?.id ?? '';
      });
      setLoadError('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '자료를 불러오지 못했습니다.');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);
  useEffect(() => {
    const onPointer = (event: MouseEvent) => { if (!importRef.current?.contains(event.target as Node)) setImportOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (shouldCloseStudioEscape(event)) setImportOpen(false); };
    window.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onPointer); window.removeEventListener('keydown', onKey); };
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().normalize('NFKC').toLowerCase();
    return sources.filter((source) => {
      if (kindFilter !== 'all' && source.kind !== kindFilter) return false;
      if (tagFilter && !source.tags.includes(tagFilter)) return false;
      if (!needle) return true;
      return `${source.title}\n${source.text}\n${source.tags.join(' ')}\n${source.originLabel}`.normalize('NFKC').toLowerCase().includes(needle);
    });
  }, [sources, query, kindFilter, tagFilter]);
  const linkedNoteId = selectedId.startsWith('knowledge:') && !sources.some((source) => source.id === selectedId) ? selectedId.slice('knowledge:'.length) : '';
  const selected = filtered.find((source) => source.id === selectedId) ?? (linkedNoteId ? null : filtered[0]) ?? null;
  const tags = useMemo(() => [...new Set(sources.flatMap((source) => source.tags))].sort((a, b) => a.localeCompare(b, 'ko')), [sources]);

  const newSource = (source: StudioSource) => {
    setDuplicateId(source.duplicate ? source.id : '');
    setQuery('');
    setKindFilter('all');
    setTagFilter('');
    setSources((current) => [source, ...current.filter((item) => item.id !== source.id)]);
    setSelectedId(source.id);
  };
  const openOriginal = (source: StudioSource): { href: string; external: boolean } | null => {
    const target = source.readerTargets?.[0]
      ?? (source.documentId ? { documentId: source.documentId, page: 1 } : null);
    const readerHref = target && root ? buildKnowledgeSourceReaderUrl(root, target) : null;
    if (readerHref) return { href: readerHref, external: false };
    if (source.url) return { href: source.url, external: true };
    if (source.origin === 'wiki') return { href: `/knowledge?topic=${encodeURIComponent(source.recordId)}`, external: false };
    if (source.origin === 'research') return { href: '/research', external: false };
    return null;
  };
  const originalTarget = selected ? openOriginal(selected) : null;
  const selectedOriginLabel = selected?.kind === 'memo' && selected.originLabel === `Sources 개인 메모 · ${selected.title}`
    ? '내 기록'
    : selected?.originLabel ? sourceOriginForDisplay(selected.originLabel) : undefined;

  return <div className="flex h-dvh min-h-[620px] flex-col bg-surface">
    <AppHeader active="sources" actions={<div className="flex items-center gap-1.5">
      <div ref={importRef} className="relative"><button type="button" onClick={() => setImportOpen((value) => !value)} aria-expanded={importOpen} className="flex h-9 items-center gap-1.5 rounded-lg border border-outline-variant/25 px-3 text-xs font-semibold text-on-surface-variant hover:bg-surface-container"><FolderOpen size={14} />가져오기</button>
        {importOpen && <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-1 shadow-ambient"><Link href="/" onClick={() => setImportOpen(false)} className="block rounded-lg px-3 py-2 text-xs hover:bg-surface-container">라이브러리 파일·PDF 추가</Link><Link href="/research" onClick={() => setImportOpen(false)} className="block rounded-lg px-3 py-2 text-xs hover:bg-surface-container">리서치 자료·프로젝트 찾기</Link><Link href="/knowledge" onClick={() => setImportOpen(false)} className="block rounded-lg px-3 py-2 text-xs hover:bg-surface-container">지식 메모·이미지·폴더 가져오기</Link></div>}
      </div>
      <button type="button" onClick={() => setDialog('clip')} className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container"><Link2 size={14} />클립 추가</button>
      <button type="button" onClick={() => setSynthesisOpen(true)} aria-label="기록을 바탕으로 개념 초안 만들기" title="선택한 기록을 확인한 뒤 개인 초안으로 정리합니다" className="flex h-9 items-center gap-1.5 rounded-lg border border-primary/25 px-2.5 text-xs font-semibold text-primary hover:bg-primary-container/40"><Search size={14} />개념 초안 만들기</button>
      <button type="button" onClick={() => setDialog('memo')} className="flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-on-primary"><Plus size={14} />새 메모</button>
    </div>} />
    <div className="mx-auto flex w-full max-w-[1600px] flex-1 min-h-0 flex-col px-3 py-3 sm:px-5">
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(150px,32%)_minmax(0,1fr)] gap-3 md:grid-cols-[clamp(230px,25vw,340px)_minmax(0,1fr)] md:grid-rows-1">
        <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-lowest" aria-label="자료 목록">
          <div className="flex items-center justify-between px-3 pt-2"><h2 className="text-sm font-bold">모은 자료</h2><RecordTrashButton onRestore={refresh} /></div>
          <label className="flex items-center gap-2 border-b border-outline-variant/15 px-3 py-2.5"><Search size={15} className="text-outline" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="제목·본문·태그 검색" aria-label="자료 검색" className="min-w-0 flex-1 bg-transparent text-xs outline-none" /><span className="text-[10px] text-outline">{filtered.length}</span></label>
          <div className="grid grid-cols-2 gap-1 p-2">
        <label className="flex items-center gap-2 rounded-lg border border-outline-variant/20 bg-surface-container-lowest px-2.5 py-2 text-[10px] font-semibold text-on-surface-variant">유형
          <select value={kindFilter} onChange={(event) => setKindFilter(event.target.value as StudioSourceKind | 'all')} aria-label="자료 유형 필터" className="min-w-0 flex-1 bg-transparent text-xs outline-none">
            <option value="all">전체</option>{SOURCE_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 rounded-lg border border-outline-variant/20 bg-surface-container-lowest px-2.5 py-2 text-[10px] font-semibold text-on-surface-variant">태그
          <select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)} aria-label="자료 태그 필터" className="min-w-0 flex-1 bg-transparent text-xs outline-none">
            <option value="">전체</option>{tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>
        </label>
          </div>
          {loadError ? <div className="m-3 rounded-lg bg-error-container p-3 text-xs text-on-error-container" role="alert">{loadError}<button type="button" onClick={() => void refresh()} className="ml-2 underline">다시 시도</button></div> : null}
          {warnings.map((warning) => <p key={warning} className="border-b border-outline-variant/15 bg-tertiary-container/40 px-3 py-2 text-[10px] text-on-surface-variant">{warning}</p>)}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {filtered.map((source) => <button key={source.id} type="button" aria-pressed={source.id === selected?.id} onClick={() => { setSavedId(''); setSelectedId(source.id); }} className={`mb-1 block w-full rounded-lg border px-3 py-2 text-left ${source.id === selected?.id ? 'border-primary/25 bg-primary-container/70' : 'border-transparent hover:bg-surface-container-low'}`}>
              <span className="block truncate text-[13px] font-semibold text-on-surface" title={recordDisplayTitle(source.title)}>{recordDisplayTitle(source.title)}</span>
              <span className="mt-0.5 block truncate text-[11px] text-on-surface-variant" title={[KIND_LABELS[source.kind], ...source.tags.map((tag) => '#' + tag)].join(' · ')}>{[KIND_LABELS[source.kind], ...source.tags.slice(0, 2).map((tag) => '#' + tag)].join(' · ')}</span>
            </button>)}
            {!filtered.length && !loadError && <div className="p-6 text-center"><FilePlus2 size={22} className="mx-auto text-outline" /><p className="mt-2 text-xs font-semibold text-on-surface">{sources.length ? '검색 결과가 없습니다.' : '아직 자료가 없습니다.'}</p><p className="mt-1 text-[10px] leading-4 text-on-surface-variant">PDF 없이 개인 메모를 저장하거나 웹에서 직접 복사한 텍스트를 클립으로 붙여 넣으세요.</p><button type="button" onClick={() => setDialog('memo')} className="mt-3 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-on-primary">+ 새 메모</button></div>}
          </div>
        </section>
        <section className="min-h-0 overflow-y-auto rounded-xl border border-outline-variant/20 bg-surface-container-lowest p-4 sm:p-6" aria-label="자료 상세">
          {selected ? <>
            <div className="mx-auto max-w-[78ch]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0"><p className="text-[11px] font-semibold text-primary">{KIND_LABELS[selected.kind]}{selectedOriginLabel ? ` · ${selectedOriginLabel}` : ''}</p><h1 className="mt-1 break-words text-xl font-bold text-on-surface">{recordDisplayTitle(selected.title)}</h1></div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  {originalTarget && <a href={originalTarget.href} target={originalTarget.external ? '_blank' : undefined} rel={originalTarget.external ? 'noreferrer' : undefined} className="flex h-8 items-center gap-1.5 rounded-lg border border-outline-variant/25 px-2.5 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container"><ExternalLink size={13} />원문 열기</a>}
                  <Link href={`/studio?source=${encodeURIComponent(selected.id)}`} className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-[10px] font-bold text-on-primary"><Pencil size={13} />초안에 쓰기</Link>
                  <button type="button" onClick={() => { setSavedId(''); setDialog('edit'); }} className="flex h-8 items-center gap-1.5 rounded-lg border border-outline-variant/25 px-2.5 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container"><Pencil size={13} />편집</button>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-1.5">{selected.tags.map((tag) => <button key={tag} type="button" onClick={() => setTagFilter(tag)} className="rounded-full bg-surface-container px-2.5 py-1 text-[10px] text-on-surface-variant">#{tag}</button>)}</div>
              {selected.url && <a href={selected.url} target="_blank" rel="noreferrer" className="mt-3 inline-flex max-w-full items-center gap-1 break-all text-[11px] text-primary hover:underline"><ExternalLink size={12} />{selected.url}</a>}
              {selected.ownsText && selected.text !== selected.originalText && <p className="mt-4 rounded-lg bg-tertiary-container/50 px-3 py-2 text-[10px] leading-4 text-on-surface-variant">아래는 사용자가 편집한 버전입니다. 캡처 당시 원문은 별도 탭에 보존되어 있습니다.</p>}
              {selected.origin === 'knowledge' && !selected.id.startsWith('pending:') && <>
                <Link href={`/knowledge?note=${encodeURIComponent(selected.recordId)}`} className="mt-3 inline-block text-xs font-semibold text-primary underline">지식 노트에서 보기</Link>
                <NoteRecordActions key={selected.id} id={selected.recordId} onTrash={refresh} />
              </>}
              {duplicateId === selected.id && <p role="status" className="mt-2 text-xs">이미 저장된 자료입니다. 기존 편집본을 유지했습니다. <Link className="text-primary underline" href={'/knowledge?note='+encodeURIComponent(selected.recordId)}>열기</Link></p>}
              {savedId === selected.id && <p role="status" className="mt-2 text-xs text-primary">수정 내용을 저장했습니다.</p>}
              <SourceText key={`${selected.id}-${selected.updatedAt}`} text={selected.text} original={selected.originalText} ownsText={selected.ownsText} />
            </div>
          </> : linkedNoteId && !loadError ? <TrashedRecordNotice key={linkedNoteId} id={linkedNoteId} kind="note" onRestore={refresh} />
            : <div className="flex h-full flex-col items-center justify-center text-center text-on-surface-variant"><FolderOpen size={28} /><p className="mt-2 text-sm font-semibold">자료를 선택해 주세요</p><p className="mt-1 text-xs">새 메모는 PDF 없이도 만들 수 있습니다.</p></div>}
        </section>
      </div>
    </div>
    {dialog && <SourceDialog key={`${dialog}-${selected?.id ?? 'new'}`} mode={dialog} source={dialog === 'edit' ? selected ?? undefined : undefined} onClose={() => setDialog(null)} onCreated={(source) => { newSource(source); void refresh(); }} onUpdated={(source) => { setSavedId(source.id); setQuery(''); setKindFilter('all'); setTagFilter(''); setSources((items) => items.map((item) => item.id === source.id ? source : item)); setSelectedId(source.id); }} />}
    <ConceptSynthesisDialog open={synthesisOpen} root={root} onClose={() => setSynthesisOpen(false)} />
  </div>;
}

function SourceText({ text, original, ownsText }: { text: string; original: string; ownsText: boolean }) {
  const [showOriginal, setShowOriginal] = useState(false);
  const displayed = ownsText && showOriginal ? original : text;
  return <>
    {ownsText && text !== original && <div className="mt-4 flex gap-1" role="tablist" aria-label="자료 본문 종류">
      <button type="button" role="tab" aria-selected={!showOriginal} onClick={() => setShowOriginal(false)} className={`rounded-lg px-3 py-1.5 text-[10px] font-semibold ${!showOriginal ? 'bg-primary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container'}`}>편집본</button>
      <button type="button" role="tab" aria-selected={showOriginal} onClick={() => setShowOriginal(true)} className={`rounded-lg px-3 py-1.5 text-[10px] font-semibold ${showOriginal ? 'bg-primary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container'}`}>캡처 원문</button>
    </div>}
    <article className="selectable-text mt-4 min-h-24 rounded-xl bg-surface-container-low p-3.5"><KnowledgeNoteText key={String(showOriginal)} text={displayed || '저장된 본문이 없습니다.'} /></article>
  </>;
}
