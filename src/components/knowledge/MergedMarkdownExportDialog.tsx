'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, CheckSquare, Download, Eye, Loader2, X } from 'lucide-react';
import type { KnowledgeNote, KnowledgeTopic } from '@/lib/knowledge-store';

type Preview = {
  markdown: string;
  previewHash: string;
  noteCount: number;
  sensitiveExcludedCount: number;
  filterExcludedCount: number;
};

type ExportRequest = {
  mode: 'merged-preview' | 'merged';
  noteIds: string[];
  tagFilters: string[];
  topicIds: string[];
};

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || '요청을 처리하지 못했습니다.');
  return body;
}

function parseTags(value: string): string[] {
  return [...new Set(value.split(',').map((tag) => tag.trim()).filter(Boolean))];
}

export function MergedMarkdownExportDialog({
  notes,
  topics,
  onClose,
  onSaved,
}: {
  notes: KnowledgeNote[];
  topics: KnowledgeTopic[];
  onClose: () => void;
  onSaved: (result: { fileName: string; noteCount: number; sensitiveExcludedCount: number }) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [tagText, setTagText] = useState('');
  const [topicIds, setTopicIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tagFilters = parseTags(tagText);
  const visibleNotes = useMemo(() => notes
    .filter((note) => !note.trashedAt)
    .filter((note) => !search.trim() || `${note.title} ${note.sourceName}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .slice(0, 120), [notes, search]);

  function invalidatePreview(): void {
    setPreview(null);
    setError('');
  }

  function request(mode: ExportRequest['mode']): ExportRequest {
    return { mode, noteIds: selectedIds, tagFilters, topicIds };
  }

  function toggleNote(id: string): void {
    invalidatePreview();
    setSelectedIds((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : current.length < 500 ? [...current, id] : current);
  }

  async function createPreview(): Promise<void> {
    if (!selectedIds.length) {
      setError('병합할 메모를 하나 이상 선택하세요.');
      return;
    }
    if (tagFilters.length > 40) {
      setError('태그는 40개까지 선택할 수 있습니다.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await responseJson<Preview>(await fetch('/api/knowledge/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request('merged-preview')),
      }));
      setPreview(result);
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : '미리 보기를 만들지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  async function saveMarkdown(): Promise<void> {
    if (!preview || !preview.noteCount) return;
    setBusy(true);
    setError('');
    try {
      if (!window.pageDockDesktop) throw new Error('Markdown 저장은 설치형 PageDock에서 사용할 수 있습니다.');
      const destination = await window.pageDockDesktop.selectDirectory();
      if (!destination) return;
      const result = await responseJson<{ fileName: string; noteCount: number; sensitiveExcludedCount: number }>(await fetch('/api/knowledge/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request('merged'), destination, expectedPreviewHash: preview.previewHash }),
      }));
      onSaved(result);
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : 'Markdown 파일을 저장하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  const visibleSelected = visibleNotes.filter((note) => selectedIds.includes(note.id)).length;

  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-3" role="presentation">
    <section role="dialog" aria-modal="true" aria-labelledby="merged-export-title" className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-outline-variant/30 bg-white shadow-2xl">
      <header className="flex items-start justify-between border-b border-outline-variant/20 px-5 py-4">
        <div><h2 id="merged-export-title" className="text-base font-bold">선택 메모 병합 내보내기</h2>
          <p className="mt-1 text-xs text-on-surface-variant">선택한 메모를 하나의 Markdown 파일로 묶습니다. 현재 저장된 편집본을 미리 봅니다.</p></div>
        <button type="button" onClick={onClose} aria-label="닫기" className="rounded-lg p-2 hover:bg-surface-container"><X size={16} /></button>
      </header>

      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section className="min-h-64 rounded-xl border border-outline-variant/25 p-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold">원본 메모 선택</h3>
            <button type="button" disabled={busy} onClick={() => {
              invalidatePreview();
              setSelectedIds((current) => {
                const merged = [...new Set([...current, ...visibleNotes.map((note) => note.id)])];
                return merged.slice(0, 500);
              });
            }} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold text-primary hover:bg-primary-container disabled:opacity-40"><CheckSquare size={12} />보이는 항목 선택</button>
          </div>
          <input value={search} disabled={busy} onChange={(event) => { invalidatePreview(); setSearch(event.target.value); }} placeholder="제목에서 찾기" aria-label="메모 제목 검색" className="mb-2 w-full rounded-lg bg-surface-container-low px-3 py-2 text-xs outline-none disabled:opacity-50" />
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {visibleNotes.map((note) => <label key={note.id} className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-2 hover:bg-surface-container-low">
              <input type="checkbox" checked={selectedIds.includes(note.id)} disabled={busy} onChange={() => toggleNote(note.id)} className="mt-0.5 accent-primary" />
              <span className="min-w-0"><span className="block truncate text-xs font-semibold">{note.title || '제목 없는 메모'}</span><span className="mt-0.5 block text-[10px] text-outline">{new Date(note.createdAt).toLocaleDateString('ko-KR')}</span></span>
            </label>)}
            {!visibleNotes.length && <p className="p-3 text-xs text-outline">표시할 메모가 없습니다.</p>}
          </div>
          <p className="mt-2 text-[10px] text-on-surface-variant">선택 {selectedIds.length}개 · 현재 표시 {visibleSelected}개 · 한 번에 최대 500개</p>

          <label className="mt-4 block text-[10px] font-semibold text-on-surface-variant">태그 필터 <span className="font-normal">쉼표로 구분, 선택한 태그 중 하나와 일치</span>
            <input value={tagText} disabled={busy} onChange={(event) => { invalidatePreview(); setTagText(event.target.value); }} placeholder="예: 재료, 공정" className="mt-1 w-full rounded-lg bg-surface-container-low px-3 py-2 text-xs outline-none disabled:opacity-50" />
          </label>
          <label className="mt-3 block text-[10px] font-semibold text-on-surface-variant">주제 필터 <span className="font-normal">선택한 주제에 연결된 메모만 포함</span>
            <select multiple value={topicIds} disabled={busy} onChange={(event) => { invalidatePreview(); setTopicIds(Array.from(event.currentTarget.selectedOptions, (option) => option.value)); }} className="mt-1 h-24 w-full rounded-lg border border-outline-variant/25 bg-white px-2 py-1 text-xs disabled:opacity-50">
              {topics.map((topic) => <option key={topic.id} value={topic.id}>{topic.title}</option>)}
            </select>
            <span className="mt-1 block font-normal">주제를 선택하지 않으면 선택한 메모 전체에 적용합니다.</span>
          </label>
        </section>

        <section className="flex min-h-64 flex-col rounded-xl border border-outline-variant/25 p-3">
          <div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-xs font-bold">Markdown 미리 보기</h3>
            <button type="button" onClick={() => void createPreview()} disabled={busy || !selectedIds.length} className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-on-primary disabled:opacity-40">{busy ? <Loader2 size={13} className="animate-spin" /> : <Eye size={13} />}미리 보기 새로고침</button>
          </div>
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-amber-300/70 bg-amber-50 p-2 text-[10px] leading-4 text-amber-950"><AlertTriangle size={14} className="mt-0.5 shrink-0" /><p>민감, 기밀, 대외비, 보안, 비밀, sensitive, confidential, secret, restricted, private, internal 태그가 붙은 메모는 제외됩니다. 저장한 파일은 PageDock이 업로드하지 않습니다. 직접 업로드하기 전에 본문에 기밀 정보, 내부 경로·식별자, 인증 정보가 남았는지 확인하세요.</p></div>
          {preview ? <>
            <p className="mb-2 text-[10px] text-on-surface-variant">포함 {preview.noteCount}개 · 민감 태그 제외 {preview.sensitiveExcludedCount}개 · 필터 제외 {preview.filterExcludedCount}개</p>
            <textarea readOnly value={preview.markdown} aria-label="병합 Markdown 미리 보기" className="min-h-52 flex-1 resize-y rounded-lg bg-surface-container-low p-3 font-mono text-[11px] leading-5 outline-none" />
          </> : <div className="flex flex-1 items-center justify-center rounded-lg bg-surface-container-low p-6 text-center text-xs text-on-surface-variant">원본 메모와 필터를 선택한 뒤 미리 보기를 만드세요.</div>}
          {error && <p role="alert" className="mt-2 text-xs font-medium text-error">{error}</p>}
        </section>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-outline-variant/20 px-5 py-3">
        <p className="text-[10px] text-on-surface-variant">Markdown 구조와 본문은 유지하고, 노트 ID와 원본 파일 경로는 내보내기 헤더에 넣지 않습니다.</p>
        <div className="flex gap-2"><button type="button" onClick={onClose} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs font-semibold">닫기</button>
          <button type="button" onClick={() => void saveMarkdown()} disabled={busy || !preview?.noteCount} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary disabled:opacity-40">{busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}Markdown 저장</button></div>
      </footer>
    </section>
  </div>;
}
