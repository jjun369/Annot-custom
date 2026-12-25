'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, Folder, RefreshCw } from 'lucide-react';
import { FolderPicker } from './FolderNavigator';
import { folderPath } from './folder-tree';
import type { NoteFolder } from './folder-tree';

/** Optional destination for quick capture. Folders load only when requested. */
export function FolderDestination({ value, onChange, disabled }: {
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<NoteFolder[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true); setError(''); setFolders(null);
    try {
      const response = await fetch('/api/notes/folders', { cache: 'no-store' });
      const payload = await response.json() as { folders?: NoteFolder[]; error?: string; folderWarning?: string };
      if (payload.folderWarning) throw new Error(payload.folderWarning);
      if (!response.ok || !Array.isArray(payload.folders)) throw new Error(payload.error || '폴더를 불러오지 못했습니다.');
      setFolders(payload.folders);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '폴더를 불러오지 못했습니다.'); }
    finally { setLoading(false); }
  }

  function toggle() {
    setOpen(!open);
    if (!open && !loading) void load();
  }

  return <div className="min-w-0">
    <button type="button" onClick={toggle} disabled={disabled} aria-expanded={open}
      className="inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40">
      <Folder size={14} className="shrink-0 text-primary" />
      <span className="truncate">{value && folders ? folderPath(folders, value) || '폴더 확인 필요' : value ? '폴더 지정됨' : '폴더 지정'}</span>
      {open ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
    </button>
    {open && <div className="mt-1 rounded-lg border border-outline-variant/25 bg-surface-container-low p-2">
      {loading ? <p role="status" className="text-xs text-on-surface-variant">폴더를 불러오는 중…</p> : folders ? <>
        <div className="flex items-center gap-1"><div className="min-w-0 flex-1"><FolderPicker folders={folders} value={value} onChange={onChange} disabled={disabled} /></div>
          <button type="button" onClick={() => void load()} disabled={disabled} aria-label="폴더 새로고침" title="폴더 새로고침" className="shrink-0 rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container"><RefreshCw size={13} /></button></div>
        {!folders.length && <p className="mt-1 text-[11px] text-on-surface-variant">노트 화면에서 폴더를 만들 수 있습니다.</p>}
      </> : <p role="alert" className="text-xs text-error">{error} <button type="button" onClick={() => void load()} className="font-bold underline">다시 시도</button></p>}
    </div>}
  </div>;
}
