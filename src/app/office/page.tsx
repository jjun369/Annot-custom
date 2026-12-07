'use client';

import { Download, ExternalLink, FileSpreadsheet, FileUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppHeader } from '@/components/layout/AppHeader';
import type { OfficeDocument } from '@/lib/office-sources';
import type { OfficeSheetRow } from '@/lib/office-xlsx';

type Selection = { document: string; sheet?: string; row?: string; page?: number };
type WorkbookPreview = {
  document: OfficeDocument;
  sheets: Array<{ id: string; name: string; rowCount: number; headerRows: number[] }>;
  sheetId: string;
  selectedRow: number | null;
  rows: Array<Omit<OfficeSheetRow, 'text'>>;
  page: number;
  lastPage: number;
};

async function readResponse<T>(response: Response): Promise<T> {
  const payload = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? 'Office 자료를 불러오지 못했습니다.');
  return payload;
}

function officeQuery(selection: Selection) {
  const query = new URLSearchParams({ document: selection.document });
  if (selection.sheet) query.set('sheet', selection.sheet);
  if (selection.row) query.set('row', selection.row);
  if (selection.page) query.set('page', String(selection.page));
  return query.toString();
}

export default function OfficePage() {
  const [documents, setDocuments] = useState<OfficeDocument[] | null>(null);
  const [canOpen, setCanOpen] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [preview, setPreview] = useState<{ key: string; data: WorkbookPreview } | null>(null);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLElement>(null);
  const key = selection ? officeQuery(selection) : '';
  const current = preview?.key === key ? preview.data : null;

  useEffect(() => {
    const controller = new AbortController();
    const requested = new URLSearchParams(window.location.search);
    void fetch('/api/office', { signal: controller.signal }).then((response) => readResponse<{ documents: OfficeDocument[]; canOpenOriginal: boolean }>(response)).then((data) => {
      setDocuments(data.documents);
      setCanOpen(data.canOpenOriginal);
      const document = requested.get('document') ?? data.documents[0]?.documentId;
      if (document) setSelection({ document, sheet: requested.get('sheet') ?? undefined, row: requested.get('row') ?? undefined });
    }).catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void fetch(`/api/office?${key}`, { signal: controller.signal }).then((response) => readResponse<WorkbookPreview>(response))
      .then((data) => { if (!controller.signal.aborted) setPreview({ key, data }); })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [key]);

  useEffect(() => { if (current?.selectedRow) selectedRow.current?.scrollIntoView({ block: 'nearest' }); }, [current]);

  function select(next: Selection) {
    setError('');
    setSelection(next);
    window.history.replaceState(null, '', `/office?${officeQuery(next)}`);
  }

  async function register(file: File) {
    setImporting(true);
    setError('');
    try {
      const data = await readResponse<{ document: OfficeDocument }>(await fetch('/api/office', { method: 'POST', body: file,
        headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'X-PageDock-Workbook': encodeURIComponent(file.name.toWellFormed()) },
      }));
      setDocuments((existing) => [...(existing ?? []).filter((item) => item.documentId !== data.document.documentId), data.document]
        .sort((left, right) => left.title.localeCompare(right.title, 'ko')));
      select({ document: data.document.documentId });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Excel 자료 등록에 실패했습니다.');
    } finally {
      setImporting(false);
    }
  }

  async function openOriginal(documentId: string) {
    try {
      await readResponse(await fetch('/api/office', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'open', document: documentId }) }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Excel 원본을 열지 못했습니다.');
    }
  }

  return <div className="flex h-screen flex-col bg-surface-container-low text-on-surface">
    <AppHeader active="office" />
    <main className="mx-auto grid w-full max-w-6xl flex-1 gap-4 overflow-y-auto p-4 sm:grid-cols-[minmax(220px,1fr)_3fr]">
      <aside className="rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-3" aria-label="등록된 Excel 자료">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h1 className="flex-1 text-lg font-bold">Excel 자료</h1>
          <button type="button" onClick={() => input.current?.click()} disabled={importing}
            className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary disabled:opacity-60">
            <FileUp size={14} />{importing ? '등록 중…' : 'XLSX 등록'}</button>
          <input ref={input} hidden type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) void register(file);
            event.currentTarget.value = '';
          }} />
        </div>
        {documents?.length === 0 && <p className="p-2 text-xs leading-relaxed text-on-surface-variant">등록한 .xlsx 파일은 통합 로컬 검색에서 행 단위로 찾을 수 있어요.</p>}
        {documents?.map((item) => <button type="button" key={item.documentId} aria-pressed={selection?.document === item.documentId}
          onClick={() => select({ document: item.documentId })} className={`mb-1 flex w-full items-start gap-2 rounded-xl px-3 py-2 text-left ${selection?.document === item.documentId ? 'bg-primary-container text-on-primary-container' : 'hover:bg-surface-container'}`}>
          <FileSpreadsheet size={16} className="mt-0.5 shrink-0" />
          <span className="min-w-0"><span className="block break-words text-xs font-semibold">{item.name}</span><span className="text-[11px] opacity-80">시트 {item.sheetCount}개</span></span>
        </button>)}
      </aside>
      <section className="min-w-0 rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-4" aria-label="Excel 원문 미리보기">
        {error && <p role="alert" className="mb-3 rounded-xl bg-error-container p-3 text-sm text-on-error-container">{error}</p>}
        {!current && selection && !error && <p role="status" className="text-sm text-on-surface-variant">원본 통합 문서 확인 중…</p>}
        {current && <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0"><h2 className="break-words text-lg font-bold">{current.document.name}</h2>
              <p className="mt-1 text-xs text-on-surface-variant">파일 SHA-256 {current.document.sha256.slice(0, 12)} · 행 {current.selectedRow ?? '미선택'}</p></div>
            <div className="flex flex-wrap gap-2">
              {canOpen && <button type="button" onClick={() => void openOriginal(current.document.documentId)}
                className="flex items-center gap-1.5 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold"><ExternalLink size={14} />원본 열기</button>}
              <a href={`/api/office?${new URLSearchParams({ document: current.document.documentId, download: '1' })}`}
                className="flex items-center gap-1.5 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold"><Download size={14} />원본 다운로드</a>
            </div>
          </div>
          <label className="mb-4 flex w-fit flex-wrap items-center gap-2 text-xs font-semibold">시트
            <select value={current.sheetId} onChange={(event) => select({ document: current.document.documentId, sheet: event.target.value })}
              className="rounded-lg border border-outline-variant/30 bg-surface-container-low px-2 py-1.5">
              {current.sheets.map(({ id, name, rowCount }) => <option key={id} value={id}>{name} · {rowCount}행</option>)}
            </select>
          </label>
          {current.rows.length === 0 && <p className="text-sm text-on-surface-variant">이 시트에 표시할 데이터 행이 없습니다.</p>}
          {current.rows.map((item) => <article key={item.row} ref={item.row === current.selectedRow ? selectedRow : undefined}
            className={`mb-2 overflow-hidden rounded-xl border ${item.row === current.selectedRow ? 'border-primary' : 'border-outline-variant/25'}`}>
            <h3 className="bg-surface-container-low px-3 py-2 text-xs font-bold">{item.row}행 · {item.range}</h3>
            <dl className="divide-y divide-outline-variant/20 px-3">
              {item.cells.map((cell) => <div key={cell.reference} className="grid gap-2 py-2 text-xs sm:grid-cols-[minmax(120px,1fr)_2fr]">
                <dt className="min-w-0 break-words font-semibold">{cell.header} <span className="font-normal text-on-surface-variant">{cell.reference}</span></dt>
                {cell.formula !== null
                  ? <dd className="min-w-0 space-y-1 break-words"><p>수식 <code>{cell.formula ? `=${cell.formula}` : cell.formulaType ?? '본문 없음'}</code></p><p>캐시 값 {cell.cachedValue ?? '없음'}</p></dd>
                  : <dd className="min-w-0 whitespace-pre-wrap break-words">{cell.value}</dd>}
              </div>)}
            </dl>
          </article>)}
          {current.lastPage > 1 && <nav className="mt-3 flex items-center justify-between text-xs" aria-label="Excel 행 페이지">
            <button type="button" disabled={current.page <= 1} onClick={() => select({ document: current.document.documentId, sheet: current.sheetId, page: current.page - 1 })}
              className="rounded-lg bg-surface-container px-3 py-2 disabled:opacity-50">이전 행</button>
            <span>{current.page} / {current.lastPage}</span>
            <button type="button" disabled={current.page >= current.lastPage} onClick={() => select({ document: current.document.documentId, sheet: current.sheetId, page: current.page + 1 })}
              className="rounded-lg bg-surface-container px-3 py-2 disabled:opacity-50">다음 행</button>
          </nav>}
        </>}
      </section>
    </main>
  </div>;
}
