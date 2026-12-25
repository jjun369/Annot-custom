'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from '@/navigation';
import { Image } from '@/navigation';
import { AlertTriangle, ArrowDown, Check, Clock3, FilePlus2, FileText, FolderInput, History, ListChecks, Loader2, Pin, Plus, Search, X } from 'lucide-react';
import { MemoTools } from './MemoTools';
import { AppHeader } from '@/components/layout/AppHeader';
import { KnowledgeNoteMarkdown } from '@/components/knowledge/KnowledgeNoteMarkdown';
import { LocalSearch } from '@/components/knowledge/LocalSearch';
import type { LocalSearchHit } from '@/lib/local-search-types';
import type { StudioSource } from '@/lib/sources-studio';
import { folderAncestors, folderPath, type NoteFolder, type FolderAction } from './folder-tree';
import { FolderMap, FolderNavigator, FolderPicker } from './FolderNavigator';
import { itemsInFolder, savedNoteFolder } from './note-folder-view';

type NoteKind = 'memo' | 'topic' | 'draft';
type NoteItem = { id: string; kind: NoteKind; title: string; updatedAt: string; tags: string[]; folderId?: string | null };
type RecoveryItem = { id: string; noteId: string; title: string; text: string; tags: string[]; updatedAt: string; expectedUpdatedAt: string; folderId?: string | null };
type NoteDetail = {
  source: StudioSource;
  note: { id: string; folderId?: string | null; attachments?: Array<{ id: string; mime: string }> };
  history: Array<{ title?: string; text: string; savedAt: string }>;
  topics: Array<{ id: string; title: string }>;
};
type EditorDraft = { noteId: string; expectedUpdatedAt: string; sessionId: string; title: string; text: string; tagsText: string; folderId: string | null; revision: number };
type ReadScope = 'recent' | 'pinned' | 'all';

const EMPTY_DRAFT: EditorDraft = { noteId: '', expectedUpdatedAt: '', sessionId: '', title: '', text: '', tagsText: '', folderId: null, revision: 0 };
const KIND_LABELS: Record<NoteKind, string> = { memo: '노트', topic: '주제별 정리', draft: '작성 중인 글' };

function uuid() { return crypto.randomUUID(); }
function formatDate(value: string) { return new Date(value).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }); }
function tagsToText(tags: string[]) { return tags.join(', '); }
function parseTags(value: string) { return [...new Set(value.split(',').map((tag) => tag.trim()).filter(Boolean))]; }
function composing(event: { isComposing?: boolean; keyCode?: number }) { return Boolean(event.isComposing || event.keyCode === 229); }

async function json<T>(response: Response): Promise<T> {
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw Object.assign(new Error(value.error || '요청을 처리하지 못했습니다.'), { status: response.status });
  return value;
}

function NotesDialog({ title, onClose, children, wide = false, hideHeader = false }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; hideHeader?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
    className={`m-auto max-h-[90vh] w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-outline-variant/30 bg-surface-container-lowest p-4 text-on-surface shadow-xl backdrop:bg-black/40 ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
    {!hideHeader && <div className="mb-3 flex items-center justify-between gap-3"><h2 className="text-base font-bold">{title}</h2>
      <button type="button" onClick={onClose} aria-label="닫기" className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container"><X size={16} /></button></div>}
    {children}
  </dialog>;
}

export function NotesWorkspace() {
  const router = useRouter();
  const [scope, setScope] = useState('');
  const [items, setItems] = useState<NoteItem[]>([]);
  const [folders, setFolders] = useState<NoteFolder[]>([]);
  const [folderWarning, setFolderWarning] = useState('');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null | undefined>(undefined);
  const [folderBusy, setFolderBusy] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [moveIds, setMoveIds] = useState<string[] | null>(null);
  const [importDialog, setImportDialog] = useState(false);
  const [importFolderId, setImportFolderId] = useState<string | null>(null);
  const [retryFiles, setRetryFiles] = useState<File[] | null>(null);
  const [retryFolderId, setRetryFolderId] = useState<string | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [moveFolderId, setMoveFolderId] = useState<string | null>(null);
  const [moveError, setMoveError] = useState('');
  const [recoveries, setRecoveries] = useState<RecoveryItem[]>([]);
  const [scopeMode, setScopeMode] = useState<ReadScope>('recent');
  const [kindFilter, setKindFilter] = useState<NoteKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [draft, setDraftState] = useState<EditorDraft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveState, setSaveState] = useState<'saved' | 'unsaved' | 'saving' | 'temporary' | 'error'>('saved');
  const [saveMessage, setSaveMessage] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchContext, setSearchContext] = useState<LocalSearchHit | null>(null);
  const [pinned, setPinned] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [conflict, setConflict] = useState<{ local: EditorDraft; current: NoteDetail | null } | null>(null);
  const [recoveryCompare, setRecoveryCompare] = useState<{ item: RecoveryItem; current: NoteDetail | null } | null>(null);
  const [currentFindOpen, setCurrentFindOpen] = useState(false);
  const [currentFind, setCurrentFind] = useState('');
  const [editorPreview, setEditorPreview] = useState(false);
  const [closePrompt, setClosePrompt] = useState(false);
  const [composingNow, setComposingNow] = useState(false);
  const [imports, setImports] = useState<Array<{ file: File; error: string; folderId: string | null }>>([]);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');

  const initialView = useRef<{pinned?:string[];recent?:string[];mode?:ReadScope}>({});

  const historyGroup = useRef('');
  const draftRef = useRef(draft);
  const savedRevision = useRef(0);
  const saving = useRef(false);
  const queuedSave = useRef(false);
  const compositionRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const detailRequest = useRef(0);
  const openingId = useRef('');
  const listNavigation = useRef<{ key: string } | null>(null);
  const editRequested = useRef('');
  const selectionRef = useRef<{ start: number; end: number; scrollTop: number } | null>(null);
  const recoveryTimer = useRef<number | null>(null);
  const recoveryBusy = useRef(false);
  const lastRecoveryAt = useRef(0);
  const closeReady = useRef(false);
  const supersededRecoveryId = useRef('');
  const importInput = useRef<HTMLInputElement>(null);
  const listRequest = useRef(0);
  const folderMutation = useRef(false);
  const importRunning = useRef(false);
  const selectedFolderRef = useRef(selectedFolderId);
  selectedFolderRef.current = selectedFolderId;

  const setDraft = useCallback((next: EditorDraft) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const refreshList = useCallback(async () => {
    const request = ++listRequest.current;
    const data = await json<{ scope: string; items: NoteItem[]; recovery: RecoveryItem[]; folders?: NoteFolder[]; folderWarning?: string }>(await fetch('/api/notes', { cache: 'no-store' }));
    if (!initialView.current.mode) {
      initialView.current = await fetch('/api/notes/view',{cache:'no-store'}).then((response) => response.json()).catch(() => ({}));
    }
    try { sessionStorage.setItem('pagedock:visited','1'); } catch { /* Optional */ }
    if (request !== listRequest.current) return;
    setScope(data.scope);
    setItems(data.items);
    setFolders(data.folders ?? []);
    setFolderWarning(data.folderWarning ?? '');
    setSelectedFolderId((id) => id && !data.folders?.some((folder) => folder.id === id) ? undefined : id);
    setRecoveries(data.recovery);
  }, []);

  const rememberOpen = useCallback((id: string) => {
    if (!id || !scope) return;
    setRecent((current) => [id, ...current.filter((entry) => entry !== id)].slice(0, 40));
  }, [scope]);

  const openMemo = useCallback(async (id: string, options: { push?: boolean; match?: LocalSearchHit | null } = {}) => {
    const requestId = ++detailRequest.current;
    openingId.current = id;
    setSelectedId(id);
    setDetail(null);
    setLoadError('');
    setLoadingDetail(true);
    setEditing(false);
    setSearchContext(options.match ?? null);
    if (options.push !== false) window.history.pushState({}, '', `/notes?note=${encodeURIComponent(id)}`);
    rememberOpen(id);
    try {
      const result = await json<NoteDetail>(await fetch(`/api/notes?id=${encodeURIComponent(id)}`, { cache: 'no-store' }));
      if (requestId !== detailRequest.current) return;
      if (result.note?.id !== id) throw new Error('메모 ID가 응답과 일치하지 않습니다. 다시 불러와 주세요.');
      setDetail(result);
      setDraft({ noteId: result.source.recordId, expectedUpdatedAt: result.source.updatedAt, sessionId: uuid(), title: result.source.title,
        text: result.source.text, tagsText: tagsToText(result.source.tags), folderId: result.note?.folderId ?? null, revision: 0 });
      savedRevision.current = 0;
      setSaveState('saved');
      setSaveMessage('');
      setEditorPreview(false);
      if (editRequested.current === id) {
        setEditing(true);
        window.setTimeout(() => textareaRef.current?.focus(), 0);
      }
    } catch (error) {
      if (requestId !== detailRequest.current) return;
      setLoadError(error instanceof Error ? error.message : '노트를 불러오지 못했습니다.');
    } finally {
      if (requestId === detailRequest.current) {
        openingId.current = '';
        if (editRequested.current === id) editRequested.current = '';
        setLoadingDetail(false);
      }
    }
  }, [rememberOpen, setDraft]);

  const openItem = useCallback((item: NoteItem, match?: LocalSearchHit | null) => {
    if (item.kind === 'memo') { void openMemo(item.id, { match }); return; }
    const href = item.kind === 'topic' ? `/knowledge?topic=${encodeURIComponent(item.id)}` : `/studio?draft=${encodeURIComponent(item.id)}`;
    window.location.assign(href);
  }, [openMemo]);

  const startNew = useCallback((folderId: string | null = selectedFolderId ?? null) => {
    detailRequest.current += 1;
    openingId.current = '';
    listNavigation.current = null;
    editRequested.current = '';
    setLoadingDetail(false);
    const sessionId = uuid();
    setSelectedId('new');
    setDetail(null);
    setLoadError('');
    setSearchContext(null);
    setDraft({ ...EMPTY_DRAFT, sessionId, folderId });
    savedRevision.current = 0;
    setEditing(true);
    setEditorPreview(false);
    setSaveState('unsaved');
    setSaveMessage('본문을 입력하면 자동으로 저장됩니다.');
    window.history.pushState({}, '', '/notes?new=1');
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }, [selectedFolderId, setDraft]);

  const discardRecovery = useCallback(async (id: string) => {
    await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'discard', id }) });
    setRecoveries((current) => current.filter((item) => item.id !== id));
  }, []);

  const writeRecovery = useCallback(async () => {
    const current = draftRef.current;
    if ((!current.title.trim() && !current.text.trim()) || !current.sessionId || recoveryBusy.current) return false;
    if (compositionRef.current) return false;
    recoveryBusy.current = true;
    try {
      const response = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'recover', id: current.sessionId, noteId: current.noteId, expectedUpdatedAt: current.expectedUpdatedAt,
          title: current.title, text: current.text, tags: parseTags(current.tagsText), folderId: current.folderId, session: current.sessionId }) });
      await json<RecoveryItem>(response);
      lastRecoveryAt.current = Date.now();
      setSaveState((state) => state === 'saved' ? 'temporary' : state);
      await refreshList();
      return true;
    } catch (error) {
      setSaveMessage(error instanceof Error ? `복구본을 보관하지 못했습니다: ${error.message}` : '복구본을 보관하지 못했습니다.');
      setSaveState('error');
      return false;
    } finally { recoveryBusy.current = false; }
  }, [refreshList]);

  const saveNow = useCallback(async (): Promise<boolean> => {
    const current = draftRef.current;
    if (current.revision === savedRevision.current) return true;
    if (compositionRef.current || folderMutation.current) return false;
    if (!current.text.trim()) {
      setSaveMessage('본문이 입력되면 저장합니다. 빈 노트는 만들지 않았습니다.');
      return false;
    }
    if (saving.current) {
      queuedSave.current = true;
      return new Promise((resolve) => {
        const poll = () => {
          if (saving.current) { window.setTimeout(poll, 40); return; }
          void saveNow().then(resolve);
        };
        poll();
      });
    }
    saving.current = true;
    setSaveState('saving');
    setSaveMessage('저장 중…');
    const snapshot = { ...current };
    try {
      const result = await json<{ source: StudioSource; duplicate: boolean; folderId?: string | null }>(await fetch('/api/notes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', id: snapshot.sessionId, noteId: snapshot.noteId, expectedUpdatedAt: snapshot.expectedUpdatedAt,
          title: snapshot.title, text: snapshot.text, tags: parseTags(snapshot.tagsText), ...(!snapshot.noteId ? { folderId: snapshot.folderId } : {}), session: snapshot.sessionId + historyGroup.current }),
      }));
      let refreshedDetail: NoteDetail | null = null;
      try { refreshedDetail = await json<NoteDetail>(await fetch(`/api/notes?id=${encodeURIComponent(result.source.recordId)}`, { cache: 'no-store' })); } catch { /* the successful save response is enough to keep editing */ }
      const latest = draftRef.current;
      if (latest.sessionId !== snapshot.sessionId) return false;
      const stillSame = latest.revision === snapshot.revision;
      if (result.duplicate && !stillSame) {
        setSaveMessage('이미 저장된 본문입니다. 이어서 작성한 내용은 별도 노트로 저장합니다.');
        return false;
      }
      const folderId = savedNoteFolder(result, refreshedDetail?.note.folderId, snapshot.folderId);
      const next = { ...latest, noteId: result.source.recordId, expectedUpdatedAt: result.source.updatedAt, folderId,
        ...(result.duplicate ? {title:result.source.title, text:result.source.text,tagsText:tagsToText(result.source.tags)} : {}),
        ...(stillSame && !latest.title.trim() ? { title: result.source.title } : {}) };
      draftRef.current = next;
      setDraftState(next);
      setSelectedId(result.source.recordId);
      setRecent((prior) => [result.source.recordId,...prior.filter((id) => id !== result.source.recordId)].slice(0,40));
      setDetail((value) => ({
        ...(refreshedDetail ?? {}),
        source: result.source,
        note: refreshedDetail?.note ?? value?.note ?? { id: result.source.recordId },
        history: refreshedDetail?.history ?? value?.history ?? [], topics: refreshedDetail?.topics ?? value?.topics ?? [],
      } as NoteDetail));
      window.history.replaceState({}, '', `/notes?note=${encodeURIComponent(result.source.recordId)}`);
      if (stillSame) {
        savedRevision.current = snapshot.revision;
        setSaveState('saved');
        setSaveMessage(result.duplicate ? '같은 내용이 이미 있어 기존 노트를 열었습니다.' : `저장됨 · ${formatDate(result.source.updatedAt)}`);
        await discardRecovery(snapshot.sessionId);
        if (supersededRecoveryId.current) {
          await discardRecovery(supersededRecoveryId.current);
          supersededRecoveryId.current = '';
        }
      } else {
        setSaveState('unsaved');
        setSaveMessage('새 입력이 남아 있어 계속 저장합니다.');
      }
      ++listRequest.current;
      setItems((currentItems) => {
        const nextItem: NoteItem = { id: result.source.recordId, kind: 'memo', title: result.source.title, updatedAt: result.source.updatedAt, tags: result.source.tags, folderId };
        return [nextItem, ...currentItems.filter((item) => !(item.kind === 'memo' && item.id === nextItem.id))].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      if (!snapshot.noteId && selectedFolderRef.current !== undefined && selectedFolderRef.current !== folderId) {
        setSelectedFolderId(folderId);
        setScopeMode('all');
        setKindFilter('all');
        setQuery('');
      }
      if (queuedSave.current || !stillSame) {
        queuedSave.current = false;
        queueMicrotask(() => { void saveNow(); });
      }
      return stillSame;
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      setSaveState('error');
      setSaveMessage(error instanceof Error ? error.message : '저장하지 못했습니다.');
      if (status === 409 && snapshot.noteId) {
        let latest: NoteDetail | null = null;
        try { latest = await json<NoteDetail>(await fetch(`/api/notes?id=${encodeURIComponent(snapshot.noteId)}`, { cache: 'no-store' })); } catch { /* keep the local copy available */ }
        setConflict({ local: snapshot, current: latest });
      }
      await writeRecovery();
      return false;
    } finally {
      saving.current = false;
    }
  }, [discardRecovery, setDraftState, writeRecovery]);

  const startNewSafely = useCallback(async (folderId?: string | null) => {
    if (editing && draftRef.current.revision !== savedRevision.current && !(await saveNow())) return false;
    startNew(folderId);
    return true;
  }, [editing, saveNow, startNew]);

  const updateFolders = async (action: FolderAction | { action: 'assign'; noteIds: string[]; folderId: string | null }): Promise<void> => {
    if (folderWarning) throw new Error('폴더 정보를 읽을 수 없어 변경을 중지했습니다.');
    if (importRunning.current) throw new Error('파일 가져오기가 끝난 뒤 다시 시도해 주세요.');
    if (folderMutation.current || saving.current) {
      throw new Error('저장이 끝난 뒤 다시 시도해 주세요.');
    }
    folderMutation.current = true;
    setFolderBusy(true);
    try {
      const result = await json<{ folders: NoteFolder[]; folder?: NoteFolder }>(await fetch('/api/notes/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
      }));
      ++listRequest.current;
      setFolders(result.folders);
      if (action.action === 'create') {
        const created = result.folder ?? result.folders.find((folder) => !folders.some((old) => old.id === folder.id));
        if (created) { setSelectedFolderId(created.id); setScopeMode('all'); setKindFilter('all'); setCheckedIds([]); }
      } else if (action.action === 'delete') {
        const parentId = folders.find((folder) => folder.id === action.id)?.parentId ?? null;
        setSelectedFolderId((id) => id === action.id ? parentId : id);
        setItems((current) => current.map((item) => item.folderId === action.id ? { ...item, folderId: parentId } : item));
        if (draftRef.current.folderId === action.id) setDraft({ ...draftRef.current, folderId: parentId });
        setDetail((current) => current?.note.folderId === action.id ? { ...current, note: { ...current.note, folderId: parentId } } : current);
      } else if (action.action === 'assign') {
        const ids = new Set(action.noteIds);
        setItems((current) => current.map((item) => item.kind === 'memo' && ids.has(item.id) ? { ...item, folderId: action.folderId } : item));
        if (ids.has(draftRef.current.noteId)) setDraft({ ...draftRef.current, folderId: action.folderId });
        setDetail((current) => current && ids.has(current.note.id) ? { ...current, note: { ...current.note, folderId: action.folderId } } : current);
        setCheckedIds([]);
      }
      setMessage(action.action === 'assign' ? '노트를 선택한 위치로 옮겼습니다.' : '폴더 변경을 저장했습니다.');
      // Refresh authoritative folder assignments after the mutation, without hiding a successful change on failure.
      try { await refreshList(); } catch { setMessage('폴더 변경을 저장했습니다. 목록 새로고침은 다시 시도해 주세요.'); }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '폴더를 변경하지 못했습니다.');
      throw error;
    } finally {
      folderMutation.current = false;
      setFolderBusy(false);
    }
  };

  useEffect(() => {
    void refreshList().catch((error) => setLoadError(error instanceof Error ? error.message : '노트 목록을 불러오지 못했습니다.'));
  }, [refreshList]);

  useEffect(() => {
    if (!scope) return;
    setStorageReady(false);
    const key = `pagedock-notes-v1:${scope}`;
    try {
      const saved = initialView.current.mode ? initialView.current : JSON.parse(localStorage.getItem(key) || '{}') as { pinned?: string[]; recent?: string[]; mode?: ReadScope };
      setPinned(Array.isArray(saved.pinned) ? saved.pinned.filter((id) => typeof id === 'string') : []);
      setRecent(Array.isArray(saved.recent) ? saved.recent.filter((id) => typeof id === 'string') : []);
      if (saved.mode && ['recent', 'pinned', 'all'].includes(saved.mode)) setScopeMode(saved.mode);
      setStorageReady(true);
      const params = new URLSearchParams(location.search);
      if (params.has('new')) { startNew(); return; }
      const note = params.get('note') || params.get('id') || (params.get('source')?.startsWith('knowledge:') ? params.get('source')!.slice(10) : '');
      const initial = note || saved.recent?.[0];
      if (initial && items.some((item) => item.kind === 'memo' && item.id === initial)) void openMemo(initial, { push: false });
      else if (initial && !items.length) void openMemo(initial, { push: false });
      else if (items.length && !note) {
        const recentItem = saved.recent?.map((id) => items.find((item) => item.id === id && item.kind === 'memo')).find(Boolean);
        const first = recentItem ?? items.find((item) => item.kind === 'memo');
        if (first) void openMemo(first.id, { push: false });
      }
    } catch { /* local storage is an ID-only convenience; the server list is authoritative */ }
    // Only initialize the library-local view once the first list has arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  useEffect(() => {
    if (!scope || !storageReady) return;
    const timer = window.setTimeout(() => {
      void fetch('/api/notes/view',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pinned,recent,mode:scopeMode,last:'notes'}),keepalive:true}).catch(() => undefined);
    },100);
    try { localStorage.setItem(`pagedock-notes-v1:${scope}`, JSON.stringify({ pinned, recent, mode: scopeMode })); } catch { /* optional local preference */ }
    return () => clearTimeout(timer);
  }, [pinned, recent, scope, scopeMode, storageReady]);

  useEffect(() => {
    if (editorPreview && selectionRef.current) {
      window.requestAnimationFrame(() => { if (previewRef.current) previewRef.current.scrollTop = selectionRef.current?.scrollTop ?? 0; });
    } else if (!editorPreview && selectionRef.current && textareaRef.current) {
      window.requestAnimationFrame(() => {
        const field = textareaRef.current;
        if (!field || !selectionRef.current) return;
        field.scrollTop = selectionRef.current.scrollTop;
        field.setSelectionRange(selectionRef.current.start, selectionRef.current.end);
      });
    }
  }, [editorPreview]);

  useEffect(() => {
    if (!editing || draft.revision === savedRevision.current || composingNow || folderBusy) return;
    const timer = window.setTimeout(() => { void saveNow(); }, 3_000);
    return () => window.clearTimeout(timer);
  }, [draft, editing, composingNow, folderBusy, saveNow]);

  useEffect(() => {
    if (!editing || draft.revision === savedRevision.current || composingNow) return;
    if (recoveryTimer.current !== null) window.clearTimeout(recoveryTimer.current);
    const elapsed = Date.now() - lastRecoveryAt.current;
    const delay = Math.min(1_000, Math.max(0, 10_000 - elapsed));
    recoveryTimer.current = window.setTimeout(() => { void writeRecovery(); }, delay);
    return () => { if (recoveryTimer.current !== null) window.clearTimeout(recoveryTimer.current); };
  }, [draft, editing, composingNow, writeRecovery]);

  useEffect(() => {
    const onPop = () => {
      const id = new URLSearchParams(location.search).get('note');
      const navigate = () => {
        if (id) void openMemo(id, { push: false });
        else { detailRequest.current += 1; setLoadingDetail(false); setSelectedId(''); setDetail(null); setEditing(false); }
      };
      if (editing && draftRef.current.revision !== savedRevision.current) {
        const previous = selectedId === 'new' ? '/notes?new=1' : selectedId ? `/notes?note=${encodeURIComponent(selectedId)}` : '/notes';
        void saveNow().then((ok) => {
          if (ok) navigate();
          else window.history.pushState({}, '', previous);
        });
      } else navigate();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [editing, openMemo, saveNow, selectedId]);

  useEffect(() => {
    const onClose = (event: Event) => {
      if (closeReady.current) { closeReady.current = false; return; }
      if (saving.current) {
        event.preventDefault();
        setClosePrompt(true);
        return;
      }
      if (editing && draftRef.current.revision !== savedRevision.current) {
        event.preventDefault();
        void saveNow().then((ok) => {
          if (ok) { closeReady.current = true; window.dispatchEvent(new Event('pagedock-close-ready')); }
          else setClosePrompt(true);
        });
      }
    };
    window.addEventListener('pagedock-close', onClose);
    return () => window.removeEventListener('pagedock-close', onClose);
  }, [editing, saveNow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (composing(event) || compositionRef.current) return;
      const target = event.target as HTMLElement | null;
      const typing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (editing) void saveNow().then((ok) => { if (ok) historyGroup.current = uuid(); });
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault(); setSearchOpen(true);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); setCurrentFindOpen(true); window.setTimeout(() => document.getElementById('note-current-find')?.focus(), 0);
      } else if (event.key === 'F2' && selectedId && selectedId !== 'new' && !typing) {
        event.preventDefault(); setEditing(true); window.setTimeout(() => textareaRef.current?.focus(), 0);
      } else if (event.key === 'Escape') {
        if (searchOpen) setSearchOpen(false);
        else if (currentFindOpen) setCurrentFindOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, saveNow, searchOpen, currentFindOpen, selectedId]);

  const commit = useCallback(async () => {
    const ok = await saveNow();
    if (ok) historyGroup.current = uuid();
    return ok;
  }, [saveNow]);

  const edit = (patch: Partial<EditorDraft>) => {
    const current = draftRef.current;
    const next = { ...current, ...patch, revision: current.revision + 1 };
    setDraft(next);
    setSaveState('unsaved');
    setSaveMessage('저장되지 않은 변경 사항');
    if (!editing) { setEditing(true); }
  };

  const flushAndSwitch = async (item: NoteItem, editOnOpen = false) => {
    const key = `${item.kind}:${item.id}`;
    if (listNavigation.current?.key === key) {
      if (editOnOpen && item.kind === 'memo') editRequested.current = item.id;
      return;
    }
    // Clicking the row already loading can request editing without another fetch.
    if (item.kind === 'memo' && openingId.current === item.id) {
      listNavigation.current = null;
      editRequested.current = editOnOpen ? item.id : '';
      return;
    }
    // A failed load has no detail, so clicking its selected row retries it.
    if (item.kind === 'memo' && item.id === selectedId && detail && !loadError) {
      listNavigation.current = null;
      editRequested.current = '';
      if (editOnOpen) {
        setEditing(true); setEditorPreview(false);
        window.setTimeout(() => textareaRef.current?.focus(), 0);
      }
      return;
    }
    const navigation = { key };
    listNavigation.current = navigation;
    editRequested.current = editOnOpen && item.kind === 'memo' ? item.id : '';
    try {
      if (editing && draftRef.current.revision !== savedRevision.current && !(await saveNow())) return;
      if (listNavigation.current !== navigation) return;
      if (item.kind === 'memo') await openMemo(item.id);
      else openItem(item);
    } finally {
      if (listNavigation.current === navigation) {
        listNavigation.current = null;
        if (editRequested.current === item.id) editRequested.current = '';
      }
    }
  };

  const openRecovery = async (item: RecoveryItem) => {
    if (editing && draftRef.current.revision !== savedRevision.current && !(await saveNow())) return;
    let current: NoteDetail | null = null;
    if (item.noteId) {
      try { current = await json<NoteDetail>(await fetch(`/api/notes?id=${encodeURIComponent(item.noteId)}`, { cache: 'no-store' })); }
      catch { /* a deleted source is shown as unavailable and is never resurrected by itself */ }
    }
    setRecoveryCompare({ item, current });
  };

  const restoreRecoveryIntoEditor = (item: RecoveryItem, current: NoteDetail | null) => {
    detailRequest.current += 1;
    setLoadingDetail(false);
    const sessionId = item.id;
    setSelectedId(item.noteId || 'new');
    setDetail(current);
    setDraft({ noteId: current?.source.recordId ?? '', expectedUpdatedAt: item.expectedUpdatedAt || current?.source.updatedAt || '',
      sessionId, title: item.title, text: item.text, tagsText: tagsToText(item.tags), folderId: current ? current.note.folderId ?? null : item.folderId ?? null, revision: 1 });
    savedRevision.current = 0;
    setEditing(true);
    setSaveState('temporary');
    setSaveMessage('임시 복구본을 편집 중입니다. 저장 전까지는 복구본에만 보관됩니다.');
    setRecoveryCompare(null);
    window.history.pushState({}, '', item.noteId ? `/notes?note=${encodeURIComponent(item.noteId)}` : '/notes?new=1');
  };

  const startCopyAfterConflict = () => {
    const local = draftRef.current;
    supersededRecoveryId.current = local.sessionId;
    setDraft({ ...local, noteId: '', expectedUpdatedAt: '', sessionId: uuid(), revision: local.revision + 1 });
    savedRevision.current = -1;
    setSelectedId('new');
    setConflict(null);
    setEditing(true);
    setSaveState('unsaved');
    setSaveMessage('내 수정본을 새 노트로 저장합니다.');
    window.history.pushState({}, '', '/notes?new=1');
  };

  const useCurrentVersion = () => {
    if (!conflict?.current) return;
    const oldRecoveryId = conflict.local.sessionId;
    const source = conflict.current.source;
    setDetail(conflict.current);
    setDraft({ noteId: source.recordId, expectedUpdatedAt: source.updatedAt, sessionId: uuid(), title: source.title, text: source.text, tagsText: tagsToText(source.tags), folderId: conflict.current.note.folderId ?? null, revision: 0 });
    savedRevision.current = 0;
    setSelectedId(source.recordId);
    setEditing(false);
    setConflict(null);
    setSaveState('saved');
    void discardRecovery(oldRecoveryId);
  };

  const importFiles = async (files: Array<{ file: File; folderId: string | null }>) => {
    if (importRunning.current) return;
    importRunning.current = true;
    setImporting(true);
    setImportDialog(false);
    setMessage('파일을 가져오는 중…');
    const failed: Array<{ file: File; folderId: string | null; error: string }> = [];
    let captured = 0;
    let duplicates = 0;
    for (const { file, folderId } of files) {
      try {
        const text = (await file.text()).replace(/^\uFEFF/, '');
        if (!text.trim()) throw new Error('빈 파일은 가져오지 않았습니다.');
        if (text.length > 200_000) throw new Error('파일이 200,000자 제한을 넘었습니다.');
        const sessionId = uuid();
        const title = file.name.replace(/\.(?:txt|md|markdown)$/i, '');
        const result = await json<{ source: StudioSource; folderId?: string | null; duplicate?: boolean }>(await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'save', id: sessionId, noteId: '', expectedUpdatedAt: '', title, text, tags: [], folderId, session: sessionId }) }));
        ++listRequest.current;
        setItems((current) => [{ id: result.source.recordId, kind: 'memo', title: result.source.title, updatedAt: result.source.updatedAt, tags: result.source.tags, folderId: result.folderId !== undefined ? result.folderId : result.duplicate ? null : folderId }, ...current.filter((item) => item.id !== result.source.recordId)]);
        if (result.duplicate) duplicates += 1;
        else captured += 1;
      } catch (error) { failed.push({ file, folderId, error: error instanceof Error ? error.message : '가져오지 못했습니다.' }); }
    }
    setImports((current) => [...current.filter((entry) => !files.some(({ file }) => file === entry.file)), ...failed]);
    setMessage(`${captured}개를 가져왔습니다.${duplicates ? ` 중복 ${duplicates}개는 건너뛰었습니다.` : ''}${failed.length ? ` ${failed.length}개는 실패해 다시 시도할 수 있습니다.` : ''}`);
    setImporting(false);
    importRunning.current = false;
  };

  const prepareRetry = (entries: Array<{ file: File; folderId: string | null }>) => {
    const ids = new Set(entries.map((entry) => entry.folderId));
    const folderId = ids.size === 1 ? entries[0]?.folderId ?? null : null;
    setRetryFolderId(folderId && folders.some((folder) => folder.id === folderId) ? folderId : null);
    setRetryFiles(entries.map((entry) => entry.file));
  };

  const needle = query.trim().normalize('NFKC').toLowerCase();
  const knownFolderIds = useMemo(() => new Set(folders.map((folder) => folder.id)), [folders]);
  const noteFolderIds = useMemo(() => items.filter((item) => item.kind === 'memo').map((item) => item.folderId ?? null), [items]);
  const filteredItems = useMemo(() => {
    let values = itemsInFolder(items, folders, selectedFolderId).filter((item) => kindFilter === 'all' || item.kind === kindFilter);
    if (scopeMode === 'pinned') values = values.filter((item) => pinned.includes(`${item.kind}:${item.id}`));
    if (scopeMode === 'recent') {
      const ranks = new Map(recent.map((id, index) => [id, index]));
      values = [...values].sort((a, b) => (ranks.get(a.id) ?? 10_000) - (ranks.get(b.id) ?? 10_000) || b.updatedAt.localeCompare(a.updatedAt));
    } else values = [...values].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (needle) values = values.filter((item) => `${item.title}\n${item.tags.join(' ')}`.normalize('NFKC').toLowerCase().includes(needle));
    return values.sort((a,b) => Number(pinned.includes(b.kind+':'+b.id))-Number(pinned.includes(a.kind+':'+a.id)));
  }, [items, folders, kindFilter, needle, pinned, recent, scopeMode, selectedFolderId]);

  const selectFolder = (id: 'all' | string | null) => {
    setSelectedFolderId(id === 'all' ? undefined : id);
    const current = draftRef.current;
    if (id !== 'all' && selectedId === 'new' && !current.noteId && current.sessionId && current.revision === 0 &&
        !current.title.trim() && !current.text.trim() && !current.tagsText.trim()) {
      setDraft({ ...current, folderId: id });
    }
    setScopeMode('all');
    setKindFilter('all');
    setQuery('');
    setCheckedIds([]);
  };
  const mapItems = useMemo(() => items.filter((item) => item.kind === 'memo')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((item) => ({ id: item.id, title: item.title, folderId: item.folderId ?? null })), [items]);
  const openMapNote = async (item: NoteItem) => {
    if (item.id !== selectedId) {
      if (editing && draftRef.current.revision !== savedRevision.current && !(await saveNow())) return;
      await openMemo(item.id);
    }
    setMapOpen(false);
  };
  const openMove = (ids: string[]) => {
    const first = ids.length === 1 ? items.find((item) => item.kind === 'memo' && item.id === ids[0]) : undefined;
    setMoveFolderId(first?.folderId && knownFolderIds.has(first.folderId) ? first.folderId : null);
    setMoveError('');
    setMoveIds(ids);
  };
  const moveNotes = async () => {
    if (!moveIds?.length) return;
    try { await updateFolders({ action: 'assign', noteIds: moveIds, folderId: moveFolderId }); setMoveIds(null); }
    catch (error) { setMoveError(error instanceof Error ? error.message : '노트를 옮기지 못했습니다.'); }
  };

  const togglePinned = (item: NoteItem) => {
    const key = `${item.kind}:${item.id}`;
    setPinned((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [key, ...current]);
  };

  const openSearchHit = async (hit: LocalSearchHit) => {
    if (hit.kind === 'note') {
      if (editing && draftRef.current.revision !== savedRevision.current && !(await saveNow())) return;
      await openMemo(hit.id, { match: hit });
      setSearchOpen(false);
      return;
    }
    const href = hit.kind === 'topic' ? `/knowledge?topic=${encodeURIComponent(hit.id)}` : hit.kind === 'draft' ? `/studio?draft=${encodeURIComponent(hit.id)}` : '';
    if (href) window.location.assign(href);
  };

  const findInCurrent = () => {
    const text = currentFind.trim();
    if (!text) return;
    if (editing && textareaRef.current) {
      const field = textareaRef.current;
      const offset = field.selectionEnd;
      const index = draft.text.toLocaleLowerCase().indexOf(text.toLocaleLowerCase(), offset);
      const start = index >= 0 ? index : draft.text.toLocaleLowerCase().indexOf(text.toLocaleLowerCase());
      if (start >= 0) { field.focus(); field.setSelectionRange(start, start + text.length); }
    } else {
      const browserFind = window as Window & { find?: (query: string, caseSensitive?: boolean, backwards?: boolean, wrap?: boolean) => boolean };
      browserFind.find?.(text, false, false, true);
    }
  };

  const handleInternalNavigation = async (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const link = target.closest('a[href]') as HTMLAnchorElement | null;
    if (!link || link.target === '_blank' || link.hasAttribute('download') || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = link.getAttribute('href');
    if (!href?.startsWith('/') || href.startsWith('//') || (draftRef.current.revision === savedRevision.current && !saving.current)) return;
    event.preventDefault();
    const ok = await saveNow();
    if (ok) {
      const destination = new URL(href, window.location.href);
      router.push(`${destination.pathname}${destination.search}${destination.hash}`);
    }
  };

  return <div onClickCapture={(event) => { void handleInternalNavigation(event); }} className="flex h-dvh min-h-[600px] flex-col bg-surface">
    <AppHeader active="notes" onSearch={() => setSearchOpen(true)} actions={<>
      <button type="button" onClick={() => { setImportFolderId(selectedFolderId ?? null); setImportDialog(true); }} disabled={importing} className="hidden h-9 items-center gap-1.5 rounded-lg border border-outline-variant/25 px-2.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container sm:flex">
        <FilePlus2 size={14} />파일 가져오기
      </button>
      <button type="button" onClick={() => void startNewSafely()} className="flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-on-primary"><Plus size={15} />새 노트</button>
    </>} />
    <main className="mx-auto flex min-h-0 w-full max-w-[1800px] flex-1 gap-3 px-3 py-3 sm:px-5">
      <aside className="flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-lowest md:w-[clamp(250px,26vw,370px)] md:shrink-0" aria-label="노트 목록">
        <div className="flex items-center justify-between gap-2 px-3 pt-3">
          <h1 className="text-sm font-bold">노트</h1>
          <div className="flex items-center gap-2"><span className="text-[10px] text-outline">{filteredItems.length}</span><button type="button" onClick={() => { void refreshList().catch((error) => setLoadError(error.message)); }} aria-label="목록 새로고침" title="목록 새로고침" className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container"><ArrowDown size={14} /></button></div>
        </div>
        {folderWarning ? <p role="alert" className="mx-3 my-2 rounded-lg bg-error-container px-3 py-2 text-xs leading-5 text-on-error-container">폴더 정보를 읽지 못했습니다. 노트는 계속 볼 수 있으며 폴더 변경은 중지됩니다. {folderWarning}</p> :
          <div className="max-h-[42%] shrink-0 overflow-y-auto"><FolderNavigator folders={folders} noteFolderIds={noteFolderIds}
            selectedFolderId={selectedFolderId === undefined ? 'all' : selectedFolderId} onSelect={selectFolder} onAction={updateFolders} onOpenMap={() => setMapOpen(true)} /></div>}
        <div className="mt-2 flex gap-1 px-2" role="tablist" aria-label="노트 목록 범위">
          {([['recent', '최근'], ['pinned', '고정'], ['all', '전체']] as const).map(([mode, label]) => <button key={mode} role="tab" aria-selected={scopeMode === mode} onClick={() => setScopeMode(mode)} className={`flex-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold ${scopeMode === mode ? 'bg-primary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container'}`}>{label}</button>)}
        </div>
        <div className="flex items-center gap-2 px-3 pt-2 text-[10px] text-on-surface-variant">
          <span className="min-w-0 flex-1 truncate" title={selectedFolderId ? folderPath(folders, selectedFolderId) : undefined}>
            {selectedFolderId ? folderAncestors(folders, selectedFolderId).map((folder) => folder.name).join(' / ') : selectedFolderId === null ? '미분류' : '전체 목록'}
          </span>
          {!folderWarning && <button type="button" onClick={() => { setOrganizing(!organizing); setCheckedIds([]); }} aria-pressed={organizing}
            className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-semibold text-primary hover:bg-surface-container"><ListChecks size={14} />{organizing ? '선택 끝내기' : '여러 노트 이동'}</button>}
        </div>
        {organizing && !folderWarning && <div className="mx-2 mt-2 flex items-center justify-between gap-2 rounded-lg bg-primary-container/50 px-2 py-1.5 text-[11px]">
          <span>{checkedIds.length}개 선택</span><button type="button" disabled={!checkedIds.length || folderBusy} onClick={() => openMove(checkedIds)} className="rounded-md bg-primary px-2 py-1 font-bold text-on-primary disabled:opacity-40">폴더로 이동</button>
        </div>}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1 px-2 pt-2">
          <label className="flex items-center gap-2 rounded-lg bg-surface-container-low px-2.5 py-2"><Search size={14} className="shrink-0 text-outline" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="제목·태그 찾기" aria-label="노트 목록 검색" className="min-w-0 flex-1 bg-transparent text-xs outline-none" /></label>
          <select aria-label="항목 종류 필터" value={kindFilter} onChange={(event) => {
            const kind = event.target.value as NoteKind | 'all';
            setKindFilter(kind);
            if (kind === 'topic' || kind === 'draft') { setSelectedFolderId(undefined); setScopeMode('all'); setCheckedIds([]); }
          }} className="max-w-24 rounded-lg bg-surface-container-low px-2 text-[10px]">
            <option value="all">종류</option><option value="memo">노트</option><option value="topic">정리 · 전체</option><option value="draft">글 · 전체</option>
          </select>
        </div>
        {loadError && <p role="alert" className="mx-2 mt-2 rounded-lg bg-error-container px-2.5 py-2 text-[11px] text-on-error-container">{loadError}<button type="button" onClick={() => void refreshList()} className="ml-2 underline">다시 시도</button></p>}
        {recoveries.length > 0 && <div className="mx-2 mt-2 rounded-lg border border-tertiary/25 bg-tertiary-container/35 p-2.5">
          <p className="flex items-center gap-1.5 text-[11px] font-bold text-on-surface"><AlertTriangle size={13} />임시 복구본 {recoveries.length}개</p>
          <ul className="mt-1.5 space-y-1">{recoveries.slice(0, 4).map((item) => <li key={item.id} className="flex items-center gap-1">
            <button type="button" onClick={() => void openRecovery(item)} className="min-w-0 flex-1 truncate text-left text-[10px] font-semibold text-primary hover:underline">{item.title || item.text.split(/\r?\n/, 1)[0] || '제목 없는 노트'} · 비교</button>
            <button type="button" aria-label="복구본 삭제" title="복구본 삭제" onClick={() => void discardRecovery(item.id)} className="shrink-0 rounded p-1 text-outline hover:bg-surface-container"><X size={12} /></button>
          </li>)}</ul>
          {recoveries.length > 4 && <p className="mt-1 text-[10px] text-on-surface-variant">나머지 {recoveries.length - 4}개는 이 화면을 연 뒤 ‘전체’에서 계속 확인할 수 있습니다.</p>}
        </div>}
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {filteredItems.map((item) => {
            const key = `${item.kind}:${item.id}`;
            const selected = item.kind === 'memo' && item.id === selectedId;
            const isPinned = pinned.includes(key);
            return <div key={key} className={`mb-1 flex items-start gap-1 rounded-lg border px-2 py-2 ${selected ? 'border-primary/25 bg-primary-container/60' : 'border-transparent hover:bg-surface-container-low'}`}>
              {organizing && item.kind === 'memo' && <input type="checkbox" aria-label={`${item.title} 선택`} checked={checkedIds.includes(item.id)} onChange={(event) => setCheckedIds((ids) => event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id))} className="mt-1 accent-primary" />}
              <button type="button" onClick={() => void flushAndSwitch(item)} onDoubleClick={() => { if (item.kind === 'memo') void flushAndSwitch(item, true); }} className="min-w-0 flex-1 text-left" aria-current={selected ? 'true' : undefined}>
                <span className="block line-clamp-2 break-words text-[12px] font-semibold text-on-surface" title={item.title}>{item.title || '제목 없는 노트'}</span>
                <span className="mt-1 block truncate text-[10px] text-on-surface-variant">{KIND_LABELS[item.kind]} · {formatDate(item.updatedAt)}{item.tags.length ? ` · ${item.tags.slice(0, 2).map((tag) => `#${tag}`).join(' ')}` : ''}</span>
                {item.kind === 'memo' && selectedFolderId === undefined && <span className="mt-0.5 block truncate text-[10px] text-primary">{item.folderId && knownFolderIds.has(item.folderId) ? folderPath(folders, item.folderId) : '미분류'}</span>}
              </button>
              <button type="button" onClick={() => togglePinned(item)} aria-pressed={isPinned} aria-label={isPinned ? '고정 해제' : '노트 고정'} title={isPinned ? '고정 해제' : '고정'} className={`shrink-0 rounded p-1.5 ${isPinned ? 'text-primary' : 'text-outline hover:text-primary'}`}><Pin size={13} fill={isPinned ? 'currentColor' : 'none'} /></button>
            </div>;
          })}
          {!filteredItems.length && <div className="px-3 py-8 text-center"><FileText size={20} className="mx-auto text-outline" /><p className="mt-2 text-xs font-semibold text-on-surface">{items.length ? '표시할 항목이 없습니다.' : '아직 노트가 없습니다.'}</p><p className="mt-1 text-[10px] leading-4 text-on-surface-variant">GPT 답변이나 Markdown을 붙여 넣어 한 항목으로 저장하세요.</p><button type="button" onClick={() => void startNewSafely()} className="mt-3 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-on-primary">새 노트</button></div>}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-lowest" aria-label="노트 본문">
        {loadingDetail ? <div className="flex flex-1 items-center justify-center gap-2 text-sm text-on-surface-variant"><Loader2 size={16} className="animate-spin" />노트를 여는 중…</div>
          : selectedId === 'new' || (selectedId && detail) ? <>
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-outline-variant/20 px-4 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                {editing ? <input value={draft.title} onChange={(event) => edit({ title: event.target.value })} maxLength={300} placeholder="제목 (선택)" aria-label="노트 제목" className="w-full bg-transparent text-lg font-bold text-on-surface outline-none placeholder:text-outline" />
                  : <h2 onDoubleClick={() => { setEditing(true); setEditorPreview(false); }} className="break-words text-lg font-bold text-on-surface">{detail?.source.title || '제목 없는 노트'}</h2>}
                <p className="mt-1 flex items-center gap-1.5 text-[10px] text-on-surface-variant" role="status">
                  {saveState === 'saving' ? <Loader2 size={12} className="animate-spin" /> : saveState === 'saved' ? <Check size={12} className="text-primary" /> : saveState === 'temporary' ? <Clock3 size={12} /> : null}
                  {saveMessage || (saveState === 'saved' ? `저장됨 · ${detail ? formatDate(detail.source.updatedAt) : '새 노트'}` : '저장되지 않은 변경 사항')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {editing ? <>
                  <button type="button" onClick={() => void commit()} className="rounded-lg bg-primary px-3 py-2 text-[11px] font-bold text-on-primary">저장 <kbd className="ml-1 opacity-75">Ctrl+S</kbd></button>
                  <button type="button" onClick={() => {
                    if (!editorPreview && textareaRef.current) selectionRef.current = { start: textareaRef.current.selectionStart, end: textareaRef.current.selectionEnd, scrollTop: textareaRef.current.scrollTop };
                    else if (editorPreview && previewRef.current && selectionRef.current) selectionRef.current = { ...selectionRef.current, scrollTop: previewRef.current.scrollTop };
                    setEditorPreview((value) => !value);
                  }} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-[11px] font-semibold text-on-surface-variant">{editorPreview ? '원문 편집' : '미리보기'}</button>
                  {detail && <button type="button" onClick={() => { if (draft.revision === savedRevision.current) setEditing(false); else void saveNow().then((ok) => ok && setEditing(false)); }} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-[11px] font-semibold text-on-surface-variant">읽기</button>}
                </> : <button type="button" onClick={() => { setEditing(true); setEditorPreview(false); window.setTimeout(() => textareaRef.current?.focus(), 0); }} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-[11px] font-semibold text-on-surface-variant">편집 <kbd className="ml-1 opacity-65">F2</kbd></button>}
                <button type="button" onClick={() => setCurrentFindOpen((value) => !value)} aria-label="현재 노트에서 찾기" title="현재 노트에서 찾기 (Ctrl+F)" className="rounded-lg p-2 text-on-surface-variant hover:bg-surface-container"><Search size={15} /></button>
              </div>
            </header>
            <div className="flex flex-wrap items-center gap-2 border-b border-outline-variant/15 px-4 py-2 sm:px-6">
              {!draft.noteId ? <FolderPicker folders={folders} value={draft.folderId} disabled={folderBusy || saveState === 'saving' || Boolean(folderWarning)} onChange={(folderId) => {
                if (!draftRef.current.text.trim()) setDraft({ ...draftRef.current, folderId });
                else edit({ folderId });
              }} /> : <>
                <span className="min-w-0 flex-1 truncate text-[11px] text-on-surface-variant">저장 위치 · {draft.folderId && knownFolderIds.has(draft.folderId) ? folderPath(folders, draft.folderId) : '미분류'}</span>
                <button type="button" disabled={folderBusy || saveState === 'saving' || Boolean(folderWarning)} onClick={() => openMove([draft.noteId])}
                  className="flex items-center gap-1 rounded-lg border border-outline-variant/30 px-2 py-1 text-[11px] font-semibold text-primary disabled:opacity-40"><FolderInput size={14} />폴더 이동</button>
              </>}
            </div>
            {currentFindOpen && <div className="flex items-center gap-2 border-b border-outline-variant/15 px-4 py-2"><Search size={14} className="text-outline" /><input id="note-current-find" value={currentFind} onChange={(event) => setCurrentFind(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); findInCurrent(); } }} placeholder="이 노트에서 찾기" className="min-w-0 flex-1 bg-transparent text-xs outline-none" /><button type="button" onClick={findInCurrent} className="rounded-lg bg-surface-container px-2.5 py-1.5 text-[10px] font-semibold">다음</button><button type="button" onClick={() => setCurrentFindOpen(false)} aria-label="찾기 닫기" className="rounded p-1 text-outline"><X size={13} /></button></div>}
            {searchContext && <div className="mx-4 mt-3 rounded-lg border border-primary/20 bg-primary-container/35 px-3 py-2 sm:mx-6"><p className="text-[10px] font-semibold text-primary">검색 일치 문맥 · {searchContext.location || searchContext.provenance}</p><p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[11px] leading-5 text-on-surface-variant">{searchContext.excerpt}</p><button type="button" onClick={() => setSearchContext(null)} className="mt-1 text-[10px] text-primary underline">닫기</button></div>}
            {detail?.source.tags.length ? <div className="flex flex-wrap gap-1.5 px-4 pt-3 sm:px-6">{detail.source.tags.map((tag) => <span key={tag} className="rounded-full bg-surface-container px-2.5 py-1 text-[10px] text-on-surface-variant">#{tag}</span>)}</div> : null}
            <div ref={editorScrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
              {editing ? <div className="mx-auto max-w-[88ch]">
                <label className="mb-3 block text-[10px] font-semibold text-on-surface-variant">태그 · 쉼표로 구분
                  <input value={draft.tagsText} onChange={(event) => edit({ tagsText: event.target.value })} placeholder="선택 사항" className="mt-1 w-full rounded-lg border border-outline-variant/25 bg-surface-container-low px-3 py-2 text-xs outline-none focus:border-primary" />
                </label>
                <div className="mb-2 flex items-center justify-between"><span className="text-[10px] font-semibold text-on-surface-variant">Markdown 원문 · 열기만 해서는 내용이 다시 쓰이지 않습니다</span><span className="text-[10px] text-outline">{draft.text.length.toLocaleString()}자</span></div>
                {editorPreview ? <div ref={previewRef} aria-label="Markdown 미리보기" className="min-h-[55vh] overflow-auto rounded-xl border border-outline-variant/25 bg-surface-container-low px-4 py-3 text-[16px] leading-[1.75] text-on-surface"><KnowledgeNoteMarkdown text={draft.text || '미리 볼 내용이 없습니다.'} /></div> : <textarea ref={textareaRef} value={draft.text} onChange={(event) => edit({ text: event.target.value })} onCompositionStart={() => { compositionRef.current = true; setComposingNow(true); }} onCompositionEnd={(event) => {
                  compositionRef.current = false; setComposingNow(false); edit({ text: event.currentTarget.value });
                }} onKeyDown={(event) => { if (composing(event.nativeEvent)) return; if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); void commit(); } }} style={{fontSize:"var(--note-font-size)",lineHeight:"var(--note-line-height)"}} rows={24} spellCheck={false} aria-label="노트 Markdown 본문" placeholder="여기에 GPT 답변이나 노트를 붙여 넣으세요. 표, 수식, 코드, 체크박스와 줄바꿈을 그대로 저장합니다." className="min-h-[55vh] w-full resize-y rounded-xl border border-outline-variant/25 bg-surface-container-low px-4 py-3 font-mono text-[13px] leading-6 text-on-surface outline-none focus:border-primary" />}
                {detail?.source.originalText !== undefined && detail.source.originalText !== draft.text && <details className="mt-3 rounded-lg border border-outline-variant/20 p-3"><summary className="cursor-pointer text-[11px] font-semibold">수집 당시 원문 보기</summary><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5">{detail.source.originalText}</pre></details>}
                {detail?.history.length ? <details className="mt-3 rounded-lg border border-outline-variant/20 p-3"><summary className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold"><History size={13} />수정 이력 {detail.history.length}</summary><div className="mt-2 max-h-52 space-y-1 overflow-auto">{[...detail.history].reverse().map((revision, index) => <button type="button" key={`${revision.savedAt}:${index}`} onClick={() => edit({ title: revision.title ?? draft.title, text: revision.text })} className="block w-full rounded-lg px-2 py-2 text-left hover:bg-surface-container"><span className="block text-[10px] font-semibold">{formatDate(revision.savedAt)} · {revision.title || '이전 본문'}</span><span className="mt-0.5 block truncate text-[10px] text-on-surface-variant">{revision.text.slice(0, 120)}</span></button>)}</div></details> : null}
                <p className="mt-3 text-[10px] leading-4 text-on-surface-variant">한글 조합이 끝나면 임시 복구본을 보관하고, 입력이 멈춘 뒤 3초 후 저장합니다. Ctrl+S로 바로 저장할 수 있습니다.</p>
              </div> : <article onDoubleClick={() => { setEditing(true); setEditorPreview(false); window.setTimeout(() => textareaRef.current?.focus(), 0); }} className="pagedock-note-body selectable-text mx-auto max-w-[88ch] min-h-40 text-[16px] leading-[1.75] text-on-surface">
                {!draft.text ? <p className="text-sm text-on-surface-variant">본문이 없습니다.</p> : <KnowledgeNoteMarkdown text={draft.text} />}
                {detail?.note.attachments?.length ? <div className="mt-6 grid gap-3 sm:grid-cols-2">{detail.note.attachments.map((attachment) => <Image key={attachment.id} src={`/api/knowledge/image-asset?noteId=${encodeURIComponent(detail.note.id)}&assetId=${attachment.id}`} alt="노트 첨부 이미지" width={1200} height={900} unoptimized className="max-h-96 w-full rounded-xl border border-outline-variant/20 object-contain" />)}</div> : null}
                {detail?.topics.length ? <div className="mt-8 border-t border-outline-variant/20 pt-4"><p className="text-xs font-semibold">연결된 주제</p>{detail.topics.map((topic) => <a key={topic.id} href={`/knowledge?topic=${encodeURIComponent(topic.id)}`} className="mt-2 block text-xs text-primary underline">{topic.title}</a>)}</div> : null}
                {detail && <MemoTools source={detail.source} note={detail.note}/>}
              </article>}
            </div>
          </> : <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            {loadError ? <><AlertTriangle size={24} className="text-error" /><p role="alert" className="mt-3 max-w-lg text-sm text-on-surface-variant">{loadError}</p><button type="button" onClick={() => void refreshList()} className="mt-3 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold">목록 새로고침</button></>
              : <><FileText size={28} className="text-outline" /><h2 className="mt-3 text-sm font-semibold text-on-surface">노트를 선택하거나 새로 작성하세요</h2><p className="mt-1 max-w-md text-xs leading-5 text-on-surface-variant">GPT 답변과 Markdown을 붙여 넣으면 표·수식·코드·체크박스를 보존한 한 항목으로 저장합니다.</p><button type="button" onClick={() => void startNewSafely()} className="mt-4 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary">+ 새 노트</button></>}
          </div>}
      </section>
    </main>
    {mapOpen && !folderWarning && <NotesDialog title="폴더 지도" wide hideHeader onClose={() => setMapOpen(false)}>
      <FolderMap folders={folders} noteFolderIds={noteFolderIds} selectedFolderId={selectedFolderId === undefined ? 'all' : selectedFolderId}
        onSelect={selectFolder} onAction={updateFolders} notes={mapItems} onOpenNote={(id) => { const item = items.find((entry) => entry.kind === 'memo' && entry.id === id); if (item) void openMapNote(item); }}
        onNewNote={(id) => { void startNewSafely(id).then((ok) => { if (ok) setMapOpen(false); }); }} onClose={() => setMapOpen(false)} />
    </NotesDialog>}
    {importDialog && <NotesDialog title="파일 가져오기" onClose={() => setImportDialog(false)}>
      <p className="mb-3 text-xs leading-5 text-on-surface-variant">텍스트와 Markdown 파일을 선택한 폴더에 저장합니다. 같은 내용의 노트는 기존 위치를 유지합니다.</p>
      <input ref={importInput} type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" multiple className="hidden"
        onChange={(event) => { const files = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ''; if (files.length) void importFiles(files.map((file) => ({ file, folderId: importFolderId }))); }} />
      <FolderPicker folders={folders} value={importFolderId} onChange={setImportFolderId} disabled={Boolean(folderWarning)} />
      <div className="mt-4 flex justify-end"><button type="button" onClick={() => importInput.current?.click()} className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary"><FilePlus2 size={14} />파일 선택</button></div>
    </NotesDialog>}
    {retryFiles && <NotesDialog title="가져오기 다시 시도" onClose={() => setRetryFiles(null)}>
      <p className="mb-3 text-xs leading-5 text-on-surface-variant">파일 {retryFiles.length}개의 저장 위치를 확인하세요. 이전 폴더가 삭제되었다면 다른 폴더를 고를 수 있습니다.</p>
      <FolderPicker folders={folders} value={retryFolderId} onChange={setRetryFolderId} disabled={Boolean(folderWarning)} />
      <div className="mt-4 flex justify-end"><button type="button" disabled={importing} onClick={() => {
        const files = retryFiles.map((file) => ({ file, folderId: retryFolderId }));
        setRetryFiles(null); void importFiles(files);
      }} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary disabled:opacity-40">다시 가져오기</button></div>
    </NotesDialog>}
    {moveIds && <NotesDialog title="노트를 폴더로 이동" onClose={() => { if (!folderBusy) setMoveIds(null); }}>
      <p className="mb-3 text-xs leading-5 text-on-surface-variant">선택한 노트 {moveIds.length}개의 저장 위치를 바꿉니다. 편집 중인 본문은 그대로 유지됩니다.</p>
      <FolderPicker folders={folders} value={moveFolderId} onChange={setMoveFolderId} disabled={folderBusy} />
      {moveError && <p role="alert" className="mt-2 text-xs text-error">{moveError}</p>}
      <div className="mt-4 flex justify-end gap-2"><button type="button" disabled={folderBusy} onClick={() => setMoveIds(null)} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs">취소</button>
        <button type="button" disabled={folderBusy} onClick={() => void moveNotes()} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary disabled:opacity-40">{folderBusy ? '이동 중…' : '이동'}</button></div>
    </NotesDialog>}
    {message && <div role="status" className="fixed bottom-4 right-4 z-40 max-h-[40vh] max-w-lg overflow-auto rounded-lg border border-outline-variant/25 bg-surface-container-lowest px-3 py-2 text-xs shadow-ambient"><div>{message}{imports.length > 0 && <button type="button" disabled={importing} onClick={() => prepareRetry(imports)} className="ml-2 font-semibold text-primary underline">실패한 파일 {imports.length}개 재시도</button>}<button type="button" onClick={() => setMessage('')} aria-label="알림 닫기" className="ml-2 rounded p-1 text-outline"><X size={12} /></button></div>{imports.length > 0 && <ul className="mt-2 space-y-1 border-t border-outline-variant/20 pt-2">{imports.map(({ file, error, folderId }) => <li key={`${file.name}:${file.size}:${file.lastModified}`} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-[10px]">{file.name} · {error}</span><button type="button" disabled={importing} onClick={() => prepareRetry([{ file, folderId }])} className="shrink-0 text-[10px] font-semibold text-primary underline">재시도</button></li>)}</ul>}</div>}
    {searchOpen && <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/30 px-3 pt-[8vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) setSearchOpen(false); }}><div role="dialog" aria-modal="true" aria-label="전체 검색" className="max-h-[84vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-4 shadow-ambient"><div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-bold">전체 검색</h2><button type="button" onClick={() => setSearchOpen(false)} aria-label="검색 닫기" className="rounded-lg p-2 hover:bg-surface-container"><X size={15} /></button></div><LocalSearch inDialog beforeOpen={saveNow} onOpen={openSearchHit} /></div></div>}
    {conflict && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3"><div role="dialog" aria-modal="true" aria-label="저장 충돌 비교" className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-5 shadow-ambient"><div className="flex items-start justify-between gap-3"><div><h2 className="text-base font-bold">저장 중 다른 수정이 발견됐습니다</h2><p className="mt-1 text-xs leading-5 text-on-surface-variant">내 편집본은 복구 영역에 보관했습니다. 선택하기 전에는 최신 저장본을 덮어쓰지 않습니다.</p></div><button type="button" onClick={() => setConflict(null)} aria-label="비교 닫기" className="rounded-lg p-2 hover:bg-surface-container"><X size={15} /></button></div><div className="mt-4 grid gap-3 md:grid-cols-2"><section className="rounded-xl border border-outline-variant/20 p-3"><h3 className="text-xs font-bold">내 편집본</h3><p className="mt-1 text-[11px] font-semibold">{conflict.local.title || '제목 없음'}</p><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5">{conflict.local.text}</pre></section><section className="rounded-xl border border-outline-variant/20 p-3"><h3 className="text-xs font-bold">현재 저장본</h3>{conflict.current ? <><p className="mt-1 text-[11px] font-semibold">{conflict.current.source.title}</p><p className="text-[10px] text-on-surface-variant">{formatDate(conflict.current.source.updatedAt)}</p><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5">{conflict.current.source.text}</pre></> : <p className="mt-2 text-xs text-on-surface-variant">현재본을 불러오지 못했습니다. 내 수정본은 계속 보관됩니다.</p>}</section></div><div className="mt-4 flex flex-wrap justify-end gap-2"><button type="button" onClick={startCopyAfterConflict} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary">내 수정본을 새 노트로 저장</button>{conflict.current && <button type="button" onClick={useCurrentVersion} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs font-semibold">현재 저장본 열기</button>}<button type="button" onClick={() => void saveNow()} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs font-semibold">다시 저장 시도</button></div></div></div>}
    {recoveryCompare && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3"><div role="dialog" aria-modal="true" aria-label="임시 복구본 비교" className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-5 shadow-ambient"><div className="flex items-start justify-between gap-3"><div><h2 className="text-base font-bold">임시 복구본 비교</h2><p className="mt-1 text-xs text-on-surface-variant">저장된 현재본과 비교한 뒤 복구본을 편집기에 가져옵니다. 휴지통 기록은 복구본만으로 다시 만들지 않습니다.</p></div><button type="button" onClick={() => setRecoveryCompare(null)} aria-label="복구 비교 닫기" className="rounded-lg p-2 hover:bg-surface-container"><X size={15} /></button></div><div className="mt-4 grid gap-3 md:grid-cols-2"><section className="rounded-xl border border-outline-variant/20 p-3"><h3 className="text-xs font-bold">저장된 현재본</h3>{recoveryCompare.current ? <><p className="mt-1 text-[11px] font-semibold">{recoveryCompare.current.source.title}</p><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5">{recoveryCompare.current.source.text}</pre></> : <p className="mt-2 text-xs text-on-surface-variant">연결된 저장본이 없습니다. 임시 복구본만으로 원래 노트나 휴지통 항목을 자동 생성하지 않습니다.</p>}</section><section className="rounded-xl border border-tertiary/25 bg-tertiary-container/15 p-3"><h3 className="text-xs font-bold">복구할 편집본 · {formatDate(recoveryCompare.item.updatedAt)}</h3><p className="mt-1 text-[11px] font-semibold">{recoveryCompare.item.title || '제목 없음'}</p><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5">{recoveryCompare.item.text}</pre></section></div><div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => void discardRecovery(recoveryCompare.item.id).then(() => setRecoveryCompare(null))} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs">복구본 삭제</button><button type="button" onClick={() => restoreRecoveryIntoEditor(recoveryCompare.item, recoveryCompare.current)} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary">복구본으로 열기</button></div></div></div>}
    {closePrompt && <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-3"><div role="dialog" aria-modal="true" aria-label="저장하지 않은 편집" className="w-full max-w-lg rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-5 shadow-ambient"><h2 className="text-base font-bold">저장되지 않은 수정이 있습니다</h2><p className="mt-2 text-xs leading-5 text-on-surface-variant">먼저 저장을 다시 시도할 수 있습니다. 저장이 계속 실패하면 임시 복구본을 보관한 뒤 닫거나 편집을 계속하세요.</p><div className="mt-4 flex flex-wrap justify-end gap-2"><button type="button" onClick={() => setClosePrompt(false)} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs font-semibold">계속 편집</button><button type="button" onClick={() => void saveNow().then((ok) => { if (ok) { setClosePrompt(false); closeReady.current = true; window.dispatchEvent(new Event('pagedock-close-ready')); } })} className="rounded-lg border border-outline-variant/30 px-3 py-2 text-xs font-semibold">저장 재시도</button><button type="button" onClick={() => void writeRecovery().then((ok) => { if (ok) { setClosePrompt(false); closeReady.current = true; window.dispatchEvent(new Event('pagedock-close-ready')); } })} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-on-primary">복구본 보관 후 닫기</button></div></div></div>}
  </div>;
}
