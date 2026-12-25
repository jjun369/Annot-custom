'use client';

import { useState, useEffect, useRef } from 'react';
import { CheckCircle2, Database, Download, FolderOpen, FolderSync, Loader2, LogIn, Monitor, Moon, Palette, RefreshCw, RotateCcw, Server, Smartphone, Sun, Trash2, Type, Upload } from 'lucide-react';
import { DEFAULT_AI_PROVIDER } from '@/lib/ai-providers/config';
import { AUTO_MODEL_ID, getAutoModelLabel } from '@/lib/ai-providers/model-policy';
import {
  DEFAULT_CHAT_FONT_SIZE,
  MAX_CHAT_FONT_SIZE,
  MIN_CHAT_FONT_SIZE,
  readStoredChatFontSize,
  writeStoredChatFontSize,
} from '@/lib/chat-preferences';
import { readStoredAIProvider, writeStoredAIProvider } from '@/lib/provider-preferences';
import { AIProvider } from '@/types';
import { useFeedback } from '@/components/common/FeedbackProvider';
import { CodexSetupCard } from '@/components/common/CodexSetupCard';
import { DesktopUpdateCard } from '@/components/common/DesktopUpdateCard';
import { PdfEngineSetupCard } from '@/components/common/PdfEngineSetupCard';
import { ResearchSourcesCard } from '@/components/common/ResearchSourcesCard';
import { MobileKnowledgeShelf, type MobileKnowledgeShelfItem } from '@/components/settings/MobileKnowledgeShelf';
import { APP_VERSION } from '@/lib/app-info';
import { AppHeader } from '@/components/layout/AppHeader';
import { DEEPSEEK_WEB_URL } from '@/lib/deepseek-web-bridge';
import { useDisplayPreferences, type DisplayTheme } from '@/components/common/DisplayPreferences';

interface ProviderStatus {
  provider: AIProvider;
  authenticated: boolean;
  error?: string;
  hasRefreshToken?: boolean;
  expiresAt?: number;
  planType?: string;
  email?: string;
  authMethod?: string;
}

interface ProviderValidationResult {
  provider: AIProvider;
  ok: boolean;
  message: string;
  model?: string;
  response?: string;
}

interface TrashRecord {
  id: string;
  kind: 'pdf' | 'folder';
  name: string;
  deletedAt: string;
  expiresAt: string;
}

interface MobileBridgeInfo {
  bridgeRoot?: string;
  shelf: Array<{
    documentId: string;
    title: string;
    path?: string;
    missing: boolean;
  }>;
  knowledgeShelf: MobileKnowledgeShelfItem[];
  artifact?: {
    generatedAt: string;
    exportId: string;
    fileName: string;
  };
  conflict: boolean;
  autoPublishEnabled: boolean;
  dirty: boolean;
  status: 'up-to-date' | 'manual-required' | 'automatic-pending' | 'publishing' | 'retry-pending' | 'failed' | 'conflict';
  scheduledAt?: string;
  lastFailureAt?: string;
}

interface BackupReplicaInfo {
  targetRoot?: string;
  automaticEnabled: boolean;
  automaticRetention: number;
  lastAutomaticArtifact?: {
    fileName: string;
    size: number;
    sha256: string;
    copiedAt: string;
  };
  lastFailureAt?: string;
  status: 'not-configured' | 'manual-only' | 'up-to-date' | 'failed';
}

function maskAccountIdentifier(value: string): string {
  const trimmed = value.trim();
  const [local, domain] = trimmed.split('@');
  if (domain) {
    const visible = local.slice(0, Math.min(2, local.length));
    return `${visible}${local.length > 2 ? '***' : '*'}@${domain}`;
  }
  if (trimmed.length <= 3) return `${trimmed.slice(0, 1)}**`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-1)}`;
}

export default function SettingsPage() {
  const { confirm, notify } = useFeedback();
  const { preferences: displayPreferences, update: updateDisplayPreferences } = useDisplayPreferences();
  const [savedProvider, setSavedProvider] = useState<AIProvider>(DEFAULT_AI_PROVIDER);
  const [candidateProvider, setCandidateProvider] = useState<AIProvider>(DEFAULT_AI_PROVIDER);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [validationResult, setValidationResult] = useState<ProviderValidationResult | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [chatFontSize, setChatFontSize] = useState(DEFAULT_CHAT_FONT_SIZE);
  const [libraryInfo, setLibraryInfo] = useState<{
    root: string;
    oneDriveLikely: boolean;
    backupRetention: number;
    latestBackup?: { fileName: string; size: number; modifiedAt: string } | null;
  } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState('');
  const [rootDraft, setRootDraft] = useState('');
  const [trashItems, setTrashItems] = useState<TrashRecord[]>([]);
  const [mobileBridge, setMobileBridge] = useState<MobileBridgeInfo | null>(null);
  const [bridgeRootDraft, setBridgeRootDraft] = useState('');
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [bridgeMessage, setBridgeMessage] = useState('');
  const [backupReplica, setBackupReplica] = useState<BackupReplicaInfo | null>(null);
  const [backupReplicaDraft, setBackupReplicaDraft] = useState('');
  const [backupReplicaBusy, setBackupReplicaBusy] = useState(false);
  const [backupReplicaMessage, setBackupReplicaMessage] = useState('');
  const [isNativeDesktop, setIsNativeDesktop] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const nativeDesktop = Boolean(window.pageDockDesktop);
    setIsNativeDesktop(nativeDesktop);
    const storedProvider = readStoredAIProvider();
    setSavedProvider(storedProvider);
    setCandidateProvider(storedProvider);
    void checkProvider(storedProvider);
    setChatFontSize(readStoredChatFontSize());
    void fetch('/api/library/info').then((res) => res.json()).then((data) => {
      setLibraryInfo(data);
      setRootDraft(data.root || '');
    }).catch(() => undefined);
    void loadTrash();
    if (!nativeDesktop) {
      void loadMobileBridge();
      void loadBackupReplica();
    }
  }, []);

  useEffect(() => {
    if (!candidateProvider) return;
    void checkProvider(candidateProvider);
    setValidationResult(null);
  }, [candidateProvider]);

  const getProviderLabel = (provider: AIProvider) => (
    provider === 'claude' ? 'Claude Code' : 'Codex'
  );

  const chooseLibraryRoot = async () => {
    if (!window.pageDockDesktop) {
      notify('폴더 선택은 설치형 PageDock에서 사용할 수 있습니다.', 'info');
      return;
    }
    const selected = await window.pageDockDesktop.selectDirectory();
    if (selected) setRootDraft(selected);
  };

  const loadMobileBridge = async () => {
    try {
      const response = await fetch('/api/mobile-bridge', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '모바일 연결 정보를 불러오지 못했습니다.');
      setMobileBridge(data as MobileBridgeInfo);
      setBridgeRootDraft(typeof data?.bridgeRoot === 'string' ? data.bridgeRoot : '');
    } catch (error) {
      setBridgeMessage(error instanceof Error ? error.message : '모바일 연결 정보를 불러오지 못했습니다.');
    }
  };

  const chooseBridgeRoot = async () => {
    if (!window.pageDockDesktop) {
      notify('폴더 선택은 설치형 PageDock에서 사용할 수 있습니다.', 'info');
      return;
    }
    const selected = await window.pageDockDesktop.selectDirectory();
    if (selected) setBridgeRootDraft(selected);
  };

  const loadBackupReplica = async () => {
    try {
      const response = await fetch('/api/backup-replica', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '보호 사본 정보를 불러오지 못했습니다.');
      setBackupReplica(data as BackupReplicaInfo);
      setBackupReplicaDraft(typeof data?.targetRoot === 'string' ? data.targetRoot : '');
    } catch (error) {
      setBackupReplicaMessage(error instanceof Error ? error.message : '보호 사본 정보를 불러오지 못했습니다.');
    }
  };

  const chooseBackupReplicaRoot = async () => {
    if (!window.pageDockDesktop) {
      notify('폴더 선택은 설치형 PageDock에서 사용할 수 있습니다.', 'info');
      return;
    }
    const selected = await window.pageDockDesktop.selectDirectory();
    if (selected) setBackupReplicaDraft(selected);
  };

  const saveBackupReplicaRoot = async () => {
    setBackupReplicaBusy(true);
    setBackupReplicaMessage('');
    try {
      const response = await fetch('/api/backup-replica', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRoot: backupReplicaDraft.trim() || null }),
      });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '보호 사본 폴더를 저장하지 못했습니다.');
      setBackupReplica(data as BackupReplicaInfo);
      setBackupReplicaDraft(typeof data?.targetRoot === 'string' ? data.targetRoot : '');
      setBackupReplicaMessage(data?.targetRoot
        ? '보호 사본 폴더를 준비했습니다. PageDock은 이 폴더에만 검증된 복구 ZIP을 복사합니다.'
        : '보호 사본 폴더 연결을 해제했습니다. 기존 NAS 파일은 삭제하지 않았습니다.');
    } catch (error) {
      setBackupReplicaMessage(error instanceof Error ? error.message : '보호 사본 폴더를 저장하지 못했습니다.');
    } finally {
      setBackupReplicaBusy(false);
    }
  };

  const setAutomaticBackupReplicaEnabled = async (automaticEnabled: boolean) => {
    setBackupReplicaBusy(true);
    setBackupReplicaMessage('');
    try {
      const response = await fetch('/api/backup-replica', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ automaticEnabled }),
      });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '자동 보호 사본 설정을 저장하지 못했습니다.');
      setBackupReplica(data as BackupReplicaInfo);
      setBackupReplicaMessage(automaticEnabled
        ? '자동 보호 사본을 켰습니다. 다음 로컬 자동 백업이 성공한 뒤 NAS 폴더에도 같은 ZIP을 복사합니다.'
        : '자동 보호 사본을 껐습니다. Windows 원본은 계속 저장되며, 필요할 때 지금 보호 사본 만들기를 사용할 수 있습니다.');
    } catch (error) {
      setBackupReplicaMessage(error instanceof Error ? error.message : '자동 보호 사본 설정을 저장하지 못했습니다.');
    } finally {
      setBackupReplicaBusy(false);
    }
  };

  const saveBridgeRoot = async () => {
    setBridgeBusy(true);
    setBridgeMessage('');
    try {
      const response = await fetch('/api/mobile-bridge', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bridgeRoot: bridgeRootDraft.trim() || null }),
      });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '연결 폴더를 저장하지 못했습니다.');
      setMobileBridge(data as MobileBridgeInfo);
      setBridgeRootDraft(typeof data?.bridgeRoot === 'string' ? data.bridgeRoot : '');
      setBridgeMessage(data?.bridgeRoot ? '연결 폴더를 준비했습니다. 이 폴더에만 모바일 사본과 백업을 만듭니다.' : '모바일 연결 폴더를 해제했습니다. 기존 연결 폴더의 파일은 삭제하지 않았습니다.');
    } catch (error) {
      setBridgeMessage(error instanceof Error ? error.message : '연결 폴더를 저장하지 못했습니다.');
    } finally {
      setBridgeBusy(false);
    }
  };

  const setMobileAutoPublishEnabled = async (autoPublishEnabled: boolean) => {
    setBridgeBusy(true);
    setBridgeMessage('');
    try {
      const response = await fetch('/api/mobile-bridge', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoPublishEnabled }),
      });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '자동 발행 설정을 저장하지 못했습니다.');
      setMobileBridge(data as MobileBridgeInfo);
      setBridgeMessage(autoPublishEnabled
        ? '자동 발행을 켰습니다. 관련 기록을 저장한 뒤 90초 동안 변경이 없으면 모바일 사본을 갱신합니다.'
        : '자동 발행을 껐습니다. 원본 기록은 계속 저장되며, 모바일 사본은 필요할 때 직접 발행할 수 있습니다.');
    } catch (error) {
      setBridgeMessage(error instanceof Error ? error.message : '자동 발행 설정을 저장하지 못했습니다.');
    } finally {
      setBridgeBusy(false);
    }
  };

  const publishMobileBridge = async (preserveConflict = false) => {
    setBridgeBusy(true);
    setBridgeMessage('');
    try {
      const response = await fetch('/api/mobile-bridge/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preserveConflict }),
      });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '모바일 사본을 만들지 못했습니다.');
      const topicCount = typeof data.topicCount === 'number' ? data.topicCount : 0;
      const noteCount = typeof data.noteCount === 'number' ? data.noteCount : 0;
      const skippedKnowledgeCount = typeof data.skippedKnowledgeCount === 'number' ? data.skippedKnowledgeCount : 0;
      const knowledgeSummary = topicCount || noteCount || skippedKnowledgeCount
        ? ` 정리 노트 ${topicCount}개 · 수집 메모 ${noteCount}개${skippedKnowledgeCount ? ` · 찾지 못한 지식 ${skippedKnowledgeCount}개` : ''}`
        : '';
      setBridgeMessage(`모바일 사본을 만들었습니다. ${data.documentCount || 0}개 문서의 기록을 연결 폴더에 저장했습니다.${knowledgeSummary}`);
      await loadMobileBridge();
    } catch (error) {
      setBridgeMessage(error instanceof Error ? error.message : '모바일 사본을 만들지 못했습니다.');
      await loadMobileBridge();
    } finally {
      setBridgeBusy(false);
    }
  };

  const createManualBridgeBackup = async () => {
    setBridgeBusy(true);
    setBridgeMessage('');
    try {
      const response = await fetch('/api/library/backup?target=bridge-manual', { method: 'POST' });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '전체 백업을 만들지 못했습니다.');
      setBridgeMessage(`PDF를 포함한 수동 전체 백업을 만들었습니다: ${data.fileName}`);
    } catch (error) {
      setBridgeMessage(error instanceof Error ? error.message : '전체 백업을 만들지 못했습니다.');
    } finally {
      setBridgeBusy(false);
    }
  };

  const removeMobileShelfItem = async (documentId: string) => {
    setBridgeBusy(true);
    setBridgeMessage('');
    try {
      const response = await fetch(`/api/mobile-bridge/shelf?documentId=${encodeURIComponent(documentId)}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '모바일 보관함에서 제거하지 못했습니다.');
      setMobileBridge(data as MobileBridgeInfo);
      setBridgeMessage('모바일 보관함에서 제거했습니다. 다음 갱신 사본에는 이 문서가 포함되지 않습니다.');
    } catch (error) {
      setBridgeMessage(error instanceof Error ? error.message : '모바일 보관함에서 제거하지 못했습니다.');
    } finally {
      setBridgeBusy(false);
    }
  };

  const mobileBridgeStatusMessage = () => {
    if (!mobileBridge) return '';
    if (mobileBridge.status === 'conflict') return '외부 수정 또는 삭제 감지 · 자동 발행 중지됨';
    if (mobileBridge.status === 'publishing') return '모바일 사본 만드는 중…';
    if (mobileBridge.status === 'retry-pending') return mobileBridge.scheduledAt
      ? `발행 실패 · ${new Date(mobileBridge.scheduledAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}에 한 번 다시 시도`
      : '발행 실패 · 한 번 다시 시도 예정';
    if (mobileBridge.status === 'failed') return '발행 실패 · Windows 원본에는 정상 저장되었습니다.';
    if (mobileBridge.status === 'automatic-pending') return mobileBridge.scheduledAt
      ? `새 변경 있음 · 자동 발행 대기 (${new Date(mobileBridge.scheduledAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })})`
      : '새 변경 있음 · 자동 발행 대기';
    if (mobileBridge.status === 'manual-required') return '새 변경 있음 · 수동 발행 필요';
    return mobileBridge.artifact ? `최신 상태 · ${new Date(mobileBridge.artifact.generatedAt).toLocaleString('ko-KR')} 발행` : '아직 모바일 사본을 만들지 않았습니다.';
  };

  const handleMobileKnowledgeSelectionChange = async () => {
    await loadMobileBridge();
  };

  const checkProvider = async (provider: AIProvider) => {
    setIsRefreshing(true);
    try {
      const res = await fetch(`/api/providers/status?provider=${provider}`);
      const data = await res.json();
      setProviderStatus(data);
    } catch {
      setProviderStatus({
        provider,
        authenticated: false,
        error: 'AI 연결 상태를 확인하지 못했습니다.',
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const openDeepSeekWeb = async () => {
    try {
      if (window.pageDockDesktop?.deepseekWeb) {
        const result = await window.pageDockDesktop.deepseekWeb.open();
        notify(
          result.mode === 'external-fallback'
            ? '앱 창을 열지 못해 기본 브라우저에서 DeepSeek를 열었습니다.'
            : 'DeepSeek 웹 창을 열었습니다. 로그인과 질문 전송은 그 창에서 직접 진행하세요.',
          'info',
        );
        return;
      }

      window.open(DEEPSEEK_WEB_URL, '_blank', 'noopener,noreferrer');
      notify('기본 브라우저에서 DeepSeek를 열었습니다.', 'info');
    } catch {
      notify('DeepSeek 웹을 열지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    }
  };

  const clearDeepSeekWebSession = async () => {
    if (!window.pageDockDesktop?.deepseekWeb) {
      notify('웹 로그인 세션 삭제는 설치형 PageDock에서 사용할 수 있습니다.', 'info');
      return;
    }

    const approved = await confirm({
      title: '저장된 DeepSeek 웹 로그인 세션 삭제',
      message: '이 PC의 DeepSeek 전용 웹 쿠키와 사이트 데이터를 삭제합니다. PDF, 공부 기록, 가져온 DeepSeek 답변은 삭제되지 않습니다.',
      confirmLabel: '웹 로그인 세션 삭제',
      destructive: true,
    });
    if (!approved) return;

    try {
      await window.pageDockDesktop.deepseekWeb.clearStoredSession();
      notify('저장된 DeepSeek 웹 로그인 세션을 삭제했습니다.', 'success');
    } catch {
      notify('DeepSeek 웹 로그인 세션을 삭제하지 못했습니다.', 'error');
    }
  };

  const handleValidateAndSave = async () => {
    setIsValidating(true);
    setValidationResult(null);

    try {
      const res = await fetch('/api/providers/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: candidateProvider }),
      });
      const data = await res.json();
      const result = {
        provider: candidateProvider,
        ok: Boolean(data?.ok),
        message: typeof data?.message === 'string' ? data.message : 'AI 연결 확인에 실패했습니다.',
        model: typeof data?.model === 'string' ? data.model : undefined,
        response: typeof data?.response === 'string' ? data.response : undefined,
      } satisfies ProviderValidationResult;

      setValidationResult(result);

      if (res.ok && result.ok) {
        writeStoredAIProvider(candidateProvider);
        void fetch('/api/library/preferences', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ aiProvider: candidateProvider }),
        });
        setSavedProvider(candidateProvider);
        await checkProvider(candidateProvider);
      }
    } catch {
      setValidationResult({
        provider: candidateProvider,
        ok: false,
        message: 'AI 연결 확인에 실패했습니다.',
      });
    } finally {
      setIsValidating(false);
    }
  };

  const handleChatFontSizeChange = (value: number) => {
    const nextValue = writeStoredChatFontSize(value);
    setChatFontSize(nextValue);
    void fetch('/api/library/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatFontSize: nextValue }),
    });
  };

  const createAutomaticBackup = async () => {
    setBackupBusy(true);
    setBackupMessage('');
    try {
      const res = await fetch('/api/library/backup', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || data?.error) throw new Error(data?.error || '자동 백업을 만들지 못했습니다.');
      const replicaSummary = data.replicaCopied
        ? ' 보호 사본 폴더에도 검증해 복사했습니다.'
        : data.replicaError
          ? ` 보호 사본 복사는 실패했지만 Windows 원본과 로컬 ZIP은 정상입니다. ${data.replicaError}`
          : '';
      setBackupMessage(`자동 백업을 만들었습니다: ${data.fileName}.${replicaSummary}`);
      const infoRes = await fetch('/api/library/info', { cache: 'no-store' });
      if (infoRes.ok) setLibraryInfo(await infoRes.json());
      await loadBackupReplica();
    } catch (error) {
      setBackupMessage(error instanceof Error ? error.message : '자동 백업을 만들지 못했습니다.');
    } finally {
      setBackupBusy(false);
    }
  };

  const createBackupReplicaNow = async () => {
    setBackupReplicaBusy(true);
    setBackupReplicaMessage('');
    try {
      const response = await fetch('/api/library/backup?target=replica-auto', { method: 'POST' });
      const data = await response.json();
      if (!response.ok || data?.error) throw new Error(data?.error || '보호 사본을 만들지 못했습니다.');
      if (!data.replicaCopied) throw new Error(data.replicaError || '보호 사본 폴더가 설정되지 않았습니다.');
      setBackupReplicaMessage(`Windows에서 검증한 복구 ZIP을 보호 사본 폴더에 저장했습니다: ${data.fileName}`);
      const infoRes = await fetch('/api/library/info', { cache: 'no-store' });
      if (infoRes.ok) setLibraryInfo(await infoRes.json());
      await loadBackupReplica();
    } catch (error) {
      setBackupReplicaMessage(error instanceof Error ? error.message : '보호 사본을 만들지 못했습니다.');
      await loadBackupReplica();
    } finally {
      setBackupReplicaBusy(false);
    }
  };

  const importBackup = async (file: File) => {
    const approved = await confirm({
      title: '복구 ZIP 가져오기',
      message: `'${file.name}'의 확인된 파일을 현재 Library에 병합합니다. 같은 파일은 건너뛰고, 경로가 충돌하는 파일은 새 이름으로 보관합니다. 계속할까요?`,
      confirmLabel: '병합 복원',
    });
    if (!approved) return;
    setBackupBusy(true);
    setBackupMessage('');
    try {
      const formData = new FormData();
      formData.set('file', file);
      const res = await fetch('/api/library/import', { method: 'POST', body: formData });
      const data = await res.json();
      if (!res.ok || data?.error) throw new Error(data?.error || '백업을 가져오지 못했습니다.');
      const skippedDetail = Array.isArray(data.skippedPaths) && data.skippedPaths.length > 0
        ? ` 건너뛴 항목: ${data.skippedPaths.slice(0, 3).join(', ')}`
        : '';
      setBackupMessage(`${data.imported}개 파일을 가져왔습니다. 이름 충돌 ${data.renamed}개는 둘 다 보관했습니다.${skippedDetail}`);
    } catch (error) {
      setBackupMessage(error instanceof Error ? error.message : '백업을 가져오지 못했습니다.');
    } finally {
      setBackupBusy(false);
    }
  };

  const exportManualBackup = async () => {
    const exportZip = window.pageDockDesktop?.exportBackupZip;
    if (!exportZip) return;
    setBackupBusy(true);
    setBackupMessage('');
    try {
      const receipt = await exportZip();
      if (!receipt) return;
      setBackupMessage(`전체 복구 ZIP을 저장했습니다: ${receipt.fileName} · ${(receipt.size / 1024 / 1024).toFixed(1)}MB · 원본 PDF 포함 · SHA-256 ${receipt.sha256}`);
    } catch (error) {
      setBackupMessage(error instanceof Error ? error.message : '전체 복구 ZIP을 저장하지 못했습니다.');
    } finally {
      setBackupBusy(false);
    }
  };

  const restoreNativeBackup = async () => {
    const desktop = window.pageDockDesktop;
    if (!desktop?.inspectBackupZip || !desktop.restoreLegacyBackup || !desktop.restoreSnapshotBackup) {
      importInputRef.current?.click();
      return;
    }
    setBackupBusy(true);
    setBackupMessage('');
    try {
      const archive = await desktop.inspectBackupZip();
      if (!archive) return;
      const snapshot = archive.formatVersion === 3;
      let targetPath: string | null = null;
      if (snapshot) {
        targetPath = await desktop.selectDirectory();
        if (!targetPath) return;
      }
      const approved = await confirm({
        title: snapshot ? '전체 Library 복원' : '기존 복구 ZIP 병합',
        message: snapshot
          ? `'${archive.fileName}'은 원본 PDF를 포함한 전체 백업입니다. 검증 후 기존 Library와 분리된 빈 폴더에 복원합니다. 현재 Library 폴더는 보존됩니다.\n\n복원 위치: ${targetPath}\n파일 ${archive.fileCount}개 · 약 ${(archive.totalBytes / 1024 / 1024).toFixed(1)}MB\n\n복원 완료 후 새 경로를 다음 실행에 사용할 Library로 저장합니다. 지금 열려 있는 창은 종료 후 다시 실행해야 새 Library를 사용합니다. 계속할까요?`
          : `'${archive.fileName}'은 portable 백업 v${archive.formatVersion}입니다. 확인된 파일을 현재 Library에 병합합니다. 이름이 충돌하는 파일은 둘 다 보관합니다.\n\n파일 ${archive.fileCount}개 · PDF 포함: ${archive.includesPdfs ? '예' : '아니요'}\n\n계속할까요?`,
        confirmLabel: snapshot ? '새 Library에 복원' : '병합 복원',
        destructive: snapshot,
      });
      if (!approved) return;
      if (snapshot) {
        const result = await desktop.restoreSnapshotBackup(archive.selectionId, targetPath!, true);
        const rootResponse = await fetch('/api/library/info', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ root: targetPath }),
        });
        const rootData = await rootResponse.json();
        setRootDraft(targetPath!);
        if (!rootResponse.ok || rootData?.error) {
          setBackupMessage(`전체 복구를 완료했습니다: ${String(result.restoredTo || targetPath)}. 현재 Library 경로 저장은 실패했습니다. 위 경로를 확인하고 '경로 저장'을 누른 뒤 앱을 다시 시작해 주세요.`);
          return;
        }
        setBackupMessage(`전체 Library를 복원하고 새 Library 경로를 저장했습니다: ${String(result.restoredTo || targetPath)}. 복원된 자료를 열려면 PageDock을 다시 시작해 주세요.`);
      } else {
        const result = await desktop.restoreLegacyBackup(archive.selectionId, true);
        setBackupMessage(`${Number(result.imported || 0)}개 파일을 가져왔습니다. 이름 충돌 ${Number(result.renamed || 0)}개는 둘 다 보관했습니다. 건너뜀 ${Number(result.skipped || 0)}개.`);
      }
    } catch (error) {
      setBackupMessage(error instanceof Error ? error.message : '복구 ZIP을 가져오지 못했습니다.');
    } finally {
      setBackupBusy(false);
    }
  };

  const loadTrash = async () => {
    try {
      const res = await fetch('/api/library/trash', { cache: 'no-store' });
      const data = await res.json();
      setTrashItems(Array.isArray(data) ? data : []);
    } catch {
      setTrashItems([]);
    }
  };

  const saveLibraryRoot = async () => {
    setBackupBusy(true);
    try {
      const res = await fetch('/api/library/info', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root: rootDraft }),
      });
      const data = await res.json();
      if (!res.ok || data?.error) throw new Error(data?.error || '경로를 저장하지 못했습니다.');
      setBackupMessage('라이브러리 경로를 저장했습니다. PageDock을 다시 시작하면 적용됩니다.');
    } catch (error) {
      setBackupMessage(error instanceof Error ? error.message : '경로를 저장하지 못했습니다.');
    } finally {
      setBackupBusy(false);
    }
  };

  const updateDisplay = async (updates: Parameters<typeof updateDisplayPreferences>[0]) => {
    try {
      await updateDisplayPreferences(updates);
    } catch {
      notify('화면 설정을 저장하지 못했습니다. 다시 시도해 주세요.', 'error');
    }
  };

  const restoreTrash = async (id: string) => {
    const res = await fetch('/api/library/trash', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (!res.ok || data?.error) notify(data?.error || '복원하지 못했습니다.', 'error');
    await loadTrash();
  };

  const purgeTrash = async (id: string) => {
    const shouldPurge = await confirm({
      title: '휴지통에서 완전히 삭제',
      message: '이 항목을 완전히 삭제할까요? 복원할 수 없습니다.',
      confirmLabel: '완전히 삭제',
      destructive: true,
    });
    if (!shouldPurge) return;
    const res = await fetch(`/api/library/trash?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || data?.error) notify(data?.error || '완전히 삭제하지 못했습니다.', 'error');
    await loadTrash();
  };

  return (
    <div className="flex h-full flex-col bg-surface">
      <AppHeader active="settings" />
      <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-8 lg:px-8 lg:py-10">
        <div className="mb-8">
          <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-primary">환경 설정</div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-on-surface">PageDock 설정</h1>
          <p className="mt-2 text-sm text-on-surface-variant">AI 연결, 리서치 자료 공급자, 라이브러리와 화면 환경을 관리합니다.</p>
        </div>

        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2 px-1">
            <Palette size={16} strokeWidth={2} className="text-on-surface-variant" />
            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-on-surface-variant">화면과 읽기</h2>
          </div>
          <div className="space-y-5 rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm">
            <fieldset>
              <legend className="text-sm font-semibold text-on-surface">화면 테마</legend>
              <p className="mt-1 text-xs leading-5 text-on-surface-variant">이 PC의 화면 설정에 저장하며 Library 백업에는 포함하지 않습니다.</p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                {([
                  ['system', '시스템', Monitor],
                  ['light', '라이트', Sun],
                  ['dark', '다크', Moon],
                ] as const).map(([value, label, Icon]) => (
                  <button key={value} type="button" aria-pressed={displayPreferences.theme === value} onClick={() => void updateDisplay({ theme: value as DisplayTheme })}
                    className={`flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${displayPreferences.theme === value ? 'border-primary bg-primary-container text-primary' : 'border-outline-variant/30 text-on-surface-variant hover:bg-surface-container'}`}>
                    <Icon size={14} aria-hidden="true" />{label}
                  </button>
                ))}
              </div>
            </fieldset>

            <div className="border-t border-outline-variant/20 pt-4">
              <div className="flex items-start gap-2">
                <Type size={15} className="mt-0.5 text-on-surface-variant" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-on-surface">긴 노트 글자와 줄 간격</p>
                  <p className="mt-1 text-xs leading-5 text-on-surface-variant">기본 16px · 1.75배. 표와 코드는 필요한 경우 가로로 이동해 읽습니다.</p>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs font-medium text-on-surface-variant" htmlFor="note-font-size">
                      글자 {displayPreferences.noteFontSize}px
                      <input id="note-font-size" aria-label="긴 노트 글자 크기" type="range" min={14} max={20} step={1} value={displayPreferences.noteFontSize}
                        onChange={(event) => void updateDisplay({ noteFontSize: Number(event.target.value) })} className="accent-primary" />
                    </label>
                    <label className="flex items-center gap-2 text-xs font-medium text-on-surface-variant" htmlFor="note-line-height">
                      줄 간격
                      <select id="note-line-height" value={displayPreferences.noteLineHeight} onChange={(event) => void updateDisplay({ noteLineHeight: Number(event.target.value) as 1.5 | 1.75 | 2 })}
                        className="rounded-lg border border-outline-variant/30 bg-surface px-2 py-1.5 text-xs text-on-surface">
                        <option value={1.5}>1.5</option><option value={1.75}>1.75</option><option value={2}>2.0</option>
                      </select>
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* AI Provider */}
        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2 px-1">
            <LogIn size={16} strokeWidth={2} className="text-on-surface-variant" />
            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-on-surface-variant">AI 연결</h2>
          </div>

          <div className="space-y-5 rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm">
            {candidateProvider === 'codex' && <CodexSetupCard />}
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-on-surface">기본 AI</p>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  새 대화는 이 AI를 사용하며, 기존 대화는 저장된 AI와 모델을 유지합니다.
                </p>
              </div>
              <span className="rounded bg-surface-container px-3 py-1 text-xs font-semibold text-on-surface-variant">
                {getProviderLabel(savedProvider)}
              </span>
            </div>

            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-on-surface-variant mb-2">
                  AI 제공자
                </label>
                <select
                  value={candidateProvider}
                  onChange={(event) => setCandidateProvider(event.target.value as AIProvider)}
                  className="w-full rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm text-on-surface outline-none"
                >
                  <option value="codex">Codex</option>
                  <option value="claude">Claude Code</option>
                </select>
              </div>

              <button
                onClick={() => void checkProvider(candidateProvider)}
                disabled={isRefreshing}
                className="flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-on-surface-variant hover:bg-surface-container transition-colors disabled:opacity-50"
              >
                <RefreshCw size={12} strokeWidth={2} className={isRefreshing ? 'animate-spin' : ''} />
                상태 새로고침
              </button>
            </div>

            <div className="rounded-xl bg-surface-container px-4 py-4">
              {providerStatus === null ? (
                <div className="flex items-center gap-2 text-on-surface-variant">
                  <Loader2 size={16} className="animate-spin" />
                  <span className="text-sm">연결 상태를 확인하는 중...</span>
                </div>
              ) : providerStatus.authenticated ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 size={18} className="text-emerald-600" />
                    <span className="text-sm font-semibold text-on-surface">
                      이 컴퓨터에서 {getProviderLabel(providerStatus.provider)}를 사용할 수 있습니다
                    </span>
                  </div>
                  <p className="text-xs text-on-surface-variant">
                    {providerStatus.email && <>로그인 계정: {maskAccountIdentifier(providerStatus.email)}. </>}
                    {providerStatus.planType && <>구독: {providerStatus.planType}. </>}
                    {providerStatus.authMethod && <>인증: {providerStatus.authMethod}. </>}
                    {providerStatus.expiresAt && (
                      <>인증 만료일: {new Date(providerStatus.expiresAt).toLocaleDateString('ko-KR')}.
                      {providerStatus.hasRefreshToken && ' 자동 갱신 사용 중.'}</>
                    )}
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm text-on-surface-variant">
                    {candidateProvider === 'claude'
                      ? '이 컴퓨터에서 사용할 수 있는 Claude Code 로그인을 확인하지 못했습니다.'
                      : '이 컴퓨터에서 사용할 수 있는 Codex 구독 로그인을 확인하지 못했습니다.'}
                  </p>
                  {providerStatus.error && (
                    <p className="text-xs text-rose-700">{providerStatus.error}</p>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => void handleValidateAndSave()}
                disabled={isValidating || isRefreshing}
                className="btn-gradient flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-on-primary transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {isValidating ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    {getProviderLabel(candidateProvider)} 연결 확인 중...
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={15} strokeWidth={2} />
                    연결 확인 후 기본값으로 설정
                  </>
                )}
              </button>

              {candidateProvider !== savedProvider && (
                <span className="text-xs text-on-surface-variant">
                  연결 확인이 끝날 때까지 기존 기본값 {getProviderLabel(savedProvider)}을 유지합니다.
                </span>
              )}
            </div>

            {validationResult && (
              <div className={`rounded-lg px-4 py-3 text-sm ${
                validationResult.ok
                  ? 'bg-emerald-50 text-emerald-800'
                  : 'bg-rose-50 text-rose-800'
              }`}>
                <p className="font-medium">{validationResult.message}</p>
                {(validationResult.model || validationResult.response) && (
                  <p className="mt-1 text-xs opacity-80">
                    {validationResult.model && <>
                      사용 모델: {validationResult.model === AUTO_MODEL_ID
                        ? getAutoModelLabel(validationResult.provider)
                        : validationResult.model}.{' '}
                    </>}
                    {validationResult.response && <>확인 응답: {validationResult.response}</>}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="mt-4 rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-2xl">
                <p className="text-sm font-semibold text-on-surface">DeepSeek 웹 보조</p>
                <p className="mt-1 text-xs leading-5 text-on-surface-variant">논문을 읽다가 다른 관점이 필요할 때 DeepSeek 웹에서 같은 질문을 한 번 더 확인합니다. PageDock은 질문을 자동 전송하거나 DeepSeek 답변을 자동으로 읽지 않습니다.</p>
              </div>
              <button
                type="button"
                onClick={() => void openDeepSeekWeb()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface transition-colors hover:bg-surface-container-high"
              >
                <Server size={14} /> DeepSeek 웹 열기
              </button>
            </div>
            <p className="mt-3 rounded-lg bg-surface-container px-3 py-2 text-[11px] leading-5 text-on-surface-variant">로그인은 DeepSeek 웹 화면에서 직접 합니다. 로그인 상태 유지를 위해 DeepSeek 전용 웹 세션이 이 PC에 저장될 수 있으며, PageDock은 비밀번호·쿠키·인증 토큰을 읽거나 저장하지 않습니다.</p>
            <button
              type="button"
              onClick={() => void clearDeepSeekWebSession()}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-high"
            >
              <Trash2 size={13} /> 저장된 웹 로그인 세션 삭제
            </button>
          </div>
        </section>

        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2 px-1">
            <Database size={16} strokeWidth={2} className="text-on-surface-variant" />
            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-on-surface-variant">리서치 자료 공급자</h2>
          </div>
          <ResearchSourcesCard />
        </section>

        {/* Library and backup */}
        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2 px-1">
            <FolderSync size={16} strokeWidth={2} className="text-on-surface-variant" />
            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-on-surface-variant">라이브러리와 백업</h2>
          </div>
          <div className="space-y-5 rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm">
            <div>
              <p className="text-sm font-medium text-on-surface">현재 라이브러리</p>
              <div className="mt-1 flex gap-2">
                <input
                  value={rootDraft}
                  onChange={(event) => setRootDraft(event.target.value)}
                  aria-label="PageDock Library 경로"
                  className="min-w-0 flex-1 rounded-lg border border-outline-variant/30 bg-surface-container px-3 py-2 font-mono text-xs text-on-surface-variant outline-none focus:border-outline"
                />
                <button type="button" onClick={() => void chooseLibraryRoot()} disabled={backupBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50">
                  <FolderOpen size={14} /> 폴더 선택
                </button>
                <button onClick={() => void saveLibraryRoot()} disabled={backupBusy || !rootDraft.trim()} className="rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50">
                  경로 저장
                </button>
              </div>
              <p className="mt-2 text-xs text-on-surface-variant">
                {libraryInfo?.oneDriveLikely
                  ? 'OneDrive 경로를 사용 중입니다. 공부 중인 Library를 동기화하면 충돌·부분 저장 위험이 있습니다. 가능하면 로컬 폴더로 옮기고, 아래의 별도 보호 사본을 사용해 주세요.'
                  : isNativeDesktop
                    ? 'PageDock Library는 이 PC의 로컬 폴더에 둡니다. v3 전체 복원은 비어 있는 별도 폴더에 준비하며, 복원 후 이 경로를 저장하고 앱을 다시 시작해 새 Library를 엽니다.'
                    : 'PageDock Library는 이 PC의 로컬 폴더에 두세요. NAS·클라우드에는 아래의 별도 보호 사본이나 읽기 전용 모바일 사본만 만듭니다.'}
              </p>
            </div>
            {!isNativeDesktop && <>
          <div className="mt-5 rounded-xl border border-outline-variant/25 bg-surface-container-low p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="inline-flex items-center gap-1.5 text-sm font-medium text-on-surface"><Smartphone size={15} /> 휴대폰에서 읽기</p>
                  <p className="mt-1 max-w-2xl text-xs leading-5 text-on-surface-variant">문서와 정리 노트·수집 메모를 직접 고른 읽기 전용 PDF입니다. PageDock Library가 원본이며, 휴대폰 사본의 수정은 PageDock으로 돌아오지 않습니다.</p>
                </div>
                {mobileBridge?.conflict && <span className="rounded-full bg-study-unclear-container px-2 py-1 text-[10px] font-semibold text-study-unclear">외부 수정 확인 필요</span>}
              </div>
              <ol className="mt-3 grid gap-2 text-[11px] leading-4 text-on-surface-variant sm:grid-cols-3">
                <li className="flex min-w-0 gap-2 rounded-lg bg-surface-container px-2.5 py-2"><span className="font-bold text-primary">1</span><span>문서와 정리 노트·수집 메모를 직접 선택합니다.</span></li>
                <li className="flex min-w-0 gap-2 rounded-lg bg-surface-container px-2.5 py-2"><span className="font-bold text-primary">2</span><span>별도 외부 폴더를 정합니다. 동기화 폴더를 고르거나 파일을 수동 복사할 수 있습니다.</span></li>
                <li className="flex min-w-0 gap-2 rounded-lg bg-surface-container px-2.5 py-2"><span className="font-bold text-primary">3</span><span><code className="rounded bg-surface-container-high px-1">Mobile/PageDock-Mobile.pdf</code>를 만들고 휴대폰에서 엽니다. 리더 기능에 따라 복사·다운로드해 오프라인으로 읽습니다.</span></li>
              </ol>
              <div className="mt-3 flex gap-2">
                <input
                  value={bridgeRootDraft}
                  onChange={(event) => setBridgeRootDraft(event.target.value)}
                  aria-label="모바일 읽기 사본 연결 폴더 경로"
                  placeholder="Google Drive 등의 별도 연결 폴더"
                  className="min-w-0 flex-1 rounded-lg border border-outline-variant/30 bg-surface-container px-3 py-2 font-mono text-xs text-on-surface-variant outline-none focus:border-outline"
                />
                <button type="button" onClick={() => void chooseBridgeRoot()} disabled={bridgeBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50">
                  <FolderOpen size={14} /> 폴더 선택
                </button>
                <button type="button" onClick={() => void saveBridgeRoot()} disabled={bridgeBusy} className="rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50">
                  연결 저장
                </button>
              </div>
              <p className="mt-2 text-[11px] leading-4 text-outline">Google Drive Desktop, OneDrive, Dropbox 등의 일반 동기화 폴더를 선택할 수 있습니다. 연결 폴더는 PageDock Library와 분리되어야 하며, PageDock은 해당 서비스에 직접 로그인하거나 동기화하지 않습니다.</p>

              <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl bg-surface-container px-3 py-2.5 text-xs text-on-surface-variant">
                <input
                  type="checkbox"
                  checked={mobileBridge?.autoPublishEnabled ?? false}
                  disabled={bridgeBusy || !mobileBridge?.bridgeRoot}
                  onChange={(event) => void setMobileAutoPublishEnabled(event.target.checked)}
                  className="mt-0.5 size-3.5 accent-primary"
                />
                <span>
                  <span className="block font-semibold text-on-surface">변경 후 자동 발행</span>
                  <span className="mt-0.5 block leading-4">기본은 꺼져 있습니다. 앱이 실행 중일 때 관련 기록을 저장한 뒤 90초 동안 변경이 없으면 갱신하며, 잦은 재생성을 막기 위해 자동 발행은 최소 10분 간격으로 실행됩니다.</span>
                </span>
              </label>

              <p className={`mt-3 text-xs font-medium ${mobileBridge?.status === 'conflict' || mobileBridge?.status === 'failed' ? 'text-study-unclear' : 'text-on-surface-variant'}`}>
                {mobileBridgeStatusMessage()}
              </p>
              {mobileBridge && !mobileBridge.shelf.length && !mobileBridge.knowledgeShelf?.length && (
                <p className="mt-2 rounded-lg bg-study-unclear-container px-3 py-2 text-[11px] leading-4 text-study-unclear">
                  선택한 문서와 지식이 없습니다. 지금 발행하면 기존 모바일 PDF를 내용 없는 읽기 사본으로 교체합니다. 이전 파일을 클라우드에서 지웠다는 뜻은 아닙니다.
                </p>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void publishMobileBridge(false)}
                  disabled={bridgeBusy || !mobileBridge?.bridgeRoot}
                  className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary disabled:opacity-50"
                >
                  {bridgeBusy ? <Loader2 size={14} className="animate-spin" /> : <Smartphone size={14} />}
                  휴대폰용 읽기 PDF 만들기
                </button>
                {mobileBridge?.conflict && (
                  <button
                    type="button"
                    onClick={() => void publishMobileBridge(true)}
                    disabled={bridgeBusy || !mobileBridge?.bridgeRoot}
                    className="inline-flex items-center gap-2 rounded-lg bg-study-unclear-container px-3 py-2 text-xs font-semibold text-study-unclear disabled:opacity-50"
                  >
                    수정본 보존 후 새로 만들기
                  </button>
                )}
              </div>
              <p className="mt-2 text-[11px] font-medium text-outline">모바일 사본은 백업이 아닙니다. 원본 PDF와 공부 기록을 복구하려면 아래의 PageDock 복구 백업을 사용하세요.</p>
              {mobileBridge?.artifact && (
                <p className="mt-2 text-[11px] text-on-surface-variant">마지막 모바일 사본: {new Date(mobileBridge.artifact.generatedAt).toLocaleString('ko-KR')} · {mobileBridge.artifact.fileName}</p>
              )}

              <div className="mt-4 rounded-xl bg-surface-container p-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-semibold text-on-surface">모바일 보관함</p>
                  <span className="text-[10px] text-outline">PDF 리더의 더보기 메뉴에서 현재 문서를 추가합니다.</span>
                </div>
                {!mobileBridge?.shelf.length ? (
                  <p className="mt-2 text-xs text-on-surface-variant">아직 넣은 문서가 없습니다. 중요한 문서만 직접 추가하면 예상치 못한 자료가 연결 폴더로 나가지 않습니다.</p>
                ) : (
                  <div className="mt-2 space-y-1.5">
                    {mobileBridge.shelf.map((item) => (
                      <div key={item.documentId} className="flex items-center gap-2 rounded-lg bg-surface-container-lowest px-2.5 py-2">
                        <span className="min-w-0 flex-1 truncate text-xs text-on-surface" title={item.path || item.title}>{item.title}</span>
                        {item.missing && <span className="text-[10px] text-study-unclear">원본 찾기 필요</span>}
                        <button type="button" onClick={() => void removeMobileShelfItem(item.documentId)} disabled={bridgeBusy} className="rounded px-1.5 py-1 text-[10px] text-on-surface-variant hover:bg-surface-container-high disabled:opacity-50">제거</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <MobileKnowledgeShelf
                selectedItems={mobileBridge?.knowledgeShelf ?? []}
                disabled={bridgeBusy}
                onSelectionChange={handleMobileKnowledgeSelectionChange}
              />
              <p className="mt-3 text-[11px] font-medium text-outline">모바일 PDF는 읽기 사본입니다. 원본 PDF와 지식·공부 기록을 복구하려면 별도의 PageDock 복구 ZIP을 사용하세요. PageDock은 연결 폴더에 쓴 것만 알 수 있으며 클라우드 동기화 완료를 확인하지 않습니다.</p>
              {bridgeMessage && <p className="mt-3 rounded-lg bg-surface-container px-3 py-2 text-xs text-on-surface">{bridgeMessage}</p>}
            </div>
            <div className="mt-5 rounded-xl border border-outline-variant/25 bg-surface-container-low p-4">
              <p className="text-sm font-medium text-on-surface">PageDock 복구 백업</p>
              <p className="mt-1 text-xs leading-5 text-on-surface-variant">PageDock의 원본 PDF와 공부 기록을 복구하기 위한 ZIP입니다. 모바일 읽기 사본과는 별개입니다. 수동 백업은 자동 삭제하지 않고, 자동 백업은 최신 3개만 유지합니다.</p>
              <div className="mt-4 rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-on-surface"><Server size={14} /> NAS 보호 사본 <span className="font-normal text-on-surface-variant">(선택)</span></p>
                    <p className="mt-1 max-w-2xl text-[11px] leading-4 text-on-surface-variant">Windows Library에서 먼저 검증한 PDF 제외 복구 ZIP을 별도 폴더에 세대별로 복사합니다. Synology SMB 공유 폴더를 Windows에서 연결한 뒤 그 안의 빈 폴더를 고르세요. NAS는 원본 저장소·보호 사본이며, PageDock Library나 SQLite를 직접 열어 쓰는 곳이 아닙니다.</p>
                  </div>
                  {backupReplica?.status === 'failed' && <span className="rounded-full bg-study-unclear-container px-2 py-1 text-[10px] font-semibold text-study-unclear">최근 복사 확인 필요</span>}
                </div>
                <div className="mt-3 flex gap-2">
                  <input
                    value={backupReplicaDraft}
                    onChange={(event) => setBackupReplicaDraft(event.target.value)}
                    aria-label="NAS 보호 사본 폴더 경로"
                    placeholder="예: Z:\\PageDock 또는 NAS 공유 폴더 안의 별도 폴더"
                    className="min-w-0 flex-1 rounded-lg border border-outline-variant/30 bg-surface-container px-3 py-2 font-mono text-xs text-on-surface-variant outline-none focus:border-outline"
                  />
                  <button type="button" onClick={() => void chooseBackupReplicaRoot()} disabled={backupReplicaBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50">
                    <FolderOpen size={14} /> 폴더 선택
                  </button>
                  <button type="button" onClick={() => void saveBackupReplicaRoot()} disabled={backupReplicaBusy} className="rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50">
                    연결 저장
                  </button>
                </div>
                <p className="mt-2 text-[11px] leading-4 text-outline">비밀번호·NAS 주소·Synology 계정은 PageDock에 저장하지 않습니다. Windows에서 이미 접근 가능한 로컬 폴더, 외장 드라이브, 또는 연결된 SMB 공유 폴더만 선택합니다.</p>
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-lg bg-surface-container px-3 py-2.5 text-xs text-on-surface-variant">
                  <input
                    type="checkbox"
                    checked={backupReplica?.automaticEnabled ?? false}
                    disabled={backupReplicaBusy || !backupReplica?.targetRoot}
                    onChange={(event) => void setAutomaticBackupReplicaEnabled(event.target.checked)}
                    className="mt-0.5 size-3.5 accent-primary"
                  />
                  <span>
                    <span className="block font-semibold text-on-surface">자동 보호 사본</span>
                    <span className="mt-0.5 block leading-4">기본은 꺼져 있습니다. PageDock이 만드는 일일 로컬 자동 백업이 성공한 뒤에만 같은 ZIP을 복사하며, NAS 연결 실패는 Reader 저장을 멈추지 않습니다. 자동 사본은 최근 {backupReplica?.automaticRetention ?? 14}개를 유지합니다.</span>
                  </span>
                </label>
                <p className={`mt-3 text-[11px] font-medium ${backupReplica?.status === 'failed' ? 'text-study-unclear' : 'text-on-surface-variant'}`}>
                  {!backupReplica?.targetRoot
                    ? '아직 별도 보호 사본 폴더가 없습니다. 이 PC의 Library는 로컬에서 계속 작동합니다.'
                    : backupReplica?.status === 'failed'
                      ? `최근 보호 사본 복사 실패 · ${backupReplica.lastFailureAt ? new Date(backupReplica.lastFailureAt).toLocaleString('ko-KR') : '시간을 확인하지 못함'} · Windows 원본과 로컬 백업은 정상입니다.`
                      : backupReplica?.lastAutomaticArtifact
                        ? `마지막 검증 사본 · ${new Date(backupReplica.lastAutomaticArtifact.copiedAt).toLocaleString('ko-KR')} · ${backupReplica.lastAutomaticArtifact.fileName}`
                        : backupReplica.automaticEnabled
                          ? '자동 보호 사본이 준비되었습니다. 다음 로컬 자동 백업 뒤에 NAS 폴더로 복사합니다.'
                          : '보호 사본 폴더가 준비되었습니다. 필요할 때 지금 보호 사본 만들기를 사용하세요.'}
                </p>
            <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void createBackupReplicaNow()}
                    disabled={backupReplicaBusy || !backupReplica?.targetRoot}
                    className="inline-flex items-center gap-2 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50"
                  >
                    {backupReplicaBusy ? <Loader2 size={14} className="animate-spin" /> : <Server size={14} />}
                    지금 보호 사본 만들기
                  </button>
                </div>
                {backupReplicaMessage && <p className="mt-3 rounded-lg bg-surface-container px-3 py-2 text-xs text-on-surface">{backupReplicaMessage}</p>}
              </div>
              </div>
            </>}
              <div className="mt-3 flex flex-wrap gap-2">
              <a
                href="/api/library/backup?includePdfs=true"
                onClick={(event) => {
                  if (window.pageDockDesktop?.exportBackupZip) {
                    event.preventDefault();
                    void exportManualBackup();
                  }
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary"
              >
                <Download size={14} /> 전체 복구 ZIP 내보내기
              </a>
              {!isNativeDesktop && <button
                type="button"
                onClick={() => void createManualBridgeBackup()}
                disabled={bridgeBusy || !mobileBridge?.bridgeRoot}
                className="inline-flex items-center gap-2 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50"
              >
                <Download size={14} /> 연결 폴더에 수동 복구 백업
              </button>}
              <button
                onClick={() => void createAutomaticBackup()}
                disabled={backupBusy}
                className="inline-flex items-center gap-2 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50"
              >
                {backupBusy ? <Loader2 size={14} className="animate-spin" /> : <FolderSync size={14} />}
                지금 자동 백업 만들기
              </button>
              <button
                onClick={() => {
                  if (window.pageDockDesktop?.inspectBackupZip) void restoreNativeBackup();
                  else importInputRef.current?.click();
                }}
                disabled={backupBusy}
                className="inline-flex items-center gap-2 rounded-lg bg-surface-container px-3 py-2 text-xs font-semibold text-on-surface disabled:opacity-50"
              >
                <Upload size={14} /> 복구 ZIP 가져오기
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void importBackup(file);
                }}
              />
              </div>
            <p className="text-[11px] text-outline">Windows 자동 ZIP은 PDF 원본을 제외한 v2 복구 자료 최근 {libraryInfo?.backupRetention || 3}개를 유지합니다. 전체 복구 ZIP은 SQLite 정적 스냅샷과 원본 PDF를 포함하는 v3입니다. v3 복원은 현재 Library를 보존하고 새 빈 폴더에 수행합니다. 복원한 폴더를 Library 경로로 저장한 뒤 앱을 완전히 종료하고 다시 실행해야 적용됩니다. 이전 v1/v2 ZIP은 현재 Library에 병합합니다. ZIP에는 로그인 토큰이 포함되지 않습니다.</p>
            {libraryInfo?.latestBackup && (
              <p className="text-[11px] text-on-surface-variant">
                마지막 자동 백업: {new Date(libraryInfo.latestBackup.modifiedAt).toLocaleString('ko-KR')} · {(libraryInfo.latestBackup.size / 1024).toFixed(1)}KB
              </p>
            )}
            {backupMessage && <p className="rounded-lg bg-surface-container px-3 py-2 text-xs text-on-surface">{backupMessage}</p>}

            <div className="border-t border-outline-variant/20 pt-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-medium text-on-surface">휴지통</p>
                <span className="text-[11px] text-outline">30일 뒤 자동 삭제</span>
              </div>
              {trashItems.length === 0 ? (
                <p className="text-xs text-on-surface-variant">휴지통이 비어 있습니다.</p>
              ) : (
                <div className="space-y-2">
                  {trashItems.map((item) => (
                    <div key={item.id} className="flex items-center gap-2 rounded-lg bg-surface-container px-3 py-2">
                      <span className="min-w-0 flex-1 truncate text-xs text-on-surface">{item.name}</span>
                      <span className="text-[10px] text-outline">{new Date(item.expiresAt).toLocaleDateString('ko-KR')} 삭제</span>
                      <button onClick={() => void restoreTrash(item.id)} className="rounded p-1 text-on-surface-variant hover:bg-surface-container-high" title="복원"><RotateCcw size={13} /></button>
                      <button onClick={() => void purgeTrash(item.id)} className="rounded p-1 text-error hover:bg-error-container/20" title="완전히 삭제"><Trash2 size={13} /></button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Server */}
        <section className="mb-8">
          <div className="mb-3 flex items-center gap-2 px-1">
            <Server size={16} strokeWidth={2} className="text-on-surface-variant" />
            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-on-surface-variant">실행 환경</h2>
          </div>
          <div className="space-y-4 rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-on-surface">로컬 실행 모드</p>
                <p className="text-xs text-on-surface-variant mt-0.5">논문과 연구 데이터는 사용자의 컴퓨터에 저장됩니다.</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-emerald-500" />
                <span className="text-xs font-medium text-emerald-700">정상</span>
              </div>
            </div>
            <PdfEngineSetupCard />
            <div className="border-t border-outline-variant/20 pt-4 text-xs leading-5 text-on-surface-variant">
              <p><span className="font-semibold text-on-surface">PageDock {APP_VERSION}</span> · Windows 10/11 x64 데스크톱</p>
              <DesktopUpdateCard />
              <p className="mt-1">Annot 프로젝트를 기반으로 수정했으며 Apache License 2.0을 따릅니다.</p>
            </div>
          </div>
        </section>

        {/* Appearance */}
        <section>
          <div className="mb-3 flex items-center gap-2 px-1">
            <Palette size={16} strokeWidth={2} className="text-on-surface-variant" />
            <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-on-surface-variant">화면</h2>
          </div>
          <div className="space-y-6 rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-on-surface">테마</p>
                <p className="text-xs text-on-surface-variant mt-0.5">논문 읽기에 집중한 밝고 간결한 화면</p>
              </div>
              <span className="px-3 py-1 rounded text-xs font-medium bg-surface-container text-on-surface-variant">
                기본
              </span>
            </div>

            <div>
              <div className="flex items-center justify-between gap-4 mb-2">
                <div>
                  <p className="text-sm font-medium text-on-surface">대화 글자 크기</p>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    AI 대화창에 표시되는 글자 크기를 조절합니다.
                  </p>
                </div>
                <span className="min-w-11 rounded bg-surface-container px-2 py-1 text-center text-xs font-semibold text-on-surface-variant">
                  {chatFontSize}px
                </span>
              </div>

              <input
                type="range"
                aria-label="대화 글자 크기"
                min={MIN_CHAT_FONT_SIZE}
                max={MAX_CHAT_FONT_SIZE}
                step={1}
                value={chatFontSize}
                onChange={(event) => handleChatFontSizeChange(Number(event.target.value))}
                className="w-full accent-primary"
              />

              <div className="mt-3 rounded-xl bg-surface-container px-3 py-3">
                <div className="text-[10px] uppercase tracking-wider text-outline mb-1">미리보기</div>
                <p
                  className="font-editorial text-on-surface leading-relaxed"
                  style={{ fontSize: `${chatFontSize}px` }}
                >
                  AI 답변은 대화창에서 이 크기로 표시됩니다.
                </p>
              </div>
            </div>
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}
