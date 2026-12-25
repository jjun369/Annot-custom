'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image } from '@/navigation';
import {
  AlertTriangle,
  BookOpenText,
  Check,
  Download,
  FileInput,
  Inbox,
  ImagePlus,
  Loader2,
  Merge,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Upload,
  X,
} from 'lucide-react';
import { useRouter } from '@/navigation';

import { KnowledgeConflictCard } from '@/components/knowledge/KnowledgeConflictCard';
import { KnowledgeFolderCard } from '@/components/knowledge/KnowledgeFolderCard';
import { FolderDestination } from '@/components/notes/FolderDestination';
import { MergedMarkdownExportDialog } from '@/components/knowledge/MergedMarkdownExportDialog';
import { KnowledgeLinks } from '@/components/knowledge/KnowledgeLinks';
import { KnowledgeNoteMarkdown, KnowledgeNoteText } from '@/components/knowledge/KnowledgeNoteMarkdown';
import { NoteRecordActions } from '@/components/common/NoteRecordActions';
import { NoteEditor } from '@/components/common/NoteEditor';
import { RecordTrashButton, TrashedRecordNotice } from '@/components/common/RecordTrash';
import { KnowledgeReviewCard } from '@/components/knowledge/KnowledgeReviewCard';
import { KnowledgeSplitDialog, type SplitDialogSegment } from '@/components/knowledge/KnowledgeSplitDialog';
import { KnowledgeWikiPanel } from '@/components/knowledge/KnowledgeWikiPanel';
import { LocalSearch } from '@/components/knowledge/LocalSearch';
import { AppHeader } from '@/components/layout/AppHeader';
import type { CodexSetupStatus } from '@/lib/codex-setup';
import { isKnowledgeChatGptOAuth } from '@/lib/knowledge-auth';
import type { KnowledgeModelCatalog } from '@/lib/knowledge-models';
import { hasKnowledgeMarkdown, recordDisplayTitle, recordPreview } from '@/lib/knowledge-markdown';
import { KNOWLEDGE_MANUAL_PROVENANCE_OPTIONS, KNOWLEDGE_PROVENANCE_LABELS } from '@/lib/knowledge-provenance';
import { normalizeKnowledgeText, splitKnowledgeText } from '@/lib/knowledge-split';
import type {
  KnowledgeFolderPreview,
  KnowledgeFolderScanResult,
  PendingKnowledgeFile,
} from '@/lib/knowledge-folder';
import type { KnowledgeImportSettings, KnowledgeImportSettingsSummary } from '@/lib/knowledge-import-settings';
import type {
  CaptureKnowledgeResult,
  KnowledgeConflict,
  KnowledgeNote,
  KnowledgeProvenance,
  KnowledgeProvenanceKind,
  KnowledgeRevisionTrashItem,
  KnowledgeSnapshot,
  KnowledgeStoreInfo,
  KnowledgeTopic,
} from '@/lib/knowledge-store';
import { buildKnowledgeSourceReaderUrl, knowledgeProvenanceLabel, searchKnowledgeRecords, type KnowledgeRetrievalFilter } from '@/lib/knowledge-retrieval';
import type { ChatSourceContext, TreeNode } from '@/types';

type View = 'inbox' | 'review' | 'conflicts' | 'wiki';
type KnowledgePagePayload = KnowledgeSnapshot & { storeInfo: KnowledgeStoreInfo };
type ManualFileInput = { text: string; sourceName: string; sizeBytes: number };
type SplitPreviewState = {
  kind: 'manual' | 'folder';
  sourceName: string;
  relativePath?: string;
  expectedHash?: string;
  text?: string;
  charCount: number;
  segments: SplitDialogSegment[];
  segmentTexts: string[];
  warnings: string[];
};

const EMPTY: KnowledgeSnapshot = { version: 2, notes: [], topics: [], reviews: [], conflicts: [] };
const EMPTY_STORE_INFO: KnowledgeStoreInfo = { activeBytes: 0, revisionTrashBytes: 0, revisionTrashCount: 0 };
const DRAFT_KEY = 'pagedock-knowledge-draft';
const MAX_NOTE_CHARS = 100_000;
const PAGE_SIZE = 20;

class KnowledgeApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'KnowledgeApiError';
  }
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new KnowledgeApiError(body.error || '요청을 처리하지 못했습니다.', response.status);
  return body;
}

function dateLabel(value: string): string {
  return new Date(value).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
}

function isOriginDate(value: string): boolean {
  return /^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/.test(value);
}

function KnowledgeNoteAttachments({ note }: { note: KnowledgeNote }) {
  if (!note.attachments?.length) return null;
  return <div className="mt-3 grid gap-2 sm:grid-cols-2">{note.attachments.map((attachment) => (
    <Image key={attachment.id} src={`/api/knowledge/image-asset?noteId=${encodeURIComponent(note.id)}&assetId=${attachment.id}`}
      alt={`${note.title || '이미지 메모'} 첨부 그림`} width={1200} height={900} unoptimized
      className="h-auto max-h-64 w-full rounded-xl border border-outline-variant/20 bg-surface-container-low object-contain" />
  ))}</div>;
}

export default function KnowledgePage() {
  const router = useRouter();
  const [data, setData] = useState<KnowledgeSnapshot>(EMPTY);
  const [view, setView] = useState<View>('inbox');
  const [noteText, setNoteText] = useState('');
  const [notePreview, setNotePreview] = useState(false);
  const [noteImage, setNoteImage] = useState<File | null>(null);
  const [noteProvenanceKind, setNoteProvenanceKind] = useState<KnowledgeProvenanceKind>('general_note');
  const [noteOriginDate, setNoteOriginDate] = useState('');
  const [noteFolderId, setNoteFolderId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [codexStatus, setCodexStatus] = useState<CodexSetupStatus | null>(null);
  const [authCheckError, setAuthCheckError] = useState('');
  const [modelCatalog, setModelCatalog] = useState<KnowledgeModelCatalog | null>(null);
  const [modelChoice, setModelChoice] = useState('auto');
  const [modelBusy, setModelBusy] = useState(false);
  const [modelError, setModelError] = useState('');
  const [rejectedModel, setRejectedModel] = useState<string | null>(null);
  const [storeInfo, setStoreInfo] = useState<KnowledgeStoreInfo>(EMPTY_STORE_INFO);
  const [revisionTrash, setRevisionTrash] = useState<KnowledgeRevisionTrashItem[]>([]);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [sourceSearch, setSourceSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<KnowledgeRetrievalFilter>('all');
  const [selectedSourceNoteId, setSelectedSourceNoteId] = useState<string | null>(null);
  const [openedInboxNoteId, setOpenedInboxNoteId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [inboxVisible, setInboxVisible] = useState(PAGE_SIZE);
  const [reviewVisible, setReviewVisible] = useState(PAGE_SIZE);
  const [topicVisible, setTopicVisible] = useState(50);
  const [folderDirectory, setFolderDirectory] = useState<string | null>(null);
  const [folderAvailable, setFolderAvailable] = useState(false);
  const [folderLastScanAt, setFolderLastScanAt] = useState<string | undefined>();
  const [folderPending, setFolderPending] = useState<PendingKnowledgeFile[]>([]);
  const [folderBusy, setFolderBusy] = useState(false);
  const [splitPreview, setSplitPreview] = useState<SplitPreviewState | null>(null);
  const [manualQueue, setManualQueue] = useState<ManualFileInput[]>([]);
  const [splitBusy, setSplitBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [mergedExportOpen, setMergedExportOpen] = useState(false);
  const stopBatch = useRef(false);
  const activeRequest = useRef<AbortController | null>(null);
  const draftLoaded = useRef(false);
  const imageInput = useRef<HTMLInputElement | null>(null);
  const noteEditor = useRef<HTMLTextAreaElement | null>(null);
  const notePreviewButton = useRef<HTMLButtonElement | null>(null);
  const evidenceNavigationApplied = useRef(false);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const snapshot = await responseJson<KnowledgePagePayload>(await fetch('/api/knowledge', { cache: 'no-store', signal }));
    setData(snapshot);
    setStoreInfo(snapshot.storeInfo);
    if (!evidenceNavigationApplied.current) {
      evidenceNavigationApplied.current = true;
      const params = new URLSearchParams(window.location.search);
      const note = params.get('note');
      const topic = params.get('topic');
      if (note) {
        setView('wiki'); setSelectedSourceNoteId(note); setSelectedTopicId(null); return;
      }
      if (topic && snapshot.topics.some((item) => item.id === topic)) {
        setView('wiki'); setSelectedSourceNoteId(null); setSelectedTopicId(topic); return;
      }
      if (topic) {
        setView('wiki');
        setMessage({ text: '연결된 위키나 원본 메모를 현재 라이브러리에서 찾지 못했습니다.', error: true });
        return;
      }
    }
    setSelectedTopicId((current) => current && snapshot.topics.some((topic) => topic.id === current)
      ? current
      : snapshot.topics[0]?.id ?? null);
  }, []);

  const refreshCodex = useCallback(async () => {
    try {
      const status = await responseJson<CodexSetupStatus>(await fetch('/api/knowledge/auth', { cache: 'no-store' }));
      setCodexStatus(status);
      setAuthCheckError('');
    } catch (error) {
      setAuthCheckError(error instanceof Error ? error.message : '로그인 상태를 확인하지 못했습니다.');
    }
  }, []);

  const refreshModels = useCallback(async (signal?: AbortSignal) => {
    setModelBusy(true);
    setModelError('');
    try {
      const catalog = await responseJson<KnowledgeModelCatalog>(await fetch('/api/knowledge/models', { cache: 'no-store', signal }));
      if (signal?.aborted) return;
      setModelCatalog(catalog);
      setModelChoice(catalog.selectedId);
    } catch (error) {
      if (signal?.aborted) return;
      setModelCatalog(null);
      setModelError(error instanceof Error ? error.message : '모델 목록을 확인하지 못했습니다.');
    } finally {
      if (!signal?.aborted) setModelBusy(false);
    }
  }, []);

  const refreshRevisionTrash = useCallback(async () => {
    const result = await responseJson<{ items: KnowledgeRevisionTrashItem[] }>(await fetch('/api/knowledge/revision-trash', { cache: 'no-store' }));
    setRevisionTrash(result.items);
  }, []);

  const refreshFolder = useCallback(async (scan: boolean) => {
    const settings = await responseJson<KnowledgeImportSettingsSummary>(await fetch('/api/knowledge/import-folder', { cache: 'no-store' }));
    setFolderDirectory(settings.directory);
    setFolderLastScanAt(settings.lastScanAt);
    setFolderAvailable(Boolean(settings.directory));
    if (!scan || !settings.directory) {
      setFolderPending([]);
      return;
    }
    const result = await responseJson<KnowledgeFolderScanResult>(await fetch('/api/knowledge/import-folder', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'scan' }),
    }));
    setFolderAvailable(result.available);
    setFolderLastScanAt(result.lastScanAt);
    setFolderPending(result.pending);
    if (!result.available) {
      setMessage({ text: '연결된 메모 폴더를 찾지 못했습니다. 폴더를 변경하거나 다시 확인해 주세요.', error: true });
    } else if (result.captured.length || result.duplicates.length) {
      await refresh();
      setMessage({ text: `메모 폴더에서 ${result.captured.length}개를 수집했습니다.${result.duplicates.length ? ` 중복 ${result.duplicates.length}개는 건너뛰었습니다.` : ''}` });
    }
  }, [refresh]);

  useEffect(() => {
    void refresh().catch((error) => setMessage({ text: error.message, error: true }));
    void refreshCodex();
    void refreshFolder(true).catch((error) => setMessage({ text: error.message, error: true }));
    const draft = window.localStorage.getItem(DRAFT_KEY);
    if (draft) {
      setNoteText(draft);
      setNotePreview(hasKnowledgeMarkdown(draft));
    }
    draftLoaded.current = true;
  }, [refresh, refreshCodex, refreshFolder]);

  useEffect(() => {
    if (!draftLoaded.current) return;
    const timer = window.setTimeout(() => {
      if (noteText) window.localStorage.setItem(DRAFT_KEY, noteText);
      else window.localStorage.removeItem(DRAFT_KEY);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [noteText]);

  useEffect(() => {
    if (view === 'wiki') void refreshRevisionTrash().catch(() => undefined);
  }, [refreshRevisionTrash, view]);

  const oauthReady = isKnowledgeChatGptOAuth(codexStatus);
  useEffect(() => {
    if (!oauthReady) return;
    const controller = new AbortController();
    void refreshModels(controller.signal);
    return () => controller.abort();
  }, [oauthReady, refreshModels]);
  const manualModelUnavailable = modelChoice !== 'auto' && (rejectedModel === modelChoice
    || Boolean(modelCatalog && !modelCatalog.models.some(({ id, verified }) => id === modelChoice && verified)));
  const processHint = !oauthReady ? 'Codex에서 ChatGPT에 로그인해 주세요.'
    : modelBusy ? '모델 목록을 확인하고 있습니다.'
    : !modelCatalog ? '모델 목록을 새로고침해 주세요.'
    : manualModelUnavailable ? '다른 모델을 선택해 주세요.'
    : processingId || batchProgress ? '현재 정리가 끝나면 사용할 수 있습니다.' : undefined;
  const canProcessKnowledge = oauthReady && Boolean(modelCatalog) && !modelBusy && !manualModelUnavailable;
  const authNeedsAttention = Boolean(authCheckError);
  const inboxNotes = useMemo(() => data.notes.filter((note) => note.status === 'inbox' || note.status === 'error'), [data.notes]);
  const pendingReviews = useMemo(() => data.reviews.filter((review) => review.status === 'pending'), [data.reviews]);
  const openConflicts = useMemo(() => data.conflicts.filter((conflict) => conflict.status === 'open'), [data.conflicts]);
  const selectedTopic = data.topics.find((topic) => topic.id === selectedTopicId) ?? null;
  const linkTitles = useMemo(() => new Map([
    ...data.topics.map((topic) => [`topic:${topic.id}`, topic.title] as const),
    ...data.notes.map((note) => [`note:${note.id}`, note.title || note.sourceName] as const),
  ]), [data.notes, data.topics]);
  const visibleInboxNotes = inboxNotes.slice(0, inboxVisible);
  const visibleReviews = pendingReviews.slice(0, reviewVisible);
  const visibleTopics = data.topics.slice(0, topicVisible);
  const retrievalResults = useMemo(
    () => searchKnowledgeRecords(data, sourceSearch, sourceFilter),
    [data, sourceFilter, sourceSearch],
  );
  const showRetrievalResults = Boolean(sourceSearch.trim()) || sourceFilter !== 'all';
  const visibleRetrievalResults = retrievalResults.slice(0, topicVisible);

  async function openSource(anchor: ChatSourceContext): Promise<boolean> {
    if (!anchor.documentId || !anchor.page) return false;
    const response = await fetch('/api/workspace/tree', { cache: 'no-store' });
    const root = await responseJson<TreeNode>(response);
    const url = buildKnowledgeSourceReaderUrl(root, anchor);
    if (!url) return false;
    router.push(url);
    return true;
  }

  async function openSourceNote(note: KnowledgeNote, preferredAnchor?: ChatSourceContext): Promise<void> {
    const anchor = preferredAnchor?.documentId && preferredAnchor.page
      ? preferredAnchor
      : note.sourceAnchors?.find((item) => item.documentId && item.page);
    if (!anchor) {
      setMessage({ text: '이 메모에는 PDF 페이지 연결이 없습니다. 저장된 메모와 출처 정보는 그대로 확인할 수 있습니다.', error: true });
      return;
    }
    try {
      const opened = await openSource(anchor);
      if (!opened) setMessage({ text: '연결된 PDF를 현재 라이브러리에서 찾지 못했습니다. 메모의 저장된 페이지 정보는 유지됩니다.', error: true });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'PDF 페이지를 열지 못했습니다.', error: true });
    }
  }

  async function captureInputs(notes: Array<{ text: string; sourceName: string; provenance?: KnowledgeProvenance }>): Promise<boolean> {
    setCaptureBusy(true);
    setMessage(null);
    try {
      const result = await responseJson<CaptureKnowledgeResult>(await fetch('/api/knowledge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes: notes.map((note) => ({ ...note, folderId: noteFolderId })) }),
      }));
      await refresh();
      setMessage({
        text: `${result.captured.length}개 메모를 수집했습니다.${result.duplicates.length ? ` 중복 ${result.duplicates.length}개는 건너뛰었습니다.` : ''}${result.duplicates.some((item) => item.trashed) ? ' 같은 메모가 휴지통에 있으면 복원할 수 있습니다.' : ''}`,
      });
      return true;
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '메모를 저장하지 못했습니다.', error: true });
      return false;
    } finally {
      setCaptureBusy(false);
    }
  }

  async function captureText(): Promise<void> {
    if (!noteText.trim()) return;
    const originDate = noteOriginDate.trim();
    if (originDate && !isOriginDate(originDate)) {
      setMessage({ text: '원본 날짜는 YYYY-MM 또는 YYYY-MM-DD 형식으로 입력해 주세요.', error: true });
      return;
    }
    const provenance = {
      kind: noteProvenanceKind,
      ...(originDate ? { originDate } : {}),
    };
    let captured: boolean;
    if (noteImage) {
      setCaptureBusy(true);
      setMessage(null);
      try {
        const form = new FormData();
        form.set('text', noteText);
        form.set('image', noteImage);
        form.set('provenance', JSON.stringify(provenance));
        if (noteFolderId) form.set('folderId', noteFolderId);
        const result = await responseJson<CaptureKnowledgeResult>(await fetch('/api/knowledge/image-note', {
          method: 'POST', body: form,
        }));
        await refresh();
        setMessage({ text: `${result.captured.length}개 이미지 메모를 수집했습니다.${result.duplicates.length ? ' 같은 그림과 설명은 이미 보관되어 있어 건너뛰었습니다.' : ''}` });
        captured = true;
      } catch (error) {
        setMessage({ text: error instanceof Error ? error.message : '이미지 메모를 저장하지 못했습니다.', error: true });
        captured = false;
      } finally {
        setCaptureBusy(false);
      }
    } else {
      captured = await captureInputs([{
        text: noteText,
        sourceName: '직접 입력',
        provenance,
      }]);
    }
    if (captured) {
      setNoteText('');
      setNotePreview(false);
      setNoteImage(null);
      if (imageInput.current) imageInput.current.value = '';
      window.localStorage.removeItem(DRAFT_KEY);
    }
  }

  function buildManualSplitPreview(input: ManualFileInput): SplitPreviewState {
    const split = splitKnowledgeText(input.text);
    return {
      kind: 'manual',
      sourceName: input.sourceName,
      text: split.normalizedText,
      charCount: split.normalizedText.length,
      segments: split.segments.map((segment) => ({ title: segment.title, charCount: segment.text.length, preview: segment.text.slice(0, 240), hardSplit: segment.hardSplit })),
      segmentTexts: split.segments.map((segment) => segment.text),
      warnings: split.warnings,
    };
  }

  function showNextManualSplit(): void {
    const next = manualQueue[0];
    setManualQueue((queue) => queue.slice(1));
    setSplitPreview(next ? buildManualSplitPreview(next) : null);
  }

  async function captureFiles(files: FileList | File[]): Promise<void> {
    const candidates = Array.from(files).filter((file) => /\.(?:txt|md|markdown)$/i.test(file.name));
    if (!candidates.length) {
      setMessage({ text: '현재는 .txt, .md, .markdown 파일을 가져올 수 있습니다.', error: true });
      return;
    }
    const tooLarge = candidates.find((file) => file.size > 500_000);
    if (tooLarge) {
      setMessage({ text: `${tooLarge.name} 파일이 너무 큽니다. 파일 하나는 500KB 이하로 나눠 주세요.`, error: true });
      return;
    }
    const inputs = (await Promise.all(candidates.map(async (file) => ({ text: normalizeKnowledgeText(await file.text()), sourceName: file.name, sizeBytes: file.size })))).filter((input) => input.text.length > 0);
    if (!inputs.length) {
      setMessage({ text: '비어 있는 메모 파일은 수집하지 않습니다.', error: true });
      return;
    }
    const invalid = inputs.find((input) => input.text.includes('\uFFFD'));
    if (invalid) {
      setMessage({ text: `${invalid.sourceName} 파일을 UTF-8 텍스트로 읽지 못했습니다. 파일을 UTF-8로 저장한 뒤 다시 시도해 주세요.`, error: true });
      return;
    }
    const small = inputs.filter((input) => splitKnowledgeText(input.text).segments.length === 1 && input.text.length <= 20_000);
    const long = inputs.filter((input) => !small.includes(input));
    if (small.length && !(await captureInputs(small.map(({ text, sourceName }) => ({ text, sourceName }))))) return;
    if (long.length) {
      setManualQueue(long.slice(1));
      setSplitPreview(buildManualSplitPreview(long[0]));
    }
  }

  async function chooseKnowledgeFolder(): Promise<void> {
    if (!window.pageDockDesktop) {
      setMessage({ text: '메모 폴더 선택은 설치형 PageDock에서 사용할 수 있습니다.', error: true });
      return;
    }
    const selected = await window.pageDockDesktop.selectDirectory();
    if (!selected) return;
    setFolderBusy(true);
    try {
      await responseJson<KnowledgeImportSettings>(await fetch('/api/knowledge/import-folder', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: selected }),
      }));
      setFolderDirectory(selected);
      await refreshFolder(true);
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '메모 폴더를 연결하지 못했습니다.', error: true });
    } finally {
      setFolderBusy(false);
    }
  }

  async function disconnectKnowledgeFolder(): Promise<void> {
    if (!window.confirm('메모 폴더 연결을 해제할까요? 이미 수집한 메모는 그대로 남습니다.')) return;
    setFolderBusy(true);
    try {
      await responseJson(await fetch('/api/knowledge/import-folder', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: null }),
      }));
      setFolderDirectory(null);
      setFolderAvailable(false);
      setFolderPending([]);
      setFolderLastScanAt(undefined);
      setMessage({ text: '메모 폴더 연결을 해제했습니다. 수집한 메모는 보존됩니다.' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '메모 폴더 연결을 해제하지 못했습니다.', error: true });
    } finally {
      setFolderBusy(false);
    }
  }

  async function previewKnowledgeFolderFile(file: PendingKnowledgeFile): Promise<void> {
    setFolderBusy(true);
    try {
      const result = await responseJson<KnowledgeFolderPreview>(await fetch('/api/knowledge/import-folder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'preview', relativePath: file.relativePath }),
      }));
      setSplitPreview({
        kind: 'folder',
        sourceName: result.relativePath,
        relativePath: result.relativePath,
        expectedHash: result.contentHash,
        charCount: result.charCount,
        segments: result.segments,
        segmentTexts: [],
        warnings: result.warnings,
      });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '긴 메모를 미리 보지 못했습니다.', error: true });
    } finally {
      setFolderBusy(false);
    }
  }

  async function importSplitPreview(mode: 'single' | 'split'): Promise<void> {
    if (!splitPreview) return;
    setSplitBusy(true);
    try {
      if (splitPreview.kind === 'folder' && splitPreview.relativePath && splitPreview.expectedHash) {
        const result = await responseJson<{ captured: Array<unknown>; duplicates: Array<unknown> }>(await fetch('/api/knowledge/import-folder', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import', relativePath: splitPreview.relativePath, expectedHash: splitPreview.expectedHash, mode }),
        }));
        setFolderPending((pending) => pending.filter((item) => item.relativePath !== splitPreview.relativePath));
        await refresh();
        setMessage({ text: `${result.captured.length}개 긴 메모 조각을 수집했습니다.${result.duplicates.length ? ` 중복 ${result.duplicates.length}개는 건너뛰었습니다.` : ''}` });
        setSplitPreview(null);
      } else if (splitPreview.text) {
        const inputs = mode === 'single'
          ? [{ text: splitPreview.text, sourceName: splitPreview.sourceName }]
          : splitPreview.segmentTexts.map((text, index) => ({ text, sourceName: `${splitPreview.sourceName} · ${index + 1}/${splitPreview.segmentTexts.length}` }));
        if (await captureInputs(inputs)) {
          setSplitPreview(null);
          showNextManualSplit();
        }
      }
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '긴 메모를 수집하지 못했습니다.', error: true });
    } finally {
      setSplitBusy(false);
    }
  }

  async function exportKnowledge(mode: 'snapshot' | 'mirror' = 'snapshot'): Promise<void> {
    if (!window.pageDockDesktop) {
      setMessage({ text: 'Markdown 내보내기는 설치형 PageDock에서 사용할 수 있습니다.', error: true });
      return;
    }
    const destination = await window.pageDockDesktop.selectDirectory();
    if (!destination) return;
    setExportBusy(true);
    try {
      const result = await responseJson<{ directory: string; topicCount: number; conflictCount?: number; manifest?: string }>(await fetch('/api/knowledge/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destination, mode }),
      }));
      const conflicts = result.conflictCount ? ` 외부 파일 ${result.conflictCount}개를 보존하고 별도 사본을 만들었습니다.` : '';
      const manifest = result.manifest ? ` 목록 ${result.manifest}` : '';
      setMessage({ text: `${result.topicCount}개 위키를 Markdown으로 내보냈습니다 (${result.directory}).${conflicts}${manifest}` });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Markdown을 내보내지 못했습니다.', error: true });
    } finally {
      setExportBusy(false);
    }
  }

  async function loginCodex(): Promise<void> {
    setLoginBusy(true);
    setMessage({ text: '브라우저에서 ChatGPT OAuth 로그인을 완료해 주세요.' });
    try {
      const status = await responseJson<CodexSetupStatus>(await fetch('/api/runtime/codex', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login' }),
      }));
      setCodexStatus(status);
      setAuthCheckError('');
      setMessage(status.authMethod === 'ChatGPT'
        ? { text: 'ChatGPT OAuth가 연결됐습니다.' }
        : { text: '로그인은 됐지만 ChatGPT OAuth가 아닙니다. API key 인증은 지식 정리에 사용할 수 없습니다.', error: true });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Codex 로그인에 실패했습니다.', error: true });
    } finally {
      setLoginBusy(false);
    }
  }

  async function saveModelChoice(model: string) {
    if (!model || !modelCatalog || modelBusy) return;
    setModelBusy(true);
    try {
      await responseJson(await fetch('/api/library/preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ knowledgeModel: model }),
      }));
      setModelChoice(model);
      setModelError('');
    } catch (error) {
      setModelError(error instanceof Error ? error.message : '모델 선택을 저장하지 못했습니다.');
    } finally {
      setModelBusy(false);
    }
  }

  async function processOne(noteId: string, navigate = true): Promise<boolean> {
    if (!oauthReady) {
      setMessage({ text: 'ChatGPT OAuth 로그인이 필요합니다. API key 인증은 사용할 수 없습니다.', error: true });
      return false;
    }
    if (!canProcessKnowledge) return false;
    const controller = new AbortController();
    activeRequest.current = controller;
    setProcessingId(noteId);
    try {
      await responseJson(await fetch('/api/knowledge/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId, model: modelChoice }),
        signal: controller.signal,
      }));
      setAuthCheckError('');
      await refresh();
      if (navigate) {
        setView('review');
        setMessage({ text: '변경안이 준비됐습니다. 차이를 확인한 뒤 반영하세요.' });
      }
      return true;
    } catch (error) {
      await refresh();
      if (error instanceof KnowledgeApiError && error.status === 401) {
        setAuthCheckError('AI 실행 전에 ChatGPT OAuth 연결을 다시 확인해 주세요. 자동으로 로그아웃하지는 않았습니다.');
      }
      if (error instanceof KnowledgeApiError && error.status === 409 && modelChoice !== 'auto') {
        setRejectedModel(modelChoice);
        void refreshModels();
      }
      setMessage(error instanceof Error && error.name === 'AbortError'
        ? { text: '현재 AI 정리 초안을 취소했습니다. 원본 메모는 모아둔 메모에 그대로 남습니다.' }
        : { text: error instanceof Error ? error.message : '분석하지 못했습니다.', error: true });
      return false;
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
      setProcessingId(null);
    }
  }

  function cancelCurrent(): void {
    stopBatch.current = true;
    activeRequest.current?.abort();
  }

  async function processBatch(notes: typeof inboxNotes): Promise<void> {
    if (!canProcessKnowledge || !notes.length) return;
    stopBatch.current = false;
    setBatchProgress({ done: 0, total: notes.length });
    let completed = 0;
    let failed = false;
    for (const note of notes) {
      if (stopBatch.current) break;
      const success = await processOne(note.id, false);
      if (!success) {
        failed = true;
        break;
      }
      completed += 1;
      setBatchProgress({ done: completed, total: notes.length });
    }
    setBatchProgress(null);
    await refresh();
    if (failed && !stopBatch.current) return;
    setView('review');
    setMessage({ text: stopBatch.current ? `${completed}개 처리 후 중지했습니다.` : `${completed}개 메모의 변경안 생성을 마쳤습니다.` });
  }

  async function processEverything(): Promise<void> {
    if (inboxNotes.length > 20 && !window.confirm(`${inboxNotes.length}개 메모를 모두 순서대로 정리할까요? 오류가 발생하면 그 자리에서 중지합니다.`)) return;
    await processBatch(inboxNotes);
  }

  async function saveReview(reviewId: string, update: { title: string; proposedSummary: string; proposedBodyMarkdown: string }): Promise<void> {
    setReviewBusyId(reviewId);
    try {
      await responseJson(await fetch('/api/knowledge/reviews', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewId, update }),
      }));
      await refresh();
      setMessage({ text: '수정한 변경안을 저장했습니다.' });
    } finally {
      setReviewBusyId(null);
    }
  }

  async function resolveReview(reviewId: string, decision: 'accept' | 'reject'): Promise<void> {
    setReviewBusyId(reviewId);
    try {
      const result = await responseJson<{ topic?: KnowledgeTopic; conflict?: KnowledgeConflict }>(await fetch('/api/knowledge/reviews', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewId, decision }),
      }));
      await refresh();
      if (result.topic) setSelectedTopicId(result.topic.id);
      if (result.conflict) setView('conflicts');
      setMessage({ text: result.conflict ? '현재 위키는 바꾸지 않고 충돌함에 등록했습니다.' : decision === 'accept' ? '변경안을 위키에 반영했습니다.' : '변경안을 보류했습니다.' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '변경안을 처리하지 못했습니다.', error: true });
    } finally {
      setReviewBusyId(null);
    }
  }

  async function closeConflict(
    conflictId: string,
    status: 'resolved' | 'dismissed',
    resolutionNote: string,
  ): Promise<void> {
    await responseJson(await fetch('/api/knowledge/conflicts', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conflictId, status, resolutionNote }),
    }));
    await refresh();
    setMessage({ text: status === 'resolved' ? '충돌을 해결됨으로 표시했습니다.' : '관련 없는 충돌로 보관했습니다.' });
  }

  async function restoreRevision(topic: KnowledgeTopic, revision: number): Promise<void> {
    if (!window.confirm(`'${topic.title}' 문서를 버전 ${revision} 내용으로 복원할까요? 현재 상태도 이력에 남습니다.`)) return;
    const result = await responseJson<{ topic: KnowledgeTopic }>(await fetch('/api/knowledge/topics', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topicId: topic.id, revision }),
    }));
    await refresh();
    setSelectedTopicId(result.topic.id);
    setMessage({ text: `버전 ${revision}의 내용으로 새 버전 ${result.topic.revision}을 만들었습니다.` });
  }

  async function editTopic(
    topic: KnowledgeTopic,
    update: { title: string; summary: string; bodyMarkdown: string; changeNote: string },
  ): Promise<void> {
    const result = await responseJson<{ topic: KnowledgeTopic }>(await fetch('/api/knowledge/topics', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'edit', topicId: topic.id, update: { ...update, expectedRevision: topic.revision } }),
    }));
    await refresh();
    setSelectedTopicId(result.topic.id);
    setMessage({ text: `직접 수정 내용을 버전 ${result.topic.revision}로 저장했습니다.` });
  }

  async function requestTopicReview(topic: KnowledgeTopic): Promise<void> {
    await responseJson<{ topic: KnowledgeTopic }>(await fetch('/api/knowledge/topics', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request-review', topicId: topic.id, reason: 'manual' }),
    }));
    await refresh();
    setMessage({ text: '본문을 바꾸지 않고 재검토 대상으로 표시했습니다.' });
  }

  async function completeTopicReview(topic: KnowledgeTopic): Promise<void> {
    await responseJson<{ topic: KnowledgeTopic }>(await fetch('/api/knowledge/topics', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'complete-review', topicId: topic.id }),
    }));
    await refresh();
    setMessage({ text: '본문이나 revision을 바꾸지 않고 내가 검토한 시점만 기록했습니다.' });
  }

  async function trashRevision(topic: KnowledgeTopic, revision: number): Promise<void> {
    if (!window.confirm(`'${topic.title}'의 버전 ${revision}을 휴지통으로 옮길까요? 휴지통에서 다시 복원할 수 있습니다.`)) return;
    await responseJson(await fetch('/api/knowledge/revision-trash', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topicId: topic.id, revision }),
    }));
    await Promise.all([refresh(), refreshRevisionTrash()]);
    setMessage({ text: `버전 ${revision}을 휴지통으로 옮겼습니다.` });
  }

  async function restoreTrashRevision(trashId: string): Promise<void> {
    await responseJson(await fetch('/api/knowledge/revision-trash', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashId }),
    }));
    await Promise.all([refresh(), refreshRevisionTrash()]);
    setMessage({ text: '버전을 휴지통에서 되돌렸습니다.' });
  }

  async function deleteTrashRevision(trashId: string): Promise<void> {
    if (!window.confirm('이 버전을 영구 삭제할까요? 이 작업은 되돌릴 수 없습니다.')) return;
    await responseJson(await fetch('/api/knowledge/revision-trash', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashId }),
    }));
    await Promise.all([refresh(), refreshRevisionTrash()]);
    setMessage({ text: '버전을 영구 삭제했습니다.' });
  }

  function formatBytes(value: number): string {
    if (value < 1024) return `${value}B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}KB`;
    return `${(value / 1024 / 1024).toFixed(1)}MB`;
  }

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-background text-on-surface">
    <AppHeader active="knowledge" actions={<RecordTrashButton onRestore={refresh} />} />
      <div className="flex min-h-0 flex-1">
        <aside className="w-60 shrink-0 border-r border-outline-variant/25 bg-surface-container-lowest p-3">
          <div className="px-2 pb-3 pt-2"><div className="text-[11px] font-bold tracking-[0.12em] text-primary">검토함 · 정리 노트</div><h1 className="mt-1 text-lg font-bold">지식 노트</h1><p className="mt-1 text-xs leading-5 text-on-surface-variant">모아둔 메모를 확인하고, 승인한 내용만 정리 노트에 반영합니다.</p></div>
          <nav className="space-y-1">{([
            ['inbox', '모아둔 메모', Inbox, inboxNotes.length],
            ['review', '확인할 제안', Merge, pendingReviews.length],
            ['conflicts', '서로 다른 기록', AlertTriangle, openConflicts.length],
            ['wiki', '정리된 노트', BookOpenText, data.topics.length],
          ] as const).map(([id, label, Icon, count]) => <button key={id} onClick={() => setView(id)} className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold ${view === id ? 'bg-primary-container text-primary' : 'text-on-surface-variant hover:bg-surface-container'}`}><Icon size={15} /><span className="flex-1 text-left">{label}</span><span className="rounded-full bg-white px-2 py-0.5 text-[10px]">{count}</span></button>)}</nav>
          <details className={`mt-6 rounded-xl border p-3 text-[10px] leading-5 ${authNeedsAttention ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-outline-variant/25 bg-surface-container-low text-on-surface-variant'}`}>
            <summary className="flex cursor-pointer items-center gap-1.5 font-bold"><ShieldCheck size={13} />AI 참고 범위</summary>
            <div className="mt-2">
              <div className="font-semibold">{authNeedsAttention ? 'AI 연결 확인 필요' : oauthReady ? '원격 AI 연결됨' : codexStatus?.authMethod === 'API key' ? '원격 AI 사용 불가' : '원격 AI는 필요할 때 연결'}</div>
              <p className="mt-1">{authNeedsAttention ? authCheckError : oauthReady ? '원격 AI로 정리 초안을 만들 때만 선택한 원문과 관련 후보 메모가 OpenAI 모델에 전달됩니다.' : '메모 보관과 검토는 로컬에서 계속 사용할 수 있습니다. AI 초안이 필요할 때만 ChatGPT OAuth를 연결하세요.'}</p>
              <div className="mt-2 grid gap-1.5"><button onClick={() => void refreshCodex()} className="w-full rounded-lg bg-surface-container-lowest px-3 py-2 font-bold text-on-surface">AI 연결 상태 확인</button>{!oauthReady && codexStatus?.installed && <button onClick={() => void loginCodex()} disabled={loginBusy} className="w-full rounded-lg bg-primary px-3 py-2 font-bold text-on-primary disabled:opacity-40">{loginBusy ? '로그인 기다리는 중…' : '원격 AI 연결'}</button>}</div>
              <div className="mt-3 border-t border-outline-variant/20 pt-2">저장소 · 활성 {formatBytes(storeInfo.activeBytes)} · 버전 휴지통 {storeInfo.revisionTrashCount}개 ({formatBytes(storeInfo.revisionTrashBytes)})</div>
            </div>
          </details>
        </aside>

        <section className="min-w-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-6xl p-6 lg:p-8">
          {message && <div role="status" aria-live="polite" className={`mb-5 flex items-center gap-2 rounded-xl px-4 py-3 text-xs ${message.error ? 'bg-red-50 text-error' : 'bg-primary-container text-primary'}`}>{message.error ? <AlertTriangle size={14} /> : <Check size={14} />}{message.text}<button onClick={() => setMessage(null)} className="ml-auto" aria-label="알림 닫기"><X size={13} /></button></div>}

          {view === 'inbox' && <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(340px,0.75fr)]">
            <section><h2 className="text-xl font-bold">모아둔 메모</h2><p className="mt-1 text-xs text-on-surface-variant">정리 전 개인 기록입니다. 원본은 그대로 보관되며, 정리 노트에는 확인하고 승인한 내용만 반영됩니다.</p>
              <div onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void captureFiles(event.dataTransfer.files); }} className="mt-4 rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-4 shadow-sm">
                <p className="mb-3 rounded-lg bg-surface-container-low px-3 py-2 text-[11px] leading-5 text-on-surface-variant">이 메모와 첨부 그림은 이 PC의 로컬 수집함에 저장됩니다. <strong className="font-semibold text-on-surface">AI로 자동 전송되지 않습니다.</strong></p>
                <div className="mb-2 flex gap-1.5" role="group" aria-label="메모 입력 표시 방식">
                  <button type="button" aria-pressed={!notePreview} onClick={() => {
                    setNotePreview(false);
                    requestAnimationFrame(() => noteEditor.current?.focus());
                  }} className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${!notePreview ? 'bg-primary-container text-primary' : 'text-on-surface-variant'}`}>원문 편집</button>
                  <button ref={notePreviewButton} type="button" aria-pressed={notePreview} disabled={!noteText.trim()} onClick={() => setNotePreview(true)} className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold disabled:opacity-40 ${notePreview ? 'bg-primary-container text-primary' : 'text-on-surface-variant'}`}>Markdown 미리보기</button>
                </div>
                {notePreview ? <div className="min-h-48 max-h-96 overflow-auto rounded-lg border border-outline-variant/25 px-3 py-2"><KnowledgeNoteMarkdown text={noteText} /></div> :
                  <textarea ref={noteEditor} aria-label="메모 원문" value={noteText} onChange={(event) => setNoteText(event.target.value)} onPaste={(event) => {
                    const markdown = event.clipboardData.getData('text/markdown');
                    const pasted = markdown.trim() ? markdown : event.clipboardData.getData('text/plain');
                    if (!markdown.trim() && !hasKnowledgeMarkdown(pasted)) return;
                    const { value, selectionStart, selectionEnd } = event.currentTarget;
                    const remaining = MAX_NOTE_CHARS - (value.length - (selectionEnd - selectionStart));
                    if (remaining <= 0) return;
                    event.preventDefault();
                    setNoteText(value.slice(0, selectionStart) + pasted.slice(0, remaining) + value.slice(selectionEnd));
                    setNotePreview(true);
                    requestAnimationFrame(() => notePreviewButton.current?.focus());
                  }} placeholder="텍스트를 입력하거나 Markdown을 붙여넣으세요…" className="h-48 w-full resize-y bg-transparent text-sm leading-7 outline-none placeholder:text-outline" maxLength={MAX_NOTE_CHARS} />}
                <div className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-outline-variant/20 pt-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="block text-[10px] font-semibold text-on-surface-variant">출처 유형
                      <select value={noteProvenanceKind} onChange={(event) => setNoteProvenanceKind(event.target.value as KnowledgeProvenanceKind)} className="mt-1 block h-8 rounded-lg border border-outline-variant/30 bg-white px-2 text-[11px] text-on-surface outline-none">
                        {KNOWLEDGE_MANUAL_PROVENANCE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    </label>
                    <label className="block text-[10px] font-semibold text-on-surface-variant">날짜 (선택)
                      <input value={noteOriginDate} onChange={(event) => setNoteOriginDate(event.target.value)} maxLength={10} placeholder="YYYY-MM-DD" className="mt-1 h-8 w-32 rounded-lg border border-outline-variant/30 bg-white px-2 text-[11px] text-on-surface outline-none" />
                    </label>
                  </div>
                  <p className="w-full text-[10px] leading-4 text-on-surface-variant">{KNOWLEDGE_MANUAL_PROVENANCE_OPTIONS.find((option) => option.value === noteProvenanceKind)?.description}. 출처 유형은 어디서 온 정보인지 나타내며 사실 여부나 신뢰도를 뜻하지 않습니다. 그림은 PNG/JPEG 10MB 이하 한 장만 붙일 수 있고, 설명 텍스트만 원격 AI 정리 대상으로 선택할 수 있습니다.</p>
                  <FolderDestination value={noteFolderId} onChange={setNoteFolderId} disabled={captureBusy || splitBusy} />
                  <div className="flex flex-wrap items-center justify-end gap-2"><span className="text-[10px] text-outline">{noteText.length.toLocaleString()}자 · 입력 중인 초안은 이 PC에 자동 저장됩니다</span><label className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-surface-container px-3 py-2.5 text-xs font-bold"><ImagePlus size={14} />{noteImage ? `그림 첨부됨 · ${noteImage.name}` : '그림 첨부'}<input ref={imageInput} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(event) => { setNoteImage(event.target.files?.[0] ?? null); }} /></label><label className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-surface-container px-3 py-2.5 text-xs font-bold"><Upload size={14} />파일 여러 개<input type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" multiple className="hidden" onChange={(event) => { if (event.target.files) void captureFiles(event.target.files); event.target.value = ''; }} /></label><button onClick={() => void captureText()} disabled={!noteText.trim() || captureBusy} className="flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-on-primary disabled:opacity-40">{captureBusy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}{noteImage ? '이미지 메모 보관' : '메모 보관'}</button></div>
                </div>
              </div>
              <KnowledgeFolderCard
                directory={folderDirectory}
                available={folderAvailable}
                lastScanAt={folderLastScanAt}
                pending={folderPending}
                busy={folderBusy || splitBusy}
                onChoose={() => void chooseKnowledgeFolder()}
                onScan={() => { setFolderBusy(true); void refreshFolder(true).catch((error) => setMessage({ text: error.message, error: true })).finally(() => setFolderBusy(false)); }}
                onDisconnect={() => void disconnectKnowledgeFolder()}
                onPreview={(file) => void previewKnowledgeFolderFile(file)}
              />
            </section>
              <section>
                <div className="mb-3 flex flex-wrap items-end gap-2">
                  <label className="min-w-40 flex-1 text-xs font-semibold">
                    정리 모델
                    <select
                      value={manualModelUnavailable ? '' : modelChoice}
                      onChange={(event) => void saveModelChoice(event.target.value)}
                      disabled={!oauthReady || !modelCatalog || modelBusy || !!processingId || !!batchProgress}
                      className="mt-1 w-full rounded-lg border border-outline-variant/30 bg-surface px-2 py-1.5 text-xs"
                    >
                      {manualModelUnavailable && <option value="" disabled>모델을 다시 선택하세요</option>}
                      <option value="auto">자동{modelCatalog ? ` · ${modelCatalog.models.find(({ id }) => id === modelCatalog.recommendedId)?.label ?? modelCatalog.recommendedId}` : ''}</option>
                      {modelCatalog?.models.map(({ id, label, verified }) => <option key={id} value={id} disabled={!verified || id === rejectedModel}>{verified ? label : `${label} · PC에만 기록됨`}</option>)}
                    </select>
                  </label>
                  <button type="button" disabled={!oauthReady || modelBusy || !!processingId || !!batchProgress} onClick={() => { setRejectedModel(null); void refreshModels(); }} className="rounded-lg bg-surface-container px-3 py-1.5 text-xs font-semibold disabled:opacity-40">
                    {modelBusy ? '확인 중…' : '모델 목록 새로고침'}
                  </button>
                </div>
                {manualModelUnavailable && <p role="status" className="mb-3 text-xs text-error">선택했던 모델을 사용할 수 없습니다. 자동 또는 다른 모델을 선택해 주세요.</p>}
                {modelError && <p role="status" className="mb-3 text-xs text-error">{modelError}</p>}
                {modelCatalog && <p className="mb-3 text-[10px] text-on-surface-variant">Codex 계정 · 사용 가능 {modelCatalog.models.filter((model) => model.verified).length}개 · {new Date(modelCatalog.refreshedAt).toLocaleTimeString()} 확인</p>}
                <div className="flex items-center justify-between gap-3"><div><h2 className="text-sm font-bold">다음으로 정리해 볼 메모 {inboxNotes.length}개</h2><p className="mt-1 text-[10px] text-on-surface-variant">원격 AI는 사용자가 요청할 때만 초안을 제안하며, 확인 전에는 정리된 노트를 바꾸지 않습니다.</p>{batchProgress && <p className="mt-1 text-[10px] text-primary">{batchProgress.done}/{batchProgress.total} 처리 중 · 오류가 나면 자동 중지</p>}</div>{batchProgress ? <div className="flex gap-2"><button onClick={() => { stopBatch.current = true; }} className="rounded-lg bg-surface-container px-3 py-2 text-[10px] font-bold text-on-surface-variant">현재 작업 후 중지</button><button onClick={cancelCurrent} className="flex items-center gap-1 rounded-lg bg-red-50 px-3 py-2 text-[10px] font-bold text-error"><StopCircle size={13} />즉시 취소</button></div> : <div className="flex gap-2"><button onClick={() => void processBatch(inboxNotes.slice(0, 10))} title={!inboxNotes.length ? '먼저 메모를 보관해 주세요.' : processHint} disabled={!canProcessKnowledge || !inboxNotes.length || !!processingId} className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-on-primary disabled:opacity-40"><Sparkles size={13} />원격 AI로 초안 만들기</button>{inboxNotes.length > 10 && <button onClick={() => void processEverything()} title={processHint} disabled={!canProcessKnowledge || !!processingId} className="rounded-lg bg-surface-container px-3 py-2 text-[10px] font-bold text-on-surface-variant disabled:opacity-40">모든 메모의 초안 만들기</button>}</div>}</div>
              <div className="mt-3 space-y-2">
                {visibleInboxNotes.map((note) => {
                  const open = openedInboxNoteId === note.id;
                  return <article key={note.id} className="rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-3">
                    <button type="button" aria-expanded={open} onClick={() => setOpenedInboxNoteId(open ? null : note.id)} className="block w-full min-w-0 text-left">
                      <span className="block truncate text-xs font-bold">{recordDisplayTitle(note.title)}</span>
                      <span className="mt-0.5 block truncate text-[10px] text-outline">{note.sourceName} · {dateLabel(note.createdAt)}{note.status === 'error' ? ' · 정리 오류' : ''}</span>
                      {!open && <span className="mt-1 block truncate text-[11px] leading-4 text-on-surface-variant">{recordPreview(note.rawText)}</span>}
                    </button>
                    {open && <div className="mt-3 border-t border-outline-variant/20 pt-2">
                      <button type="button" onClick={() => setEditingNoteId(note.id)} className="mb-3 rounded-lg border border-primary/30 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-surface-container">메모 수정</button>
                      <MemoReading notes={data.notes} topics={data.topics} note={note} />
                      <KnowledgeNoteAttachments note={note} />
                      {note.error && <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-error">{note.error}</p>}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {processingId === note.id && !batchProgress ? <button type="button" onClick={cancelCurrent} className="rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-error">즉시 취소</button>
                          : <button type="button" onClick={() => void processOne(note.id)} title={processHint} disabled={!canProcessKnowledge || !!processingId || !!batchProgress} className="rounded-lg bg-primary-container px-2.5 py-1.5 text-xs font-semibold text-primary disabled:opacity-40">{note.status === 'error' ? '원격 AI로 다시 정리' : '원격 AI로 정리'}</button>}
                      </div>
                      {!processingId && !batchProgress && <NoteRecordActions topics={data.topics} id={note.id} onTrash={async () => {
                        setOpenedInboxNoteId(null);
                        await refresh();
                      }} onFinish={async (topicId) => {
                        await refresh();
                        setSelectedSourceNoteId(null);
                        setSelectedTopicId(topicId);
                        setView('wiki');
                        setMessage({ text: '완성본을 정리된 노트에 보관했습니다.' });
                      }} />}
                    </div>}
                  </article>;
                })}
                {inboxNotes.length > inboxVisible && <button type="button" onClick={() => setInboxVisible((value) => value + PAGE_SIZE)} className="w-full rounded-xl bg-surface-container py-3 text-xs font-bold text-on-surface-variant">메모 {Math.min(PAGE_SIZE, inboxNotes.length - inboxVisible)}개 더 보기</button>}
                {!inboxNotes.length && <div className="rounded-2xl border border-dashed border-outline-variant/40 p-8 text-center text-xs text-on-surface-variant"><FileInput className="mx-auto mb-2" size={22} />정리를 기다리는 메모가 없습니다.</div>}
              </div>
            </section>
          </div>}

          {view === 'review' && <section><h2 className="text-xl font-bold">제안 내용 확인</h2><p className="mt-1 text-xs text-on-surface-variant">추가된 내용과 빠진 내용을 비교한 뒤, 제목과 본문을 직접 고칠 수 있습니다.</p><div className="mt-5 space-y-4">{visibleReviews.map((review) => <KnowledgeReviewCard key={review.id} review={review} note={data.notes.find((item) => item.id === review.noteId)} topic={data.topics.find((item) => item.id === review.topicId)} busy={reviewBusyId === review.id} onSave={saveReview} onResolve={resolveReview} />)}{pendingReviews.length > reviewVisible && <button onClick={() => setReviewVisible((value) => value + PAGE_SIZE)} className="w-full rounded-xl bg-surface-container py-3 text-xs font-bold text-on-surface-variant">제안 {Math.min(PAGE_SIZE, pendingReviews.length - reviewVisible)}개 더 보기</button>}{!pendingReviews.length && <div className="rounded-2xl border border-dashed border-outline-variant/40 p-12 text-center text-xs text-on-surface-variant"><Check className="mx-auto mb-2 text-primary" size={24} />확인할 제안이 없습니다.</div>}</div></section>}

          {view === 'conflicts' && <section><h2 className="text-xl font-bold">미해결 충돌</h2><p className="mt-1 text-xs text-on-surface-variant">충돌을 등록해도 현재 위키 본문은 바뀌지 않습니다. 위키를 직접 수정한 뒤 해결 이유를 남길 수 있습니다.</p><div className="mt-5 space-y-4">{openConflicts.map((conflict) => <KnowledgeConflictCard key={conflict.id} conflict={conflict} topic={data.topics.find((item) => item.id === conflict.topicId)} note={data.notes.find((item) => item.id === conflict.noteId)} onOpenTopic={(topicId) => { setSelectedTopicId(topicId); setView('wiki'); }} onResolve={closeConflict} />)}{!openConflicts.length && <div className="rounded-2xl border border-dashed border-outline-variant/40 p-12 text-center text-xs text-on-surface-variant"><Check className="mx-auto mb-2 text-primary" size={24} />미해결 충돌이 없습니다.</div>}</div></section>}

          {view === 'wiki' && <section>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-xl font-bold">정리된 노트와 원본 찾기</h2><p className="mt-1 text-xs text-on-surface-variant">확인한 주제와 아직 정리 전인 원본 메모를 함께 검색합니다.</p></div>
              <div className="flex flex-wrap gap-2"><button type="button" onClick={() => void exportKnowledge()} disabled={exportBusy} className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-on-primary disabled:opacity-40">{exportBusy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}Markdown 내보내기</button><button type="button" onClick={() => setMergedExportOpen(true)} className="rounded-lg border border-primary/30 px-3 py-2 text-[10px] font-bold text-primary hover:bg-primary-container">선택 메모 병합</button><button type="button" onClick={() => void exportKnowledge('mirror')} disabled={exportBusy} className="rounded-lg border border-outline-variant/25 px-3 py-2 text-[10px] font-bold disabled:opacity-40">Markdown 미러 갱신</button></div>
            </div>
            <LocalSearch onOpen={async (hit, signal) => {
              if (hit.kind === 'draft' || hit.kind === 'source') {
                window.location.assign(hit.kind === 'draft' ? `/studio?draft=${encodeURIComponent(hit.id)}` : `/sources?source=${encodeURIComponent(hit.id)}`);
                return;
              }
              await refresh(signal);
              if (signal.aborted) return;
              setSourceSearch('');
              setSourceFilter('all');
              setSelectedTopicId(hit.kind === 'topic' ? hit.id : null);
              setSelectedSourceNoteId(hit.kind === 'note' ? hit.id : null);
            }} />
            <div className="mb-4 flex flex-wrap gap-2 rounded-2xl border border-outline-variant/25 bg-white p-3">
              <label className="relative min-w-56 flex-1"><Search size={13} className="absolute left-3 top-2.5 text-outline" /><input value={sourceSearch} onChange={(event) => { setSourceSearch(event.target.value); setTopicVisible(50); }} placeholder="주제, 원본 메모, 인용, 출처에서 찾기" className="w-full rounded-lg bg-surface-container-low py-2 pl-8 pr-3 text-xs outline-none" /></label>
              <select value={sourceFilter} onChange={(event) => { setSourceFilter(event.target.value as KnowledgeRetrievalFilter); setTopicVisible(50); }} aria-label="검색 범위" className="rounded-lg border border-outline-variant/30 bg-white px-3 py-2 text-xs">
                <option value="all">주제와 원본</option><option value="topics">정리된 주제</option><option value="sources">원본 메모</option>
                {Object.entries(KNOWLEDGE_PROVENANCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="grid min-h-[calc(100vh-11rem)] gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
              <aside className="rounded-2xl border border-outline-variant/25 bg-white p-3">
                <div className="mb-2 px-2 text-[10px] font-semibold text-on-surface-variant">{showRetrievalResults ? `검색 결과 ${retrievalResults.length}개` : '최근 정리된 주제'}</div>
                <div className="max-h-[calc(100vh-16rem)] space-y-1 overflow-y-auto">
                  {showRetrievalResults ? visibleRetrievalResults.map((result) => <button key={`${result.kind}:${result.id}`} onClick={() => {
                    if (result.kind === 'topic') { setSelectedTopicId(result.topic.id); setSelectedSourceNoteId(null); }
                    else { setSelectedSourceNoteId(result.note.id); setSelectedTopicId(null); }
                  }} className={`w-full rounded-xl px-3 py-2.5 text-left hover:bg-surface-container ${(result.kind === 'topic' && result.topic.id === selectedTopicId) || (result.kind === 'source' && result.note.id === selectedSourceNoteId) ? 'bg-primary-container text-primary' : ''}`}>
                    <span className="block truncate text-xs font-bold">{result.kind === 'source' ? '메모 · ' : ''}{result.title}</span><span className="mt-1 block truncate text-[10px] text-outline">{result.detail}</span><span className="mt-1 block truncate text-[10px] leading-4 text-on-surface-variant">{result.preview}</span>
                  </button>) : visibleTopics.map((topic) => <button key={topic.id} onClick={() => { setSelectedTopicId(topic.id); setSelectedSourceNoteId(null); }} className={`w-full rounded-xl px-3 py-2.5 text-left ${selectedTopicId === topic.id ? 'bg-primary-container text-primary' : 'hover:bg-surface-container'}`}><span className="block truncate text-xs font-bold">{topic.title}</span><span className="mt-1 block truncate text-[10px] leading-4 text-on-surface-variant">{topic.summary}</span></button>)}
                  {showRetrievalResults && !retrievalResults.length && <p className="p-4 text-xs text-on-surface-variant">일치하는 주제나 원본 메모가 없습니다.</p>}
                  {showRetrievalResults && retrievalResults.length > topicVisible && <button onClick={() => setTopicVisible((value) => value + 50)} className="w-full rounded-lg bg-surface-container py-2 text-[10px] font-bold text-on-surface-variant">결과 50개 더 보기</button>}
                  {!showRetrievalResults && data.topics.length > topicVisible && <button onClick={() => setTopicVisible((value) => value + 50)} className="w-full rounded-lg bg-surface-container py-2 text-[10px] font-bold text-on-surface-variant">주제 50개 더 보기</button>}
                </div>
              </aside>
              {selectedSourceNoteId ? (() => {
                const note = data.notes.find((item) => item.id === selectedSourceNoteId);
                if (!note) return <TrashedRecordNotice key={selectedSourceNoteId} id={selectedSourceNoteId} kind="note" onRestore={refresh} />;
                const linkedTopics = data.topics.filter((topic) => topic.sourceNoteIds.includes(note.id));
                const matchedAnchor = retrievalResults.find((result) => result.kind === 'source' && result.note.id === note.id);
                const anchor = matchedAnchor?.kind === 'source' ? matchedAnchor.readerAnchor
                  : note.sourceAnchors?.find((item) => item.documentId && item.page);
                return <article className="rounded-2xl border border-outline-variant/25 bg-white p-6 lg:p-8">
                  <div className="text-[10px] font-semibold text-outline">메모 · {note.sourceName} · {dateLabel(note.createdAt)} · {knowledgeProvenanceLabel(note.provenance?.kind)}</div><h3 className="mt-2 text-xl font-bold">{note.title || note.sourceName}</h3>{note.summary && <p className="mt-2 text-sm leading-6 text-on-surface-variant">{note.summary}</p>}
                  {anchor ? <div className="mt-4 rounded-xl bg-surface-container-low p-3"><p className="text-[10px] font-semibold text-on-surface-variant">저장된 원문 위치 · p.{anchor.page} — 저장된 영역 좌표가 유효하면 Reader에서 잠시 강조합니다. 텍스트 선택 자체를 재생성하지는 않습니다.</p>{anchor.text && <blockquote className="mt-2 border-l-2 border-primary/40 pl-3 text-xs leading-5">{anchor.text}</blockquote>}<button type="button" onClick={() => void openSourceNote(note, anchor)} className="mt-3 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-on-primary">원문 PDF p.{anchor.page} 열기</button></div> : <p className="mt-4 rounded-xl bg-surface-container-low p-3 text-xs text-on-surface-variant">이 메모에는 연결된 PDF 페이지가 없습니다. 메모와 출처 정보는 확인할 수 있지만 원문 PDF로 바로 이동할 수 없습니다.</p>}
                  <div className="mt-5"><h4 className="text-xs font-bold">이 메모를 근거로 한 정리</h4>{linkedTopics.length ? <div className="mt-2 flex flex-wrap gap-2">{linkedTopics.map((topic) => <button key={topic.id} onClick={() => { setSelectedTopicId(topic.id); setSelectedSourceNoteId(null); }} className="rounded-lg bg-primary-container px-3 py-2 text-[10px] font-bold text-primary">{topic.title} · Rev.{topic.revision}</button>)}</div> : <p className="mt-2 text-xs text-on-surface-variant">아직 이 원본을 포함한 정리된 주제가 없습니다.</p>}</div>
                  <section className="mt-5 rounded-xl bg-surface-container-low p-4">
                    <h4 className="text-xs font-bold">저장된 메모 본문</h4>
                    <button type="button" onClick={() => setEditingNoteId(note.id)} className="mb-3 rounded-lg border border-primary/30 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-surface-container">메모 수정</button>
                    <MemoReading notes={data.notes} topics={data.topics} key={note.id} note={note} />
                    <KnowledgeNoteAttachments note={note} />
                    <NoteRecordActions topics={data.topics} key={`actions:${note.id}`} id={note.id} onTrash={async () => {
                      setSelectedSourceNoteId(null);
                      setView('inbox');
                      await refresh();
                    }} />
                  </section>
                  <KnowledgeLinks key={note.id} kind="note" id={note.id} />
                </article>;
              })() : selectedTopic ? <KnowledgeWikiPanel key={`${selectedTopic.id}-${selectedTopic.revision}`} topic={selectedTopic} notes={data.notes} linkTitles={linkTitles} openConflictCount={openConflicts.filter((item) => item.topicId === selectedTopic.id).length} trashItems={revisionTrash.filter((item) => item.topicId === selectedTopic.id)} dateLabel={dateLabel} onOpenConflicts={() => setView('conflicts')} onEdit={(update) => editTopic(selectedTopic, update)} onRestore={(revision) => restoreRevision(selectedTopic, revision)} onTrash={(revision) => trashRevision(selectedTopic, revision)} onRestoreTrash={restoreTrashRevision} onDeleteTrash={deleteTrashRevision} onRequestReview={() => requestTopicReview(selectedTopic)} onCompleteReview={() => completeTopicReview(selectedTopic)} onOpenSource={openSource} /> : <article className="flex min-h-80 items-center justify-center rounded-2xl border border-outline-variant/25 bg-white p-6 text-xs text-on-surface-variant"><BookOpenText className="mr-2" size={18} />정리된 노트나 원본 메모를 선택하세요.</article>}
            </div>
          </section>}
        </div></section>
      </div>
      {editingNoteId && <NoteEditor key={editingNoteId} id={editingNoteId} onClose={() => setEditingNoteId(null)}
        onSaved={() => {
          setMessage({ text: '메모 수정 내용을 저장했습니다.' });
          void refresh().catch(() => setMessage({ text: '저장했습니다. 목록을 다시 불러와 주세요.', error: true }));
        }} />}
      {splitPreview && <KnowledgeSplitDialog sourceName={splitPreview.sourceName} charCount={splitPreview.charCount} segments={splitPreview.segments} warnings={splitPreview.warnings} allowSingle={splitPreview.charCount <= 100_000} busy={splitBusy} onCancel={() => { if (!splitBusy) { setSplitPreview(null); setManualQueue([]); } }} onImport={(mode) => void importSplitPreview(mode)} />}
      {mergedExportOpen && <MergedMarkdownExportDialog notes={data.notes} topics={data.topics} onClose={() => setMergedExportOpen(false)} onSaved={(result) => {
        setMergedExportOpen(false);
        setMessage({ text: `${result.noteCount}개 메모를 ${result.fileName}에 저장했습니다. 민감 태그 제외 ${result.sensitiveExcludedCount}개. 파일을 직접 확인한 뒤 필요한 곳에 수동 업로드하세요.` });
      }} />}
    </main>
  );
}

function MemoReading({note,notes,topics}: {note: import('@/lib/knowledge-store').KnowledgeNote;notes:{id:string}[];topics:{id:string}[]}) {
  const marker = '## Sources/Studio 참조 선반 (출처 표기이며 주장 검증 완료를 뜻하지 않음)\n';
  const [body, tail, extra] = note.rawText.split(marker);
  const legacy = !note.studioDraft && note.sourceName.startsWith('Studio · ') && extra === undefined &&
    (!body || body.endsWith('\n\n')) && tail && tail.split('\n').every((line) =>
      /^- .+ · .+ · (?:.+ · )?(?:knowledge|research|wiki|draft):[\w-]+(?: · (?:document [\w-]+ )?p\.\d+)?$/.test(line) || /^  > .+/.test(line)) && tail.startsWith('- ');
  return <>
    <KnowledgeNoteText text={legacy ? body : note.rawText} sourceName={note.sourceName} />
    {legacy && <details><summary>저장된 원문 · 기존 출처 포함</summary><pre className="whitespace-pre-wrap">{note.rawText}</pre></details>}
    {note.summaryVersion && <p className="text-xs text-outline">AI 요약 기준 {note.summaryVersion.slice(0,8)} {note.summaryVersion !== note.currentVersion && '· 메모 변경, 재검토 필요'}</p>}
    {!!note.studioDraft?.references.length && <details className="mt-3 text-sm"><summary>출처 {note.studioDraft.references.length}개 · 초안 r{note.studioDraft.revision}</summary>{note.studioDraft.references.map((ref,i) => {
      const [kind,id] = ref.sourceId.split(':');
      const href = kind === 'knowledge' && notes.some((item) => item.id === id) ? '/knowledge?note=' + encodeURIComponent(id)
        : kind === 'wiki' && topics.some((item) => item.id === id) ? '/knowledge?topic=' + encodeURIComponent(id)
        : kind === 'research' ? '/sources?source=' + encodeURIComponent(ref.sourceId) : '';
      return <blockquote className="my-3 border-l-2 border-primary pl-3" key={i}><strong>{ref.title}</strong><p>{ref.sourceUpdatedAt}</p><p className="whitespace-pre-wrap">{ref.excerpt}</p>{href ? <a className="text-primary underline" href={href}>현재 원문 열기</a> : <span>원문 확인 불가</span>}</blockquote>; })}</details>}
  </>;
}
