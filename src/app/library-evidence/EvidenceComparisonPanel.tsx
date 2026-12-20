'use client';

import { useEffect, useRef, useState } from 'react';
import { Link } from '@/navigation';
import { COMPARISON_CELL_LABELS, MAX_COMPARISON_DOCUMENTS, MAX_COMPARISON_TOPICS, type EvidenceComparison } from '@/lib/evidence-comparison-types';

const field = 'rounded-lg border border-outline-variant/30 bg-white px-3 py-2 text-sm';
const button = 'rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold disabled:opacity-50';

export function EvidenceComparisonPanel({ documents }: { documents: Array<{ id: string; title: string; office?: boolean }> }) {
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [comparison, setComparison] = useState<EvidenceComparison | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [draftId, setDraftId] = useState('');
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  const topics = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  useEffect(() => () => pending.current?.abort(), []);

  function clearResults() {
    setComparison(null);
    setSelected([]);
    setDraftId('');
    setMessage('');
  }

  async function submit(save: boolean) {
    if (pending.current || (save && !comparison)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage('');
    setDraftId('');
    if (!save) clearResults();
    try {
      const rows = comparison?.rows.filter((_, index) => selected.includes(index)) ?? [];
      const body = save && comparison ? { action: 'compare-studio', documentIds: comparison.documents.map(({ id }) => id),
        topics: rows.map(({ topic }) => topic), hashes: rows.map(({ hash }) => hash) }
        : { action: 'compare', documentIds, topics };
      const response = await fetch('/api/library-evidence', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (save) setDraftId(result.draftId);
      else setComparison(result);
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : '문서 비교를 완료하지 못했습니다.');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section aria-labelledby="comparison-heading" className="space-y-4 rounded-xl border border-outline-variant/30 p-4">
    <h1 id="comparison-heading" className="text-lg font-bold">문서 근거 비교</h1>
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
      <fieldset disabled={busy} className="space-y-2">
        <legend className="text-sm font-semibold">PDF·Excel 선택 · {documentIds.length}/{MAX_COMPARISON_DOCUMENTS}</legend>
        <div className="grid max-h-44 gap-2 overflow-y-auto rounded-lg border border-outline-variant/30 p-3 sm:grid-cols-2">
          {documents.map((document) => <label key={document.id} className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={documentIds.includes(document.id)}
              disabled={!documentIds.includes(document.id) && documentIds.length === MAX_COMPARISON_DOCUMENTS}
              onChange={(event) => {
                setDocumentIds((current) => event.target.checked ? [...current, document.id] : current.filter((id) => id !== document.id));
                clearResults();
              }} />
            <span>{document.title} <span className="text-xs text-on-surface-variant">· {document.office ? 'Excel' : 'PDF'}</span></span>
          </label>)}
          {!documents.length && <p className="text-sm text-on-surface-variant">비교할 PDF나 Excel을 라이브러리에 등록해 주세요.</p>}
        </div>
        <label className="block text-sm font-semibold">비교 항목 · 한 줄에 하나
          <textarea className={`${field} mt-1 block w-full font-normal`} value={input} rows={3} maxLength={966}
            placeholder={'납기\n위약금'} onChange={(event) => { setInput(event.target.value); clearResults(); }} />
        </label>
      </fieldset>
      <button className={button} disabled={busy || documentIds.length < 2 || !topics.length || topics.length > MAX_COMPARISON_TOPICS || topics.some((topic) => topic.length > 160)}>근거 비교</button>
      {busy && <span role="status" className="ml-2 text-xs">처리 중…</span>}
    </form>
    {comparison && <>
      <p className="text-xs text-on-surface-variant">각 칸은 해당 항목의 로컬 검색 결과에서 확인한 원문 발췌입니다.</p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead><tr><th scope="col" className="p-2">비교 항목</th>
            {comparison.documents.map((doc) => <th key={doc.id} scope="col" className="min-w-44 p-2">{doc.title}</th>)}</tr></thead>
          <tbody>{comparison.rows.map((row, index) => <tr key={index} className="border-t border-outline-variant/25 align-top">
            <th scope="row" className="p-2">
              <label className="flex items-start gap-2"><input type="checkbox" disabled={busy} checked={selected.includes(index)}
                onChange={(event) => {
                  setSelected((current) => event.target.checked ? [...current, index] : current.filter((item) => item !== index));
                  setDraftId('');
                }} />{row.topic}</label>
            </th>
            {row.cells.map((cell, cellIndex) => <td key={comparison.documents[cellIndex].id} className="min-w-44 p-2">
              {cell.state === 'found' ? <>
                <p className="whitespace-pre-wrap break-words">{cell.evidence.quote}</p>
                {cell.evidence.href && <a href={cell.evidence.href} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs font-semibold text-primary underline">원문 열기 {cell.evidence.location}</a>}
              </> : <span className="text-on-surface-variant">{COMPARISON_CELL_LABELS[cell.state]}</span>}
            </td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <button type="button" className={button} disabled={busy || !selected.length || Boolean(draftId)} onClick={() => void submit(true)}>선택한 행을 Studio 초안으로 저장</button>
    </>}
    {message && <p role="alert" className="text-sm text-error">{message}</p>}
    {draftId && <Link href={`/studio?draft=${encodeURIComponent(draftId)}`} className="inline-block text-sm font-semibold text-primary underline">저장된 Studio 초안 열기</Link>}
  </section>;
}
