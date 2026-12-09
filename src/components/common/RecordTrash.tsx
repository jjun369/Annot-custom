'use client';

import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';

type Kind = 'note' | 'draft';
type TrashItem = { id: string; kind: Kind; title: string; trashedAt: string };

async function readRecordTrash(signal?: AbortSignal): Promise<TrashItem[]> {
  const response = await fetch('/api/record-trash', { cache: 'no-store', signal });
  const result = await response.json() as { items?: TrashItem[]; error?: string };
  if (!response.ok) throw new Error(result.error ?? '휴지통을 불러오지 못했습니다.');
  return result.items ?? [];
}

export async function updateRecordTrash(input: { id: string; kind: Kind; action: 'trash' | 'restore'; revision?: number }) {
  const response = await fetch('/api/record-trash', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (!response.ok) {
    const { error } = await response.json() as { error?: string };
    throw new Error(error ?? '휴지통 요청을 처리하지 못했습니다.');
  }
}

export function RecordTrashButton({ onRestore }: { onRestore: () => void | Promise<unknown> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<TrashItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function openTrash() {
    dialog.current?.showModal();
    setBusy(true);
    setError('');
    setItems([]);
    try {
      setItems(await readRecordTrash());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '휴지통을 불러오지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  async function restore(item: TrashItem) {
    setBusy(true);
    setError('');
    try {
      await updateRecordTrash({ id: item.id, kind: item.kind, action: 'restore' });
      setItems((current) => current.filter((entry) => entry.id !== item.id || entry.kind !== item.kind));
      await onRestore();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '복원하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" onClick={() => void openTrash()} className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant/25 px-2.5 py-1.5 text-xs font-semibold hover:bg-surface-container">
      <Trash2 size={14} />기록 휴지통
    </button>
    <dialog ref={dialog} aria-label="기록 휴지통" className="fixed inset-0 m-auto max-h-[70vh] w-[min(32rem,90vw)] overflow-auto rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-5 text-on-surface backdrop:bg-black/35">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-bold">기록 휴지통</h2>
        <button type="button" onClick={() => dialog.current?.close()} className="rounded-lg bg-surface-container px-3 py-1.5 text-xs font-semibold">닫기</button>
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-error">{error}</p>}
      {busy && !items.length && <p role="status" className="mt-3 text-sm">불러오는 중…</p>}
      {!busy && !error && !items.length && <p className="mt-3 text-sm text-on-surface-variant">휴지통이 비어 있습니다.</p>}
      <ul className="mt-3 divide-y divide-outline-variant/25">
        {items.map((item) => <li key={`${item.kind}:${item.id}`} className="flex items-center justify-between gap-3 py-2.5">
          <div className="min-w-0"><p className="truncate text-sm font-semibold">{item.title || '제목 없음'}</p><p className="text-xs text-on-surface-variant">{item.kind === 'note' ? '메모' : '정리 초안'} · {new Date(item.trashedAt).toLocaleDateString('ko-KR')}</p></div>
          <button type="button" disabled={busy} onClick={() => void restore(item)} className="shrink-0 rounded-lg bg-primary-container px-3 py-1.5 text-xs font-semibold text-primary disabled:opacity-50">복원</button>
        </li>)}
      </ul>
    </dialog>
  </>;
}

export function TrashedRecordNotice({ id, kind, onRestore }: { id: string; kind: Kind; onRestore: () => Promise<unknown> }) {
  const [item, setItem] = useState<TrashItem | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void readRecordTrash(controller.signal).then((items) => {
      if (!controller.signal.aborted) setItem(items.find((entry) => entry.id === id && entry.kind === kind) ?? null);
    }).catch(() => {
      if (!controller.signal.aborted) setError('휴지통에서 연결된 기록을 확인하지 못했습니다.');
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [id, kind]);

  async function restore() {
    setBusy(true);
    setError('');
    try {
      await updateRecordTrash({ id, kind, action: 'restore' });
      await onRestore();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '기록을 복원하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-3 text-xs">
    <p role="status">{error || (item ? `‘${item.title || '제목 없음'}’ 기록이 휴지통에 있습니다.` : busy ? '연결된 기록 확인 중…' : '연결된 기록을 현재 라이브러리에서 찾을 수 없습니다.')}</p>
    {item && <button type="button" disabled={busy} onClick={() => void restore()} className="rounded-lg bg-primary-container px-3 py-1.5 font-semibold text-primary disabled:opacity-50">복원해서 열기</button>}
  </div>;
}
