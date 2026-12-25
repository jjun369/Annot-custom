'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, GitBranch, Inbox, Layers3, MoreHorizontal, Pencil, Plus, Trash2, MoveRight, X } from 'lucide-react';
import { folderAncestors, folderChildren, folderDescendantIds, folderNoteCounts, folderPath, folderRows, sameFolderName } from './folder-tree';
import type { FolderAction, FolderSelection, NoteFolder } from './folder-tree';

type ActionHandler = (action: FolderAction) => Promise<void> | void;

export type FolderNavigatorProps = {
  folders: NoteFolder[];
  noteFolderIds: Array<string | null>;
  selectedFolderId: FolderSelection;
  onSelect: (id: FolderSelection) => void;
  onAction: ActionHandler;
  onOpenMap: () => void;
};

export type FolderPickerProps = {
  folders: NoteFolder[];
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
};

const control = 'rounded-lg text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40';
const primaryButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40';
const quietButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant/35 px-3 py-2 text-xs font-semibold text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40';

/** Compact native control suitable for capture and note editing dialogs. */
export function FolderPicker({ folders, value, onChange, disabled }: FolderPickerProps) {
  const rows = useMemo(() => folderRows(folders), [folders]);
  const missing = value !== null && !folders.some((folder) => folder.id === value);
  return <label className="flex min-w-0 items-center gap-2 text-xs font-semibold text-on-surface-variant">
    <Folder size={15} className="shrink-0 text-primary" aria-hidden="true" />
    <span className="shrink-0">저장 폴더</span>
    <select aria-label="저장 폴더" value={value ?? ''} disabled={disabled} onChange={(event) => onChange(event.target.value || null)}
      className="min-w-0 flex-1 rounded-lg border border-outline-variant/35 bg-surface-container-lowest px-2 py-1.5 text-xs font-medium text-on-surface focus-visible:outline-2 focus-visible:outline-primary">
      <option value="">미분류</option>
      {missing && <option value={value!} disabled>폴더 확인 필요</option>}
      {rows.map(({ folder }) => <option key={folder.id} value={folder.id}>{folderPath(folders, folder.id)}</option>)}
    </select>
  </label>;
}

type DialogState = { kind: 'create'; parentId: string | null } | { kind: 'rename' | 'move' | 'delete'; folder: NoteFolder };

function useFolderDialog(folders: NoteFolder[], onAction: ActionHandler) {
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const composing = useRef(false);
  const previousFocus = useRef<HTMLElement | null>(null);

  function open(next: DialogState) {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setName(next.kind === 'rename' ? next.folder.name : '');
    setParentId(next.kind === 'move' ? next.folder.parentId : next.kind === 'create' ? next.parentId : null);
    setError('');
    composing.current = false;
    setDialog(next);
  }
  function close() {
    if (busy) return;
    setDialog(null);
    const target = previousFocus.current;
    requestAnimationFrame(() => { if (target?.isConnected) target.focus(); });
  }
  async function submit() {
    if (!dialog || busy || composing.current) return;
    const trimmed = name.trim();
    let action: FolderAction;
    if (dialog.kind === 'create' || dialog.kind === 'rename') {
      if (!trimmed) { setError('폴더 이름을 입력해 주세요.'); return; }
      if (Array.from(trimmed.normalize('NFC')).length > 80) { setError('폴더 이름은 80자까지 입력할 수 있습니다.'); return; }
      if (dialog.kind === 'create' && dialog.parentId && folderAncestors(folders, dialog.parentId).length >= 8) {
        setError('폴더는 8단계까지 만들 수 있습니다. 상위 위치를 선택해 주세요.'); return;
      }
      const parent = dialog.kind === 'create' ? dialog.parentId : dialog.folder.parentId;
      if (folders.some((folder) => folder.parentId === parent && (dialog.kind !== 'rename' || folder.id !== dialog.folder.id) && sameFolderName(folder.name, trimmed))) {
        setError('같은 위치에 같은 이름의 폴더가 있습니다.'); return;
      }
      action = dialog.kind === 'create' ? { action: 'create', name: trimmed, parentId: dialog.parentId } : { action: 'rename', id: dialog.folder.id, name: trimmed };
    } else if (dialog.kind === 'move') {
      if (parentId === dialog.folder.parentId) { close(); return; }
      if (parentId !== null && folderDescendantIds(folders, dialog.folder.id).has(parentId)) { setError('자기 자신이나 하위 폴더로 이동할 수 없습니다.'); return; }
      if (folders.some((folder) => folder.id !== dialog.folder.id && folder.parentId === parentId && sameFolderName(folder.name, dialog.folder.name))) {
        setError('이동할 위치에 같은 이름의 폴더가 있습니다.'); return;
      }
      action = { action: 'move', id: dialog.folder.id, parentId };
    } else {
      const parent = dialog.folder.parentId;
      const promoted = folders.filter((folder) => folder.parentId === dialog.folder.id);
      if (promoted.some((child) => folders.some((folder) => folder.id !== dialog.folder.id && folder.parentId === parent && sameFolderName(folder.name, child.name)))) {
        setError('상위 위치에 같은 이름의 폴더가 있습니다. 하위 폴더 이름을 먼저 바꿔 주세요.'); return;
      }
      action = { action: 'delete', id: dialog.folder.id };
    }
    setBusy(true); setError('');
    try {
      await onAction(action);
      setDialog(null);
      const target = previousFocus.current;
      requestAnimationFrame(() => { if (target?.isConnected) target.focus(); });
    } catch (cause) { setError(cause instanceof Error ? cause.message : '폴더를 변경하지 못했습니다. 다시 시도해 주세요.'); }
    finally { setBusy(false); }
  }
  return { dialog, open, close, submit, name, setName, parentId, setParentId, error, busy, setComposing: (value: boolean) => { composing.current = value; } };
}

type DialogController = ReturnType<typeof useFolderDialog>;

function FolderDialog({ controller, folders }: { controller: DialogController; folders: NoteFolder[] }) {
  const { dialog, close, submit, name, setName, parentId, setParentId, error, busy, setComposing } = controller;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (dialog && ref.current && !ref.current.open) ref.current.showModal(); }, [dialog]);
  if (!dialog) return null;
  const title = dialog.kind === 'create' ? '폴더 만들기' : dialog.kind === 'rename' ? '폴더 이름 변경' : dialog.kind === 'move' ? '폴더 이동' : '폴더 삭제';
  const excluded = dialog.kind === 'move' ? folderDescendantIds(folders, dialog.folder.id) : new Set<string>();
  const destination = dialog.kind === 'create' ? dialog.parentId : dialog.kind === 'delete' ? dialog.folder.parentId : null;
  return <dialog ref={ref} aria-label={title} onCancel={(event) => { event.preventDefault(); event.stopPropagation(); close(); }}
    className="m-auto w-[min(420px,calc(100vw-2rem))] rounded-2xl border border-outline-variant/35 bg-surface-container-lowest p-5 text-on-surface shadow-xl backdrop:bg-black/40">
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="flex items-start justify-between gap-3"><h2 className="text-base font-bold">{title}</h2>
        <button type="button" aria-label="닫기" onClick={close} disabled={busy} className={`${control} p-1.5`}><X size={16} /></button></div>
      {(dialog.kind === 'create' || dialog.kind === 'delete') && <p className="mt-2 break-words text-xs leading-5 text-on-surface-variant">{dialog.kind === 'create' ? '만들 위치' : '상위 위치'}: {destination ? folderPath(folders, destination) || '전체 폴더' : '전체 폴더'}</p>}
      {(dialog.kind === 'create' || dialog.kind === 'rename') && <label className="mt-4 block text-xs font-semibold">폴더 이름
        <input autoFocus value={name} maxLength={160} onChange={(event) => setName(event.target.value)}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          className="mt-1.5 w-full rounded-lg border border-outline-variant/40 bg-surface px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary" />
      </label>}
      {dialog.kind === 'move' && <label className="mt-4 block text-xs font-semibold">이동할 위치
        <select value={parentId ?? ''} onChange={(event) => setParentId(event.target.value || null)}
          className="mt-1.5 w-full rounded-lg border border-outline-variant/40 bg-surface px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary">
          <option value="">전체 폴더</option>
          {folderRows(folders).filter(({ folder }) => !excluded.has(folder.id)).map(({ folder }) => <option key={folder.id} value={folder.id}>{folderPath(folders, folder.id)}</option>)}
        </select>
      </label>}
      {dialog.kind === 'delete' && <p className="mt-3 break-words rounded-lg bg-error-container/50 p-3 text-xs leading-5 text-on-surface"><strong>{dialog.folder.name}</strong> 폴더를 삭제합니다. 안의 노트와 하위 폴더는 상위 위치로 옮겨집니다.</p>}
      {error && <p role="alert" className="mt-3 text-xs text-error">{error}</p>}
      <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={close} disabled={busy} className={quietButton}>취소</button>
        <button type="submit" disabled={busy} className={dialog.kind === 'delete' ? 'rounded-lg bg-error px-3 py-2 text-xs font-bold text-on-error disabled:opacity-40' : primaryButton}>{busy ? '처리 중…' : dialog.kind === 'create' ? '만들기' : dialog.kind === 'delete' ? '폴더 삭제' : '저장'}</button></div>
    </form>
  </dialog>;
}

function FolderMenu({ folder, open }: { folder: NoteFolder; open: (state: DialogState) => void }) {
  const [shown, setShown] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const actions = [
    { kind: 'create' as const, label: '하위 폴더 만들기', Icon: FolderPlus },
    { kind: 'rename' as const, label: '이름 변경', Icon: Pencil },
    { kind: 'move' as const, label: '폴더 이동', Icon: MoveRight },
    { kind: 'delete' as const, label: '폴더 삭제', Icon: Trash2 },
  ];
  return <>
    <button ref={triggerRef} type="button" aria-label={`${folder.name} 폴더 작업`} aria-expanded={shown} onClick={() => setShown(!shown)} className={`${control} shrink-0 p-1.5`}><MoreHorizontal size={15} /></button>
    {shown && <div className="col-span-full ml-5 flex flex-wrap gap-1 rounded-lg bg-surface-container-low p-1.5">
      {actions.map(({ kind, label, Icon }) => <button type="button" key={kind} onClick={() => { setShown(false); triggerRef.current?.focus(); open(kind === 'create' ? { kind, parentId: folder.id } : { kind, folder }); }}
        className={`${control} inline-flex items-center gap-1 px-1.5 py-1 text-[10px] ${kind === 'delete' ? 'text-error' : ''}`}><Icon size={12} />{label}</button>)}
    </div>}
  </>;
}

export function FolderNavigator({ folders, noteFolderIds, selectedFolderId, onSelect, onAction, onOpenMap }: FolderNavigatorProps) {
  const children = useMemo(() => folderChildren(folders), [folders]);
  const counts = useMemo(() => folderNoteCounts(folders, noteFolderIds), [folders, noteFolderIds]);
  const [expansion, setExpansion] = useState<{ selection: FolderSelection; ids: Set<string> }>(() => ({ selection: selectedFolderId, ids: new Set((children.get(null) ?? []).map((folder) => folder.id)) }));
  const controller = useFolderDialog(folders, onAction);
  const expanded = useMemo(() => {
    if (expansion.selection === selectedFolderId || !selectedFolderId || selectedFolderId === 'all') return expansion.ids;
    return new Set([...expansion.ids, ...folderAncestors(folders, selectedFolderId).slice(0, -1).map((folder) => folder.id)]);
  }, [expansion, selectedFolderId, folders]);
  const rows = useMemo(() => folderRows(folders, expanded), [folders, expanded]);
  function toggle(id: string) { const next = new Set(expanded); if (next.has(id)) next.delete(id); else next.add(id); setExpansion({ selection: selectedFolderId, ids: next }); }
  function selectRow(id: FolderSelection) { onSelect(id); }
  const special = (id: FolderSelection, label: string, count: number, Icon: typeof Folder) => <button type="button" onClick={() => selectRow(id)} aria-current={selectedFolderId === id ? 'page' : undefined}
    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold focus-visible:outline-2 focus-visible:outline-primary ${selectedFolderId === id ? 'bg-primary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container-low'}`}>
    <Icon size={15} className="shrink-0" /><span className="min-w-0 flex-1">{label}</span><span className="text-[10px] tabular-nums">{count}</span>
  </button>;
  return <section aria-label="폴더 탐색" className="border-b border-outline-variant/25 px-3 py-2.5">
    <div className="mb-1.5 flex items-center gap-1"><h2 className="flex-1 text-[11px] font-bold text-on-surface-variant">폴더 탐색</h2>
      <button type="button" onClick={onOpenMap} title="폴더 지도" aria-label="폴더 지도" className={`${control} inline-flex items-center gap-1 px-1.5 py-1 text-[10px] font-semibold`}><GitBranch size={15} />지도</button>
      <button type="button" onClick={() => controller.open({ kind: 'create', parentId: null })} title="폴더 만들기" aria-label="폴더 만들기" className={`${control} p-1.5`}><FolderPlus size={15} /></button>
    </div>
    <nav aria-label="노트 폴더" className="max-h-64 space-y-0.5 overflow-y-auto overscroll-contain pr-0.5">
      {special('all', '전체 노트', noteFolderIds.length, Layers3)}
      {special(null, '미분류', counts.get(null) ?? 0, Inbox)}
      {rows.map(({ folder, depth }) => {
        const hasChildren = Boolean(children.get(folder.id)?.length);
        const selected = selectedFolderId === folder.id;
        return <div key={folder.id} className="grid min-w-0 grid-cols-[1fr_auto] items-center" style={{ paddingLeft: Math.min(depth, 8) * 10 }}>
          <div className={`flex min-w-0 items-center rounded-lg ${selected ? 'bg-primary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container-low'}`}>
            {hasChildren ? <button type="button" aria-label={`${folder.name} ${expanded.has(folder.id) ? '접기' : '펼치기'}`} aria-expanded={expanded.has(folder.id)} onClick={() => toggle(folder.id)} className={`${control} shrink-0 p-1`}>
              {expanded.has(folder.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button> : <span className="w-[22px] shrink-0" />}
            <button type="button" onClick={() => selectRow(folder.id)} aria-current={selected ? 'page' : undefined} title={folderPath(folders, folder.id)}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1.5 pr-1 text-left text-xs font-semibold focus-visible:outline-2 focus-visible:outline-primary">
              {selected ? <FolderOpen size={15} className="shrink-0" /> : <Folder size={15} className="shrink-0" />}
              <span className="min-w-0 flex-1 truncate">{folder.name}</span><span className="shrink-0 text-[10px] tabular-nums">{counts.get(folder.id) ?? 0}</span>
            </button>
          </div>
          <FolderMenu folder={folder} open={controller.open} />
        </div>;
      })}
      {folders.length === 0 && <p className="px-2 py-2 text-[11px] leading-5 text-on-surface-variant">폴더를 만들어 노트를 주제별로 묶어 보세요.</p>}
    </nav>
    <FolderDialog controller={controller} folders={folders} />
  </section>;
}

export type FolderMapNote = { id: string; title: string; folderId: string | null };
export type FolderMapProps = Omit<FolderNavigatorProps, 'onOpenMap'> & {
  onNewNote: (folderId: string | null) => void;
  notes?: FolderMapNote[];
  onOpenNote?: (id: string) => void;
  onClose?: () => void;
};

/** A focused branch view keeps even deep trees readable without a sprawling canvas. */
export function FolderMap({ folders, noteFolderIds, selectedFolderId, onSelect, onAction, onNewNote, notes = [], onOpenNote, onClose }: FolderMapProps) {
  const children = useMemo(() => folderChildren(folders), [folders]);
  const counts = useMemo(() => folderNoteCounts(folders, noteFolderIds), [folders, noteFolderIds]);
  const current = folders.find((folder) => folder.id === selectedFolderId);
  const root = !current;
  const unfiled = selectedFolderId === null;
  const branch = unfiled ? [] : children.get(current?.id ?? null) ?? [];
  const ancestors = current ? folderAncestors(folders, current.id) : [];
  const knownIds = useMemo(() => new Set(folders.map((folder) => folder.id)), [folders]);
  const branchIds = current ? folderDescendantIds(folders, current.id) : null;
  const branchNotes = notes.filter((note) => current ? note.folderId !== null && Boolean(branchIds?.has(note.folderId)) : unfiled ? note.folderId === null || !knownIds.has(note.folderId) : true);
  const controller = useFolderDialog(folders, onAction);
  return <section aria-label="폴더 지도" className="min-w-0 rounded-2xl border border-outline-variant/30 bg-surface-container-lowest p-4 md:p-5">
    <div className="flex items-start justify-between gap-3"><div><h2 className="flex items-center gap-2 text-base font-bold"><GitBranch size={17} className="text-primary" />폴더 지도</h2>
      <p className="mt-1 text-xs leading-5 text-on-surface-variant">주제의 연결을 살펴보고 원하는 위치로 이동하세요.</p></div>
      {onClose && <button type="button" aria-label="폴더 지도 닫기" onClick={onClose} className={`${control} p-1.5`}><X size={16} /></button>}
    </div>
    <nav aria-label="폴더 경로" className="mt-4 flex flex-wrap items-center gap-1 text-xs text-on-surface-variant">
      <button type="button" onClick={() => onSelect('all')} className={`${control} px-2 py-1`}>전체 폴더</button>
      {ancestors.map((folder) => <span key={folder.id} className="flex min-w-0 items-center gap-1"><ChevronRight size={13} className="shrink-0" />
        <button type="button" onClick={() => onSelect(folder.id)} className={`${control} max-w-48 truncate px-2 py-1`}>{folder.name}</button></span>)}
      {unfiled && <span className="flex items-center gap-1"><ChevronRight size={13} />미분류</span>}
    </nav>
    <div className="mt-4 rounded-xl border border-primary/30 bg-primary-container/45 p-3">
      <div className="flex flex-wrap items-center gap-2"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-container text-primary">{unfiled ? <Inbox size={17} /> : root ? <Layers3 size={17} /> : <FolderOpen size={17} />}</span>
        <div className="min-w-0 flex-1"><h3 className="break-words text-sm font-bold">{current?.name ?? (unfiled ? '미분류' : '전체 폴더')}</h3>
          <p className="text-[11px] text-on-surface-variant">노트 {unfiled ? counts.get(null) ?? 0 : current ? counts.get(current.id) ?? 0 : noteFolderIds.length}개{current && ' · 하위 폴더 포함'}</p></div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => onNewNote(current?.id ?? null)} className={primaryButton}><Plus size={14} />노트 작성</button>
        {!unfiled && <button type="button" onClick={() => controller.open({ kind: 'create', parentId: current?.id ?? null })} className={quietButton}><FolderPlus size={14} />하위 폴더</button>}
      </div>
    </div>
    {branch.length > 0 ? <div className="relative ml-4 grid gap-2 border-l border-primary/35 pb-1 pl-5 pt-4 xl:grid-cols-2">
      {branch.map((folder) => {
        const subfolders = children.get(folder.id) ?? [];
        return <div key={folder.id} className="relative min-w-0">
          <span aria-hidden="true" className="absolute -left-5 top-5 w-5 border-t border-primary/35" />
          <div className="rounded-xl border border-outline-variant/30 bg-surface p-2.5">
            <button type="button" onClick={() => onSelect(folder.id)} className="flex w-full items-center gap-2 rounded-lg text-left hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
              <Folder size={16} className="shrink-0 text-primary" /><span className="min-w-0 flex-1 break-words text-xs font-bold">{folder.name}</span>
              <span className="shrink-0 text-[11px] text-on-surface-variant">{counts.get(folder.id) ?? 0}개</span><ChevronRight size={14} className="shrink-0 text-outline" />
            </button>
            {subfolders.length > 0 && <div className="ml-2 mt-2 flex flex-wrap gap-1 border-l border-primary/30 pl-3">
              {subfolders.slice(0, 4).map((child) => <button key={child.id} type="button" onClick={() => onSelect(child.id)} title={folderPath(folders, child.id)}
                className="max-w-full break-words rounded-md border border-outline-variant/25 bg-surface-container-low px-2 py-1 text-left text-[11px] text-on-surface-variant hover:border-primary/40 hover:text-primary">{child.name}</button>)}
              {subfolders.length > 4 && <button type="button" onClick={() => onSelect(folder.id)} className="rounded-md px-2 py-1 text-[11px] font-semibold text-primary">+{subfolders.length - 4}개</button>}
            </div>}
          </div>
        </div>;
      })}
    </div> : <p className="mt-4 rounded-xl border border-dashed border-outline-variant/40 p-3 text-xs leading-5 text-on-surface-variant">{unfiled ? '폴더를 지정하지 않은 노트가 여기에 모입니다.' : '하위 폴더가 없습니다. 필요하면 폴더를 추가하세요.'}</p>}
    {root && !unfiled && <button type="button" onClick={() => onSelect(null)} className={`${quietButton} mt-3`}><Inbox size={14} />미분류 · {counts.get(null) ?? 0}</button>}
    {onOpenNote && <section aria-label="폴더 노트 미리보기" className="mt-5 border-t border-outline-variant/25 pt-3">
      <div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-xs font-bold">{root && !unfiled ? '전체 노트 미리보기' : '이 위치의 노트'} · {branchNotes.length}개</h3>
        {(branchNotes.length > 5 || onClose) && <button type="button" onClick={() => { onSelect(selectedFolderId); onClose?.(); }} className={`${control} px-2 py-1 text-[11px] font-semibold`}>목록 보기 <ChevronRight size={12} className="inline" /></button>}
      </div>
      {branchNotes.length ? <ul className="space-y-1">{branchNotes.slice(0, 5).map((note) => <li key={note.id}>
        <button type="button" onClick={() => onOpenNote(note.id)} className="w-full truncate rounded-lg bg-surface px-3 py-2 text-left text-xs font-medium text-on-surface hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-primary">{note.title || '제목 없는 노트'}</button>
      </li>)}</ul> : <p className="text-xs text-on-surface-variant">이 위치에 노트가 없습니다.</p>}
    </section>}
    <FolderDialog controller={controller} folders={folders} />
  </section>;
}
