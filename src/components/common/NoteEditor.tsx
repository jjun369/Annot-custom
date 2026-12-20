'use client';

import { useEffect, useState } from 'react';
import { SourceDialog } from '@/components/sources/SourcesWorkspace';
import type { StudioSource } from '@/lib/sources-studio';

export function NoteEditor({ id, onClose, onSaved }: {
  id: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [source, setSource] = useState<StudioSource>();
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch('/api/sources-studio', { cache: 'no-store', signal: controller.signal });
      const data = await response.json() as { sources?: StudioSource[]; error?: string };
      const note = data.sources?.find((item) => item.id === 'knowledge:' + id);
      if (!response.ok || !note) throw new Error(data.error || '메모를 찾지 못했습니다.');
      if (!controller.signal.aborted) setSource(note);
    }
    void load().catch((reason) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '메모를 불러오지 못했습니다.');
    });
    return () => controller.abort();
  }, [id]);

  if (source) return <SourceDialog mode="edit" source={source} onClose={onClose} onUpdated={onSaved} />;
  return <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/35">
    <div role="dialog" aria-label="메모 수정" className="rounded-xl bg-surface-container-lowest p-5 text-sm">
      <p role={error ? 'alert' : 'status'}>{error || '메모를 불러오는 중…'}</p>
      <button type="button" onClick={onClose} className="mt-3 rounded-lg bg-surface-container px-3 py-2">닫기</button>
    </div>
  </div>;
}
