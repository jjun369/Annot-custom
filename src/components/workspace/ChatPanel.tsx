'use client';

import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react';
import { Send, Sparkles, Loader2, ChevronDown, X, CheckCircle2, AlertCircle, FileDown, RefreshCw, MapPin, Layers3, BookOpenText, ExternalLink } from 'lucide-react';
import { ChatMarkdown } from '@/components/workspace/ChatMarkdown';
import { AnswerMemoPreview, FollowUpAnswerActions, isMemoSaveCommand, type AnswerMemoSeed } from '@/components/chat/FollowUpThreadPanel';
import { DEFAULT_AI_PROVIDER } from '@/lib/ai-providers/config';
import { AUTO_MODEL_ID, getAutoModelLabel, normalizeModelPreference } from '@/lib/ai-providers/model-policy';
import {
  AUTO_REASONING_EFFORT,
  getReasoningEffortLabel,
  normalizeReasoningEffort,
  readStoredReasoningEffort,
  writeStoredReasoningEffort,
} from '@/lib/ai-providers/reasoning-policy';
import { MarkdownPreviewDialog } from '@/components/common/MarkdownPreviewDialog';
import { InfoHint } from '@/components/common/InfoHint';
import { KnowledgePromotionDialog, type KnowledgePromotionCandidate } from '@/components/knowledge/KnowledgePromotionDialog';
import { DeepSeekActions, DeepSeekComparisonDialog, DeepSeekImportDialog, DeepSeekPromptDialog } from '@/components/workspace/DeepSeekWebDialogs';
import { buildSessionSummaryMarkdown, getSessionSummaryMarkdownFileName } from '@/lib/session-summary-markdown';
import { useWorkspace } from '@/lib/workspace-store';
import { canRequestDeepSeekWebPerspective } from '@/lib/deepseek-web-bridge';
import { useDeepSeekBridge } from '@/components/workspace/useDeepSeekBridge';
import { AI_PROVIDER_EVENT, readStoredAIProvider } from '@/lib/provider-preferences';
import { AIProvider, ChatMessage, ChatRecordContextSnapshot, ChatSourceContext, ReasoningEffort, Session, SessionKind, SessionTurnSummary } from '@/types';
import { useFeedback } from '@/components/common/FeedbackProvider';
import {
  CHAT_FONT_SIZE_EVENT,
  DEFAULT_CHAT_FONT_SIZE,
  readStoredChatFontSize,
} from '@/lib/chat-preferences';
import { shouldSubmitChatOnEnter } from '@/lib/chat-keyboard';
import { buildKnowledgeSourceReaderUrl } from '@/lib/knowledge-retrieval';
import { studioDraftHrefFromRecordId } from '@/lib/studio-draft-search';
import { recordOriginForDisplay, recordProvenanceForDisplay } from '@/lib/record-display';
import type { ProviderModel } from '@/lib/ai-providers/types';
import { canReadChatPdf } from '@/lib/pdf-chat-scope';

const MAX_INPUT_HEIGHT = 180;

interface ToolUseEvent {
  type: 'tool_use';
  name?: string;
  input?: string;
}

interface ToolResultEvent {
  type: 'tool_result';
  name?: string;
  input?: string;
  output?: string;
  exitCode?: number | null;
}

interface StatusEvent {
  type: 'status';
  message?: string;
}

interface AssistantDeltaEvent {
  type: 'assistant_delta';
  text?: string;
}

interface FinalEvent {
  type: 'final';
  content?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  modelSource?: 'response' | 'resolved_request';
  reasoningEffortSource?: 'response' | 'resolved_request';
  provider?: AIProvider;
  session?: Session;
}

interface ErrorEvent {
  type: 'error';
  message?: string;
}

type ChatStreamEvent =
  | ToolUseEvent
  | ToolResultEvent
  | StatusEvent
  | AssistantDeltaEvent
  | FinalEvent
  | ErrorEvent;

type SummaryStatus = 'idle' | 'generating' | 'saved' | 'error';
type RecordSearchCoverage = { incomplete: boolean; recordScanLimitReached: boolean; documentListFailed: boolean; scannedRecordCount: number; scannedDocumentCount: number; totalDocumentCount: number; unscannedDocumentCount: number; unavailableDocumentCount: number; failedDocumentCount: number; matchingRecordCount: number; candidateLimitReached: boolean; resultLimitReached: boolean };
type RecordSearchSnapshot = ChatRecordContextSnapshot & { searchStatus?: RecordSearchCoverage };

function MaybeFollowUpAnswerActions({
  enabled,
  folderPath,
  sessionId,
  parentMessage,
  sourceContext,
  onMoveToPopout,
  onSaved,
  children,
}: {
  enabled: boolean;
  folderPath: string;
  sessionId: string;
  parentMessage: ChatMessage;
  sourceContext?: ChatSourceContext;
  onMoveToPopout: (handoff: { sessionId: string; threadId: string; parentMessageId: string }) => void;
  onSaved: () => void;
  children: ReactNode;
}) {
  if (!enabled) return <>{children}</>;
  return <FollowUpAnswerActions folderPath={folderPath} sessionId={sessionId} parentMessage={parentMessage}
    sourceContext={sourceContext} onMoveToPopout={onMoveToPopout} onSaved={onSaved}>{children}</FollowUpAnswerActions>;
}

interface SendPromptOptions {
  prompt: string;
  sourceContext?: ChatSourceContext;
  displayContent?: string;
  recordLookup?: { enabled: true; scope: 'document' | 'library'; page?: number; includeIds: string[]; snapshotHash: string };
}

interface SessionUiState {
  isLoading: boolean;
  sessionLoading: boolean;
  thinkingOpen: boolean;
  thinkingDraft: string;
  messages: ChatMessage[];
  turnSummaries: SessionTurnSummary[];
  summaryStatus: SummaryStatus;
  summaryStatusMessage: string;
  provider: AIProvider;
  selectedModel?: string;
  selectedReasoningEffort: ReasoningEffort;
  title?: string;
}

interface ComposerDraftState {
  input: string;
  sourceContext?: ChatSourceContext;
  deepSeekDirect: boolean;
}

function createDefaultSessionUiState(): SessionUiState {
  return {
    isLoading: false,
    sessionLoading: false,
    thinkingOpen: false,
    thinkingDraft: '',
    messages: [],
    turnSummaries: [],
    summaryStatus: 'idle',
    summaryStatusMessage: '',
    provider: DEFAULT_AI_PROVIDER,
    selectedModel: AUTO_MODEL_ID,
    selectedReasoningEffort: AUTO_REASONING_EFFORT,
  };
}

export function ChatPanel({ pdfChatWindowMode = false }: { pdfChatWindowMode?: boolean }) {
  const { notify } = useFeedback();
  const {
    activeSessionFolder,
    activeSessionKind,
    activeSessionPdfPath,
    activeSessionId,
    activePdf,
    treeRoot,
    openSession,
    toggleChat,
    activePdfPage,
    pendingChatRequest,
    consumeChatRequest,
    navigateToPdfSource,
    focusChatMessageId,
    consumeFocusChatMessage,
    notifyChatSaved,
    queueStudyCardRequest,
  } = useWorkspace();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [, setSessionUiMap] = useState<Record<string, SessionUiState>>({});
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [modelsError, setModelsError] = useState('');
  const [selectedModel, setSelectedModel] = useState(AUTO_MODEL_ID);
  const [selectedReasoningEffort, setSelectedReasoningEffort] = useState<ReasoningEffort>(readStoredReasoningEffort());
  const [selectedProvider, setSelectedProvider] = useState<AIProvider>(readStoredAIProvider());
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [thinkingDraft, setThinkingDraft] = useState('');
  const [turnSummaries, setTurnSummaries] = useState<SessionTurnSummary[]>([]);
  const [summaryStatus, setSummaryStatus] = useState<SummaryStatus>('idle');
  const [summaryStatusMessage, setSummaryStatusMessage] = useState('');
  const [sessionTitle, setSessionTitle] = useState('');
  const [summaryExportOpen, setSummaryExportOpen] = useState(false);
  const [memoPreviewSeed, setMemoPreviewSeed] = useState<AnswerMemoSeed | null>(null);
  const [chatFontSize, setChatFontSize] = useState(DEFAULT_CHAT_FONT_SIZE);
  const pdfScopeKey = JSON.stringify([activeSessionKind, activePdf?.documentId, activeSessionPdfPath || activePdf?.path]);
  const [pdfScopeChoice, setPdfScopeChoice] = useState<{ key: string; scope: 'pdf' | 'page' | 'general' }>({ key: pdfScopeKey, scope: 'general' });
  if (pdfScopeChoice.key !== pdfScopeKey) setPdfScopeChoice({ key: pdfScopeKey, scope: 'general' });
  const pdfScope = pdfScopeChoice.key === pdfScopeKey ? pdfScopeChoice.scope : 'general';
  const setPdfScope = (scope: 'pdf' | 'page' | 'general') => setPdfScopeChoice({ key: pdfScopeKey, scope });
  const [recordLookupEnabled, setRecordLookupEnabled] = useState(false);
  const [recordLookupScope, setRecordLookupScope] = useState<'document' | 'library'>('document');
  const [recordPreview, setRecordPreview] = useState<ChatRecordContextSnapshot | null>(null);
  const [recordCandidates, setRecordCandidates] = useState<RecordSearchSnapshot | null>(null);
  const [recordPreviewQuery, setRecordPreviewQuery] = useState('');
  const [recordPreviewLoading, setRecordPreviewLoading] = useState(false);
  const [recordPreviewError, setRecordPreviewError] = useState('');
  const [includedRecordIds, setIncludedRecordIds] = useState<string[]>([]);
  const [recordPreviewHash, setRecordPreviewHash] = useState('');
  const recordSearchEpochRef = useRef(0);
  const [composerSelectionSourceContext, setComposerSelectionSourceContext] = useState<ChatSourceContext | undefined>();
  const [pendingSelectionCandidate, setPendingSelectionCandidate] = useState<ChatSourceContext | null>(null);
  const [confirmSelectionReplacement, setConfirmSelectionReplacement] = useState(false);
  const [pendingSelectionPopout, setPendingSelectionPopout] = useState(false);
  const [pdfChatOwnerState, setPdfChatOwnerState] = useState<DesktopPdfChatState | null>(null);
  const [pdfChatPopoutPending, setPdfChatPopoutPending] = useState(false);
  const pendingTransferIdsRef = useRef<Set<string>>(new Set());
  const [deepSeekDirectComposer, setDeepSeekDirectComposer] = useState(false);
  const [knowledgePromotionCandidate, setKnowledgePromotionCandidate] = useState<KnowledgePromotionCandidate | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const skipSessionHydrationRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const sessionUiMapRef = useRef<Record<string, SessionUiState>>({});
  const pendingRequestIdsRef = useRef<Set<string>>(new Set());
  const modelFetchEpochRef = useRef(0);
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const sendPromptRef = useRef<(options: SendPromptOptions) => Promise<void>>(async () => undefined);
  const ensureSessionIdRef = useRef<() => Promise<string>>(async () => { throw new Error('대화를 준비하지 못했습니다.'); });
  const composerDraftsRef = useRef<Record<string, ComposerDraftState>>({});
  const composerKeyRef = useRef<string | null>(null);

  const sessionLabel = activeSessionKind === 'pdf' ? 'PDF 대화' : '폴더 대화';
  const exportSession = useMemo<Session>(() => ({
    id: activeSessionId || 'preview-session',
    folderPath: activeSessionFolder || '',
    sessionKind: activeSessionKind || 'folder',
    pdfPath: activeSessionKind === 'pdf' ? (activeSessionPdfPath || activePdf?.path || undefined) : undefined,
    provider: selectedProvider,
    title: sessionTitle || (
      activeSessionKind === 'pdf'
        ? `${(activePdf?.name || activeSessionPdfPath?.split('/').at(-1) || 'PDF').replace(/\.pdf$/i, '')} 대화`
        : `${activeSessionFolder?.split('/').filter(Boolean).at(-1) || '라이브러리'} 연구 대화`
    ),
    createdAt: '',
    updatedAt: '',
    messages,
    turnSummaries,
    model: selectedModel || undefined,
    reasoningEffort: selectedReasoningEffort,
  }), [
    activePdf,
    activeSessionFolder,
    activeSessionId,
    activeSessionKind,
    activeSessionPdfPath,
    messages,
    selectedModel,
    selectedReasoningEffort,
    selectedProvider,
    sessionTitle,
    turnSummaries,
  ]);
  const summaryMarkdown = useMemo(
    () => buildSessionSummaryMarkdown(exportSession),
    [exportSession],
  );
  const summaryMarkdownFileName = useMemo(
    () => getSessionSummaryMarkdownFileName(exportSession),
    [exportSession],
  );
  const exportableTurnCount = useMemo(() => {
    let count = 0;

    for (let index = 0; index < messages.length; index += 1) {
      if (messages[index]?.role !== 'user') {
        continue;
      }

      const hasAssistantReply = messages.slice(index + 1).some((message) => message.role === 'assistant');
      if (hasAssistantReply) {
        count += 1;
      }
    }

    return count;
  }, [messages]);
  const selectedModelConfig = useMemo(
    () => models.find((model) => model.id === selectedModel)
      ?? (selectedModel === AUTO_MODEL_ID ? models[0] : undefined),
    [models, selectedModel],
  );
  const reasoningLevels = useMemo(() => {
    if (selectedProvider !== 'codex') return [];
    return selectedModelConfig?.supported_reasoning_levels
      ?.map((level) => level.effort)
      .filter((effort) => effort !== AUTO_REASONING_EFFORT) ?? [];
  }, [selectedModelConfig, selectedProvider]);
  const selectedModelMissing = Boolean(
    selectedModel && selectedModel !== AUTO_MODEL_ID && !models.some((model) => model.id === selectedModel && model.catalog_status !== 'unconfirmed'),
  );
  const defaultReasoningLabel = selectedModelConfig?.default_reasoning_level
    ? getReasoningEffortLabel(selectedModelConfig.default_reasoning_level)
    : null;
  const buildSessionQuery = (
    folderPath: string,
    sessionKind: SessionKind,
    provider: AIProvider,
    pdfPath?: string | null,
  ) => {
    const params = new URLSearchParams({
      folderPath,
      sessionKind,
      provider,
    });

    if (sessionKind === 'pdf' && pdfPath) {
      params.set('pdfPath', pdfPath);
    }

    return params;
  };

  const pickLatestSession = (sessionList: unknown): Session | null => {
    if (!Array.isArray(sessionList)) return null;

    const sessions = sessionList.filter((item): item is Session => (
      typeof item === 'object' &&
      item !== null &&
      'id' in item &&
      'updatedAt' in item &&
      'folderPath' in item &&
      typeof item.id === 'string' &&
      typeof item.updatedAt === 'string' &&
      typeof item.folderPath === 'string'
    ));

    return sessions.sort((a, b) => (
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    ))[0] ?? null;
  };

  const applyVisibleSessionState = useCallback((state: SessionUiState) => {
    setMessages(state.messages);
    setIsLoading(state.isLoading);
    setSessionLoading(state.sessionLoading);
    setThinkingOpen(state.thinkingOpen);
    setThinkingDraft(state.thinkingDraft);
    setTurnSummaries(state.turnSummaries);
    setSummaryStatus(state.summaryStatus);
    setSummaryStatusMessage(state.summaryStatusMessage);
    setSelectedProvider(state.provider);
    setSessionTitle(state.title || '');
    if (state.selectedModel) {
      setSelectedModel(state.selectedModel);
    }
    setSelectedReasoningEffort(state.selectedReasoningEffort);
  }, []);

  const resetVisibleSessionState = useCallback(() => {
    setMessages([]);
    setIsLoading(false);
    setSessionLoading(false);
    setThinkingOpen(false);
    setThinkingDraft('');
    setTurnSummaries([]);
    setSummaryStatus('idle');
    setSummaryStatusMessage('');
    setSessionTitle('');
    setSelectedProvider(readStoredAIProvider());
    setSelectedReasoningEffort(readStoredReasoningEffort());
  }, []);

  const commitSessionUiState = useCallback((
    sessionId: string,
    updater: (current: SessionUiState) => SessionUiState,
  ): SessionUiState => {
    const current = sessionUiMapRef.current[sessionId] ?? createDefaultSessionUiState();
    const nextState = updater(current);
    const nextMap = {
      ...sessionUiMapRef.current,
      [sessionId]: nextState,
    };

    sessionUiMapRef.current = nextMap;
    setSessionUiMap(nextMap);

    if (activeSessionIdRef.current === sessionId) {
      applyVisibleSessionState(nextState);
    }

    return nextState;
  }, [applyVisibleSessionState]);

  const deepSeek = useDeepSeekBridge({
    activeSessionId,
    activeSessionFolder,
    messages,
    isCurrentSession: (sessionId) => activeSessionIdRef.current === sessionId,
    commitSessionMessages: (sessionId, nextMessages) => {
      commitSessionUiState(sessionId, (current) => {
        const serverMessages = new Map(nextMessages.map((message) => [message.id, message]));
        const mergedMessages = current.messages.map((message) => serverMessages.get(message.id) ?? message);
        const visibleIds = new Set(current.messages.map((message) => message.id));
        for (const message of nextMessages) {
          if (!visibleIds.has(message.id)) mergedMessages.push(message);
        }
        return { ...current, messages: mergedMessages };
      });
    },
    notify,
    notifyChatSaved,
    ensureSessionId: () => ensureSessionIdRef.current(),
  });

  useEffect(() => {
    void fetchModels(selectedProvider);
  }, [selectedProvider]);
  useEffect(() => {
    const syncChatFontSize = () => {
      setChatFontSize(readStoredChatFontSize());
    };

    syncChatFontSize();

    const handleStorage = (event: StorageEvent) => {
      if (event.key) {
        syncChatFontSize();
      }
    };
    const handleFontSizeEvent = () => {
      syncChatFontSize();
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(CHAT_FONT_SIZE_EVENT, handleFontSizeEvent);

    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(CHAT_FONT_SIZE_EVENT, handleFontSizeEvent);
    };
  }, []);
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);
  useEffect(() => {
    const baseKey = activeSessionFolder
      ? `${activeSessionFolder}:${activeSessionPdfPath || activePdf?.path || ''}`
      : null;
    const nextKey = activeSessionId ? `session:${activeSessionId}` : (baseKey ? `draft:${baseKey}` : null);
    if (composerKeyRef.current === nextKey) return;
    const previousKey = composerKeyRef.current;
    if (previousKey) {
      composerDraftsRef.current[previousKey] = {
        input,
        sourceContext: composerSelectionSourceContext,
        deepSeekDirect: deepSeekDirectComposer,
      };
    }
    const nextDraft = nextKey ? composerDraftsRef.current[nextKey] : undefined;
    const carryDraft = nextKey?.startsWith('session:') && previousKey?.startsWith('draft:')
      ? composerDraftsRef.current[previousKey]
      : undefined;
    const draft = nextDraft ?? carryDraft;
    composerKeyRef.current = nextKey;
    setInput(draft?.input ?? '');
    setComposerSelectionSourceContext(draft?.sourceContext);
    setDeepSeekDirectComposer(draft?.deepSeekDirect ?? false);
  }, [activePdf?.path, activeSessionFolder, activeSessionId, activeSessionPdfPath, composerSelectionSourceContext, deepSeekDirectComposer, input]);
  useEffect(() => {
    if (selectedModel) window.localStorage.setItem('annot-last-model', normalizeModelPreference(selectedModel));
  }, [selectedModel]);
  useEffect(() => {
    writeStoredReasoningEffort(selectedReasoningEffort);
  }, [selectedReasoningEffort]);
  useEffect(() => {
    if (
      selectedProvider === 'codex' &&
      selectedReasoningEffort !== AUTO_REASONING_EFFORT &&
      !reasoningLevels.includes(selectedReasoningEffort)
    ) {
      setSelectedReasoningEffort(AUTO_REASONING_EFFORT);
    }
  }, [reasoningLevels, selectedProvider, selectedReasoningEffort]);
  useEffect(() => {
    const syncProvider = () => {
      if (!activeSessionIdRef.current) {
        setSelectedProvider(readStoredAIProvider());
      }
    };

    syncProvider();
    window.addEventListener('storage', syncProvider);
    window.addEventListener(AI_PROVIDER_EVENT, syncProvider);

    return () => {
      window.removeEventListener('storage', syncProvider);
      window.removeEventListener(AI_PROVIDER_EVENT, syncProvider);
    };
  }, []);

  useEffect(() => {
    if (!activeSessionFolder || !activeSessionKind || activeSessionId) return;

    let cancelled = false;

    const attachLatestSession = async () => {
      try {
        const params = buildSessionQuery(activeSessionFolder, activeSessionKind, selectedProvider, activeSessionPdfPath);
        const res = await fetch(`/api/sessions?${params.toString()}`);
        const data = await res.json();
        const latestSession = pickLatestSession(data);

        if (!cancelled && latestSession) {
          setSelectedProvider(latestSession.provider || readStoredAIProvider() || DEFAULT_AI_PROVIDER);
          openSession(latestSession);
        }
      } catch {
        // Fall back to starting a new session on first send.
      }
    };

    void attachLatestSession();

    return () => {
      cancelled = true;
    };
  }, [activeSessionFolder, activeSessionId, activeSessionKind, activeSessionPdfPath, openSession, selectedProvider]);

  useEffect(() => {
    if (!activeSessionFolder || !activeSessionId) {
      resetVisibleSessionState();
      return;
    }

    const cachedSessionUi = sessionUiMapRef.current[activeSessionId];
    if (cachedSessionUi && (!cachedSessionUi.sessionLoading || cachedSessionUi.messages.length > 0)) {
      if (skipSessionHydrationRef.current === activeSessionId && cachedSessionUi.messages.length > 0) {
        skipSessionHydrationRef.current = null;
      }
      applyVisibleSessionState(cachedSessionUi);
      return;
    }

    let cancelled = false;

    const loadSession = async () => {
      commitSessionUiState(activeSessionId, (current) => ({
        ...current,
        sessionLoading: true,
      }));
      try {
        const params = new URLSearchParams({
          folderPath: activeSessionFolder,
          sessionId: activeSessionId,
        });
        const res = await fetch(`/api/sessions?${params.toString()}`);
        const data = await res.json();
        if (!cancelled) {
          const canKeepOptimisticSession = skipSessionHydrationRef.current === activeSessionId
            && (sessionUiMapRef.current[activeSessionId]?.messages.length ?? 0) > 0;
          if (canKeepOptimisticSession) {
            skipSessionHydrationRef.current = null;
            commitSessionUiState(activeSessionId, (current) => ({ ...current, sessionLoading: false }));
            return;
          }
          commitSessionUiState(activeSessionId, (current) => ({
            ...current,
            messages: Array.isArray(data.messages) ? data.messages : [],
            turnSummaries: Array.isArray(data.turnSummaries) ? data.turnSummaries : [],
            summaryStatus: 'idle',
            summaryStatusMessage: '',
            provider: data.provider || current.provider || readStoredAIProvider() || DEFAULT_AI_PROVIDER,
            sessionLoading: false,
            selectedModel: typeof data.model === 'string' && data.model ? data.model : current.selectedModel,
            selectedReasoningEffort: normalizeReasoningEffort(data.reasoningEffort),
            title: typeof data.title === 'string' ? data.title : current.title,
          }));
        }
      } catch {
        if (!cancelled) {
          commitSessionUiState(activeSessionId, (current) => ({
            ...current,
            messages: [],
            turnSummaries: [],
            summaryStatus: 'idle',
            summaryStatusMessage: '',
            sessionLoading: false,
          }));
        }
      }
    };

    void loadSession();

    return () => {
      cancelled = true;
    };
  }, [
    activeSessionFolder,
    activeSessionId,
    applyVisibleSessionState,
    commitSessionUiState,
    resetVisibleSessionState,
  ]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) {
      return;
    }

    textarea.style.height = '0px';
    const nextHeight = Math.min(textarea.scrollHeight, MAX_INPUT_HEIGHT);
    textarea.style.height = `${nextHeight}px`;
    textarea.style.overflowY = textarea.scrollHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
  }, [chatFontSize, input]);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setShowModelPicker(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const fetchModels = async (provider: AIProvider) => {
    const epoch = ++modelFetchEpochRef.current;
    setModelsLoading(true);
    setModels([]);
    setModelsError('');
    try {
      const params = new URLSearchParams({ provider });
      const res = await fetch(`/api/models?${params.toString()}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null) as { models?: ProviderModel[]; error?: string } | null;
      if (!res.ok || !Array.isArray(data?.models) || data.models.length === 0) {
        throw new Error(data?.error || '계정 모델 목록을 가져오지 못했습니다. 새로고침해 주세요.');
      }
      if (epoch !== modelFetchEpochRef.current) return;
      setModels(data.models.filter((model) => typeof model?.id === 'string' && model.id.trim()));
      setModelsError('');
    } catch (error) {
      if (epoch === modelFetchEpochRef.current) {
        setModelsError(error instanceof Error ? error.message : '계정 모델 목록을 가져오지 못했습니다.');
      }
    } finally {
      if (epoch === modelFetchEpochRef.current) setModelsLoading(false);
    }
  };

  const ensureSessionId = async (): Promise<string> => {
    if (activeSessionId) {
      return activeSessionId;
    }

    if (!activeSessionFolder || !activeSessionKind) {
      throw new Error('선택된 폴더가 없습니다.');
    }

    const params = buildSessionQuery(activeSessionFolder, activeSessionKind, selectedProvider, activeSessionPdfPath);
    const existingSessionsRes = await fetch(`/api/sessions?${params.toString()}`);
    const existingSessions = await existingSessionsRes.json();
    const latestSession = pickLatestSession(existingSessions);

    if (latestSession) {
      setSelectedProvider(latestSession.provider || readStoredAIProvider() || DEFAULT_AI_PROVIDER);
      skipSessionHydrationRef.current = latestSession.id;
      openSession(latestSession);
      return latestSession.id;
    }

    const pdfSessionName = (activePdf?.name
      || activeSessionPdfPath?.split('/').at(-1)
      || 'PDF').replace(/\.pdf$/i, '');
    const fallbackTitle = activeSessionKind === 'pdf' && activeSessionPdfPath
      ? `${pdfSessionName} 대화`
      : `${activeSessionFolder.split('/').filter(Boolean).at(-1) || '라이브러리'} 연구 대화`;

    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folderPath: activeSessionFolder,
        title: fallbackTitle,
        model: selectedModel || undefined,
        reasoningEffort: selectedReasoningEffort,
        provider: selectedProvider,
        sessionKind: activeSessionKind,
        pdfPath: activeSessionKind === 'pdf' ? activeSessionPdfPath : null,
      }),
    });
    const data = await res.json();

    if (!res.ok || !data?.id) {
      throw new Error(typeof data?.error === 'string' ? data.error : '대화를 시작하지 못했습니다.');
    }

    skipSessionHydrationRef.current = data.id as string;
    setSelectedProvider((data.provider as AIProvider) || selectedProvider);
    openSession(data as Session);
    return data.id as string;
  };
  ensureSessionIdRef.current = ensureSessionId;

  const openPdfChatWindow = useCallback(async (
    sourceContext: ChatSourceContext | undefined = composerSelectionSourceContext,
    draftInput = input,
  ) => {
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge || activeSessionKind !== 'pdf' || !activeSessionFolder || !(activeSessionPdfPath || activePdf?.path)) {
      notify('PDF 질문창을 열 수 없습니다.', 'error');
      return;
    }
    setPdfChatPopoutPending(true);
    try {
      const sessionId = await ensureSessionIdRef.current();
      const currentState = await bridge.getState(sessionId);
      const transfer = currentState.composerOwner === 'popup'
        ? undefined
        : { composer: { input: draftInput, ...(sourceContext ? { sourceContext } : {}) } };
      const result = await bridge.open({ sessionId, documentId: activePdf?.documentId }, transfer);
      setPdfChatOwnerState(result.state);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'PDF 질문창을 열지 못했습니다.', 'error');
    } finally {
      setPdfChatPopoutPending(false);
    }
  }, [activePdf?.documentId, activePdf?.path, activeSessionFolder, activeSessionKind, activeSessionPdfPath, composerSelectionSourceContext, input, notify]);

  const applyPdfChatTransfer = async (state: DesktopPdfChatState) => {
    if (!state.transferId || state.sessionId !== activeSessionIdRef.current || pendingTransferIdsRef.current.has(state.transferId)) return;
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge) return;
    pendingTransferIdsRef.current.add(state.transferId);
    try {
      const transfer = await bridge.takeTransfer(state.sessionId, state.transferId);
      if (!transfer?.composer || state.sessionId !== activeSessionIdRef.current) return;
      setInput(transfer.composer.input);
      setComposerSelectionSourceContext(transfer.composer.sourceContext);
      setDeepSeekDirectComposer(false);
      setPdfChatOwnerState(state);
    } catch (error) {
      notify(error instanceof Error ? error.message : '질문 초안을 돌려받지 못했습니다.', 'error');
    } finally {
      pendingTransferIdsRef.current.delete(state.transferId);
    }
  };
  const applyPdfChatTransferRef = useRef(applyPdfChatTransfer);
  applyPdfChatTransferRef.current = applyPdfChatTransfer;

  useEffect(() => {
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge || activeSessionKind !== 'pdf' || !activeSessionId) {
      setPdfChatOwnerState(null);
      return;
    }
    let cancelled = false;
    const acceptState = (nextState: DesktopPdfChatState) => {
      if (cancelled || nextState.sessionId !== activeSessionIdRef.current) return;
      setPdfChatOwnerState(nextState);
      if (nextState.composerOwner === 'main' && nextState.transferId) {
        void applyPdfChatTransferRef.current(nextState);
      }
    };
    const offState = bridge.onStateChanged(acceptState);
    const offReturn = bridge.onReturn(acceptState);
    void bridge.getState(activeSessionId).then(acceptState).catch(() => undefined);
    return () => {
      cancelled = true;
      offState();
      offReturn();
    };
  }, [activeSessionId, activeSessionKind]);

  useEffect(() => {
    if (!pdfChatWindowMode) return;
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge) return;
    let cancelled = false;
    void bridge.getBootstrap().then((bootstrap) => {
      if (cancelled || !bootstrap || bootstrap.sessionId !== activeSessionId) return;
      setPdfChatOwnerState(bootstrap.state);
      return bridge.takeTransfer(bootstrap.sessionId, bootstrap.state.transferId).then((transfer) => {
        if (cancelled || !transfer?.composer) return;
        setInput(transfer.composer.input);
        setComposerSelectionSourceContext(transfer.composer.sourceContext);
      });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [activeSessionId, pdfChatWindowMode]);

  useEffect(() => {
    if (!pdfChatWindowMode) return;
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge) return;
    const returnToReader = () => {
      if (!pdfChatOwnerState || pdfChatOwnerState.composerOwner !== 'popup' || pdfChatOwnerState.sessionId !== activeSessionId) return;
      if (isLoading) {
        notify('답변이 끝난 뒤 Reader로 돌아와 주세요.', 'error');
        return;
      }
      const transfer: DesktopPdfChatTransfer = {
        composer: { input: inputRef.current?.value ?? input, ...(composerSelectionSourceContext ? { sourceContext: composerSelectionSourceContext } : {}) },
      };
      void bridge.returnToReader(pdfChatOwnerState, transfer).then((result) => {
        if (!result.delivered) notify('PDF 초안 전달을 확인하지 못했습니다. 다시 시도해 주세요.', 'error');
      }).catch((error: unknown) => notify(error instanceof Error ? error.message : 'Reader로 돌아가지 못했습니다.', 'error'));
    };
    window.addEventListener('pagedock-pdf-chat-return-request', returnToReader);
    return () => window.removeEventListener('pagedock-pdf-chat-return-request', returnToReader);
  }, [activeSessionId, composerSelectionSourceContext, input, isLoading, notify, pdfChatOwnerState, pdfChatWindowMode]);

  const normalizeComparableText = (value: string): string => (
    value
      .replace(/\r/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .toLowerCase()
  );

  const stripThinkingOverlap = (finalContent: string, liveDraft: string): string => {
    const finalTrimmed = finalContent.trim();
    const draftTrimmed = liveDraft.trim();

    if (!draftTrimmed || !finalTrimmed) {
      return finalContent;
    }

    const normalizedDraft = normalizeComparableText(draftTrimmed);
    const normalizedFinal = normalizeComparableText(finalTrimmed);

    if (normalizedFinal === normalizedDraft) {
      return finalContent;
    }

    const draftBlocks = draftTrimmed
      .split(/\n\s*\n+/)
      .map((block) => block.trim())
      .filter(Boolean)
      .map((block) => normalizeComparableText(block));
    const finalBlocks = finalTrimmed
      .split(/\n\s*\n+/)
      .map((block) => block.trim())
      .filter(Boolean);

    if (draftBlocks.length > 0 && finalBlocks.length > 1) {
      let matchedBlockCount = 0;
      for (const block of finalBlocks) {
        const normalizedBlock = normalizeComparableText(block);
        if (normalizedBlock.length < 40 || !draftBlocks.includes(normalizedBlock)) {
          break;
        }
        matchedBlockCount += 1;
      }

      if (matchedBlockCount > 0 && matchedBlockCount < finalBlocks.length) {
        return finalBlocks.slice(matchedBlockCount).join('\n\n').trim();
      }
    }

    const draftLines = draftTrimmed
      .split('\n')
      .map((line) => normalizeComparableText(line))
      .filter((line) => line.length >= 20);
    const finalLines = finalTrimmed.split('\n');

    if (draftLines.length > 0 && finalLines.length > 1) {
      let matchedLineCount = 0;
      for (const line of finalLines) {
        const normalizedLine = normalizeComparableText(line);
        if (normalizedLine.length < 20 || !draftLines.includes(normalizedLine)) {
          break;
        }
        matchedLineCount += 1;
      }

      if (matchedLineCount > 0 && matchedLineCount < finalLines.length) {
        return finalLines.slice(matchedLineCount).join('\n').trim();
      }
    }

    if (finalTrimmed.startsWith(draftTrimmed) && finalTrimmed.length > draftTrimmed.length) {
      const stripped = finalTrimmed.slice(draftTrimmed.length).trimStart();
      return stripped || finalContent;
    }

    const normalizedFinalWords = finalTrimmed.split(/\s+/);
    const normalizedDraftWords = draftTrimmed.split(/\s+/);

    const draftWordString = normalizedDraftWords.join(' ');
    const finalWordString = normalizedFinalWords.join(' ');

    if (finalWordString.startsWith(draftWordString) && normalizedFinalWords.length > normalizedDraftWords.length) {
      return normalizedFinalWords.slice(normalizedDraftWords.length).join(' ');
    }

    return finalContent;
  };

  const handleStreamEvent = (
    sessionId: string,
    event: ChatStreamEvent,
    updatedMessages: ChatMessage[],
    fallbackModel: string,
  ) => {
    if (event.type === 'status' || event.type === 'tool_use' || event.type === 'tool_result') {
      return;
    }

    if (event.type === 'assistant_delta' && event.text) {
      commitSessionUiState(sessionId, (current) => ({
        ...current,
        isLoading: true,
        thinkingDraft: `${current.thinkingDraft}${event.text}`,
      }));
      return;
    }

    if (event.type === 'final') {
      const currentUiState = sessionUiMapRef.current[sessionId] ?? createDefaultSessionUiState();
      const finalContent = stripThinkingOverlap(event.content || '', currentUiState.thinkingDraft);
      const sessionMessages = Array.isArray(event.session?.messages)
        ? event.session!.messages
        : [
          ...updatedMessages,
          {
            id: `c${Date.now()}`,
            role: 'assistant' as const,
            content: finalContent,
            timestamp: new Date().toISOString(),
            model: event.model || fallbackModel,
            ...(event.reasoningEffort ? { reasoningEffort: event.reasoningEffort } : {}),
            ...(event.modelSource ? { modelSource: event.modelSource } : {}),
            ...(event.reasoningEffortSource ? { reasoningEffortSource: event.reasoningEffortSource } : {}),
          },
        ];

      commitSessionUiState(sessionId, (current) => ({
        ...current,
        messages: sessionMessages,
        turnSummaries: current.turnSummaries,
        isLoading: false,
        sessionLoading: false,
        thinkingDraft: '',
        thinkingOpen: false,
        summaryStatus: 'idle',
        summaryStatusMessage: '',
        selectedModel: normalizeModelPreference(event.session?.model ?? current.selectedModel ?? fallbackModel),
        selectedReasoningEffort: normalizeReasoningEffort(
          event.session?.reasoningEffort ?? current.selectedReasoningEffort,
        ),
        provider: event.provider || current.provider,
        title: event.session?.title || current.title,
      }));
      notifyChatSaved();
      return;
    }

    if (event.type === 'error') {
      commitSessionUiState(sessionId, (current) => ({
        ...current,
        messages: [
          ...updatedMessages,
            {
              id: `c${Date.now()}`,
              role: 'assistant',
              content: `**오류:** ${event.message || 'AI에 연결하지 못했습니다. 설정에서 연결 상태를 확인해 주세요.'}`,
              timestamp: new Date().toISOString(),
            },
        ],
        isLoading: false,
        sessionLoading: false,
        thinkingDraft: '',
        thinkingOpen: false,
      }));
    }
  };

  const sendPrompt = async ({
    prompt,
    sourceContext,
    displayContent,
    recordLookup,
  }: SendPromptOptions) => {
    if (!prompt.trim() || isLoading || !activeSessionFolder || !activeSessionKind) return;
    if (selectedModelMissing) {
      notify('저장된 모델을 계정에서 찾을 수 없습니다. 모델 목록을 새로고침하고 모델을 다시 선택해 주세요.', 'error');
      return;
    }
    let targetSessionId: string | null = null;

    const userMessage = {
      id: `c${Date.now()}`,
      role: 'user' as const,
      content: displayContent || prompt.trim(),
      timestamp: new Date().toISOString(),
      sourceContext,
    };

    try {
      const sessionId = await ensureSessionId();
      targetSessionId = sessionId;
      const updated = [...messages, userMessage];
      commitSessionUiState(sessionId, (current) => ({
        ...current,
        messages: updated,
        turnSummaries: [],
        isLoading: true,
        sessionLoading: false,
        thinkingDraft: '',
        thinkingOpen: false,
        summaryStatus: 'idle',
        summaryStatusMessage: '',
        selectedModel: selectedModel || current.selectedModel,
        selectedReasoningEffort,
      }));

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderPath: activeSessionFolder,
          sessionId,
          prompt: prompt.trim(),
          model: selectedModel,
          reasoningEffort: selectedReasoningEffort,
          currentPdfPath: canReadChatPdf(sourceContext, activeSessionPdfPath || activePdf?.path)
            ? (activeSessionPdfPath || activePdf?.path) : null,
          allowPdfRead: selectedProvider === 'codex' && canReadChatPdf(sourceContext, activeSessionPdfPath || activePdf?.path),
          sourceContext,
          ...(recordLookup ? { recordLookup } : {}),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(typeof data?.error === 'string' ? data.error : 'AI에 연결하지 못했습니다.');
      }

      if (!res.body) {
        throw new Error('Streaming response is not available.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        let newlineIndex = buffer.indexOf('\n');

        while (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);

          if (line) {
            const event = JSON.parse(line) as ChatStreamEvent;
            handleStreamEvent(sessionId, event, updated, selectedModel);
          }

          newlineIndex = buffer.indexOf('\n');
        }
      }

      const trailing = buffer.trim();
      if (trailing) {
        const event = JSON.parse(trailing) as ChatStreamEvent;
        handleStreamEvent(sessionId, event, updated, selectedModel);
      }
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : 'AI에 연결하지 못했습니다. 설정에서 연결 상태를 확인해 주세요.';
      if (targetSessionId) {
        commitSessionUiState(targetSessionId, (current) => ({
          ...current,
          messages: [
            ...current.messages,
            {
              id: `c${Date.now()}`,
              role: 'assistant' as const,
              content: `**Error:** ${message}`,
              timestamp: new Date().toISOString(),
            },
          ],
          isLoading: false,
          sessionLoading: false,
          thinkingDraft: '',
          thinkingOpen: false,
        }));
      } else {
        setMessages((current) => [...current, {
          id: `c${Date.now()}`,
          role: 'assistant' as const,
          content: `**Error:** ${message}`,
          timestamp: new Date().toISOString(),
        }]);
        setIsLoading(false);
        setThinkingDraft('');
        setThinkingOpen(false);
      }
    }
  };
  sendPromptRef.current = sendPrompt;

  useEffect(() => {
    recordSearchEpochRef.current += 1;
    setRecordPreview(null);
    setRecordCandidates(null);
    setRecordPreviewQuery('');
    setRecordPreviewHash('');
    setIncludedRecordIds([]);
    setRecordPreviewError('');
  }, [activePdf?.documentId, activeSessionFolder, activeSessionKind, pdfScope, activePdfPage, input, recordLookupScope]);

  useEffect(() => {
    setRecordLookupEnabled(false);
    setRecordLookupScope('document');
  }, [activePdf?.documentId, activeSessionFolder, activeSessionKind]);

  const prepareSelectedRecords = useCallback(async (query: string, ids: string[], epoch: number) => {
    if (!ids.length) { setRecordPreviewHash(''); return; }
    const sessionId = recordLookupScope === 'document' ? await ensureSessionIdRef.current() : undefined;
    if (recordSearchEpochRef.current !== epoch) return;
    const response = await fetch('/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'chat-prepare', scope: recordLookupScope, folderPath: activeSessionFolder,
        sessionId, query, recordIds: ids, page: recordLookupScope === 'document' && pdfScope === 'page' ? activePdfPage : undefined }) });
    const body = await response.json() as ChatRecordContextSnapshot & { error?: string };
    if (!response.ok) throw new Error(body.error || '전송할 기록을 준비하지 못했습니다.');
    if (recordSearchEpochRef.current !== epoch || inputRef.current?.value.trim() !== query) return;
    setRecordPreview(body); setRecordPreviewHash(body.snapshotHash || ''); setRecordPreviewQuery(query);
  }, [activeSessionFolder, activePdfPage, pdfScope, recordLookupScope]);

  const refreshSelectedRecords = async (ids: string[]) => {
    setIncludedRecordIds(ids); setRecordPreviewHash('');
    if (!recordLookupEnabled || !recordPreviewQuery || !ids.length) return;
    const epoch = ++recordSearchEpochRef.current;
    setRecordPreviewLoading(true); setRecordPreviewError('');
    try { await prepareSelectedRecords(recordPreviewQuery, ids, epoch); }
    catch (error) { if (recordSearchEpochRef.current === epoch) setRecordPreviewError(error instanceof Error ? error.message : '기록을 다시 준비하지 못했습니다.'); }
    finally { if (recordSearchEpochRef.current === epoch) setRecordPreviewLoading(false); }
  };

  useEffect(() => {
    const query = input.trim();
    const epoch = ++recordSearchEpochRef.current;
    setRecordPreview(null); setRecordCandidates(null); setRecordPreviewHash(''); setRecordPreviewQuery(''); setIncludedRecordIds([]); setRecordPreviewError('');
    if (!recordLookupEnabled || !query || activeSessionKind !== 'pdf') { setRecordPreviewLoading(false); return; }
    const timer = window.setTimeout(() => {
      void (async () => {
        setRecordPreviewLoading(true);
        try {
          const sessionId = recordLookupScope === 'document' ? await ensureSessionIdRef.current() : undefined;
          if (recordSearchEpochRef.current !== epoch) return;
          const response = await fetch('/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'chat-search', scope: recordLookupScope, folderPath: activeSessionFolder,
              sessionId, query, page: recordLookupScope === 'document' && pdfScope === 'page' ? activePdfPage : undefined }) });
          const found = await response.json() as RecordSearchSnapshot & { error?: string };
          if (!response.ok) throw new Error(found.error || '기록을 검색하지 못했습니다.');
          if (recordSearchEpochRef.current !== epoch || inputRef.current?.value.trim() !== query) return;
          const ids = found.records.slice(0, 8).map((record) => record.id);
          setRecordCandidates(found);
          setIncludedRecordIds(ids);
          if (!ids.length) { setRecordPreview(found); setRecordPreviewQuery(query); return; }
          await prepareSelectedRecords(query, ids, epoch);
        } catch (error) {
          if (recordSearchEpochRef.current === epoch) setRecordPreviewError(error instanceof Error ? error.message : '기록을 검색하지 못했습니다.');
        } finally { if (recordSearchEpochRef.current === epoch) setRecordPreviewLoading(false); }
      })();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [recordLookupEnabled, activeSessionKind, activeSessionFolder, activePdf?.documentId, recordLookupScope, pdfScope, activePdfPage, input, prepareSelectedRecords]);

  const handleSend = () => {
    const prompt = input.trim();
    if (!prompt || isLoading) return;
    if (isMemoSaveCommand(prompt)) {
      const answer = [...messages].reverse().find((message) => message.role === 'assistant');
      if (!answer || !activeSessionId) {
        notify('저장할 답변이 아직 없습니다.', 'error');
        return;
      }
      const parentQuestion = answer.replyToMessageId
        ? messages.find((message) => message.id === answer.replyToMessageId)
        : undefined;
      const title = answer.content.trim().split(/\r?\n/).map((line) => line.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 80) || 'AI 답변 메모';
      setMemoPreviewSeed({
        title,
        body: answer.content,
        sourceContext: answer.sourceContext ?? parentQuestion?.sourceContext,
        sessionId: activeSessionId,
        answerId: answer.id,
        provider: selectedProvider,
        model: answer.model,
      });
      setInput('');
      return;
    }
    if (activeSessionKind === 'pdf' && !composerSelectionSourceContext && pdfScope !== 'general'
      && (!activePdf?.documentId || !(activeSessionPdfPath || activePdf?.path) || (pdfScope === 'page' && !activePdfPage))) {
      notify('PDF 문서와 페이지를 확인하거나 일반 질문을 선택해 주세요.', 'error');
      return;
    }
    if (recordLookupEnabled && (!recordPreview || recordPreviewQuery !== prompt || !recordPreviewHash || recordPreviewLoading)) {
      notify('질문과 포함할 기록을 먼저 확인해 주세요.', 'error');
      return;
    }
    const sourceContext = composerSelectionSourceContext ?? (activeSessionKind === 'pdf' && pdfScope !== 'general'
      ? {
        id: crypto.randomUUID(),
        scope: pdfScope,
        documentId: activePdf?.documentId,
        page: pdfScope === 'page' ? activePdfPage : undefined,
      } satisfies ChatSourceContext
      : undefined);
    if (sourceContext?.scope === 'selection') {
      const currentPdfPath = activeSessionPdfPath || activePdf?.path;
      const sameDocument = sourceContext.documentId
        ? sourceContext.documentId === activePdf?.documentId
        : Boolean(currentPdfPath && currentPdfPath === activePdf?.path);
      if (activeSessionKind !== 'pdf' || !sameDocument) {
        notify('선택한 원문이 현재 PDF와 다릅니다. 현재 문장에서 새 인용을 선택해 주세요.', 'error');
        return;
      }
    }
    setInput('');
    setComposerSelectionSourceContext(undefined);
    setDeepSeekDirectComposer(false);
    const recordLookup = recordLookupEnabled && recordPreviewHash
      ? { enabled: true as const, scope: recordLookupScope, page: recordLookupScope === 'document' && pdfScope === 'page' ? activePdfPage : undefined, includeIds: includedRecordIds, snapshotHash: recordPreviewHash }
      : undefined;
    setRecordPreview(null);
    setIncludedRecordIds([]);
    void sendPrompt({ prompt, sourceContext, recordLookup });
  };

  const openSideChatForPdf = () => {
    const pdfPath = activeSessionPdfPath || activePdf?.path;
    if (activeSessionKind !== 'pdf' || !pdfPath || pdfScope === 'general') {
      notify('현재 PDF 원문을 확인할 수 없습니다.', 'error');
      return;
    }
    const sourceContext: ChatSourceContext = {
      id: crypto.randomUUID(),
      scope: pdfScope,
      documentId: activePdf?.documentId,
      ...(pdfScope === 'page' && activePdfPage ? { page: activePdfPage } : {}),
    };
    const handoff = { sourceContext, pdfPath };
    const desktop = window.pageDockDesktop?.sideChat;
    if (desktop) {
      void desktop.open(handoff).then(() => notify('선택한 PDF 범위를 사이드채팅 초안으로 전달했습니다.', 'success'))
        .catch(() => notify('사이드채팅 창을 열지 못했습니다.', 'error'));
      return;
    }
    const value = new URLSearchParams({ handoff: JSON.stringify(handoff) });
    const popup = window.open(`/side-chat#${value.toString()}`, '_blank', 'popup,width=1260,height=860');
    if (popup) notify('선택한 PDF 범위를 사이드채팅 초안으로 전달했습니다.', 'success');
    else notify('팝업이 차단되었습니다. 이 사이트의 팝업을 허용해 주세요.', 'error');
  };

  const handleDirectDeepSeek = () => {
    const sourceContext = composerSelectionSourceContext;
    const prompt = input.trim();
    if (!sourceContext || sourceContext.scope !== 'selection') {
      notify('먼저 한 페이지의 PDF 선택 원문을 준비해 주세요.', 'error');
      return;
    }
    void deepSeek.saveDirectQuestion(prompt, sourceContext).then((saved) => {
      if (!saved) return;
      setInput('');
      setComposerSelectionSourceContext(undefined);
      setDeepSeekDirectComposer(false);
    });
  };

  useEffect(() => {
    const request = pendingChatRequest;
    if (!request || pendingRequestIdsRef.current.has(request.id)) return;
    pendingRequestIdsRef.current.add(request.id);
    consumeChatRequest(request.id);
    if (request.selectionCandidate && request.sourceContext?.scope === 'selection') {
      const currentSelection = composerSelectionSourceContext;
      const alreadyAttached = currentSelection?.scope === 'selection'
        && currentSelection.documentId === request.sourceContext.documentId
        && currentSelection.page === request.sourceContext.page
        && currentSelection.text === request.sourceContext.text
        && JSON.stringify(currentSelection.rects ?? []) === JSON.stringify(request.sourceContext.rects ?? []);
      if (alreadyAttached) {
        if (request.openPdfChatWindow) void openPdfChatWindow(currentSelection, input);
        inputRef.current?.focus();
        return;
      }
      const popupOwnsComposer = Boolean(pdfChatOwnerState?.sessionId === activeSessionId && pdfChatOwnerState.composerOwner === 'popup');
      const hasExistingDraft = Boolean(input.trim() || composerSelectionSourceContext || popupOwnsComposer);
      if (hasExistingDraft || isLoading) {
        setPendingSelectionCandidate(request.sourceContext);
        setConfirmSelectionReplacement(false);
        setPendingSelectionPopout(Boolean(request.openPdfChatWindow));
      } else {
        setComposerSelectionSourceContext(request.sourceContext);
        setDeepSeekDirectComposer(false);
        setPendingSelectionCandidate(null);
        setPendingSelectionPopout(false);
        if (request.openPdfChatWindow) void openPdfChatWindow(request.sourceContext, input);
      }
      inputRef.current?.focus();
    } else if (request.autoSend) {
      void sendPromptRef.current({
        prompt: request.prompt,
        sourceContext: request.sourceContext,
        displayContent: request.displayContent,
      });
    } else {
      setInput(request.prompt);
      setComposerSelectionSourceContext(request.sourceContext);
      setDeepSeekDirectComposer(Boolean(request.deepSeekDirect));
      inputRef.current?.focus();
    }
  }, [consumeChatRequest, pendingChatRequest, input, composerSelectionSourceContext, isLoading, openPdfChatWindow, pdfChatOwnerState, activeSessionId]);

  const attachSelectionCandidate = (replace: boolean) => {
    if (!pendingSelectionCandidate) return;
    if (isLoading) {
      notify('답변이 끝난 뒤 인용을 바꾸거나 창으로 옮겨 주세요.', 'error');
      return;
    }
    const sameDocument = pendingSelectionCandidate.documentId
      ? pendingSelectionCandidate.documentId === activePdf?.documentId
      : Boolean((activeSessionPdfPath || activePdf?.path) === activePdf?.path);
    if (activeSessionKind !== 'pdf' || !sameDocument) {
      setPendingSelectionCandidate(null);
      setConfirmSelectionReplacement(false);
      notify('문서가 바뀌어 이 인용은 첨부하지 않았습니다. 현재 PDF에서 다시 선택해 주세요.', 'error');
      return;
    }
    if (!replace && (composerSelectionSourceContext || input.trim())) {
      setConfirmSelectionReplacement(true);
      return;
    }
    const shouldPopout = pendingSelectionPopout;
    setComposerSelectionSourceContext(pendingSelectionCandidate);
    setDeepSeekDirectComposer(false);
    setPendingSelectionCandidate(null);
    setPendingSelectionPopout(false);
    setConfirmSelectionReplacement(false);
    if (shouldPopout) void openPdfChatWindow(pendingSelectionCandidate, input);
    inputRef.current?.focus();
  };
  const discardSelectionCandidate = () => {
    setPendingSelectionCandidate(null);
    setPendingSelectionPopout(false);
    setConfirmSelectionReplacement(false);
  };

  useEffect(() => {
    if (!focusChatMessageId) return;
    const target = messageRefs.current[focusChatMessageId];
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    consumeFocusChatMessage(focusChatMessageId);
  }, [consumeFocusChatMessage, focusChatMessageId, messages]);

  const displayName = (modelId: string) => {
    if (modelId === AUTO_MODEL_ID) return getAutoModelLabel(selectedProvider);
    const model = models.find((m) => m.id === modelId);
    if (model?.display_name) return model.display_name;
    return modelId;
  };

  const selectModelPreference = (modelId: string) => {
    const model = modelId === AUTO_MODEL_ID ? models[0] : models.find((item) => item.id === modelId);
    const supportedEfforts = model?.supported_reasoning_levels?.map((level) => level.effort) ?? [];
    if (selectedProvider === 'codex' && selectedReasoningEffort !== AUTO_REASONING_EFFORT && !supportedEfforts.includes(selectedReasoningEffort)) {
      setSelectedReasoningEffort(AUTO_REASONING_EFFORT);
    }
    setSelectedModel(modelId);
  };

  const handleThinkingToggle = () => {
    if (!activeSessionId) {
      setThinkingOpen((current) => !current);
      return;
    }

    commitSessionUiState(activeSessionId, (current) => ({
      ...current,
      thinkingOpen: !current.thinkingOpen,
    }));
  };

  const handleSummaryExport = async () => {
    const blob = new Blob([summaryMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = summaryMarkdownFileName;
    anchor.click();
    URL.revokeObjectURL(url);
    setSummaryExportOpen(false);
  };

  const handleOpenSummaryExport = async () => {
    if (!activeSessionId || !activeSessionFolder || exportableTurnCount === 0) {
      return;
    }

    setSummaryExportOpen(true);
    setSummaryStatus('generating');
    setSummaryStatusMessage('전체 대화에서 요약을 생성하는 중...');

    try {
      const res = await fetch('/api/sessions/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderPath: activeSessionFolder,
          sessionId: activeSessionId,
          model: selectedModel || undefined,
          reasoningEffort: selectedReasoningEffort,
        }),
      });
      const data = await res.json();

      if (!res.ok || data?.error) {
        throw new Error(typeof data?.error === 'string' ? data.error : '대화 요약을 생성하지 못했습니다.');
      }

      const nextSession = data.session as Session | undefined;
      const nextSummaries = Array.isArray(nextSession?.turnSummaries) ? nextSession.turnSummaries : [];

      setTurnSummaries(nextSummaries);
      setSessionTitle(typeof nextSession?.title === 'string' ? nextSession.title : sessionTitle);

      if (activeSessionId) {
        commitSessionUiState(activeSessionId, (current) => ({
          ...current,
          turnSummaries: nextSummaries,
          summaryStatus: 'saved',
          summaryStatusMessage: '요약 내보내기가 준비되었습니다.',
          title: typeof nextSession?.title === 'string' ? nextSession.title : current.title,
        }));
      } else {
        setSummaryStatus('saved');
        setSummaryStatusMessage('요약 내보내기가 준비되었습니다.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '대화 요약을 생성하지 못했습니다.';
      setSummaryStatus('error');
      setSummaryStatusMessage(message);
      setSummaryExportOpen(false);
    }
  };

  const renderSummaryStatus = () => {
    if (summaryStatus === 'generating') {
      return (
        <div className="flex items-center gap-1 rounded-full bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">
          <Loader2 size={10} className="animate-spin" />
          <span>{summaryStatusMessage || '요약 생성 중'}</span>
        </div>
      );
    }

    if (summaryStatus === 'saved') {
      return (
        <div className="flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700">
          <CheckCircle2 size={10} />
          <span>{summaryStatusMessage || '요약 저장됨'}</span>
        </div>
      );
    }

    if (summaryStatus === 'error') {
      return (
        <div className="flex items-center gap-1 rounded-full bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-700">
          <AlertCircle size={10} />
          <span>{summaryStatusMessage || '요약 실패'}</span>
        </div>
      );
    }

    return null;
  };

  const assistantFontStyle = { fontSize: `${chatFontSize}px`, lineHeight: 1.7 };
  const userFontStyle = { fontSize: `${chatFontSize}px`, lineHeight: 1.7 };
  const inputFontStyle = { fontSize: `${chatFontSize}px`, lineHeight: 1.7 };
  const quickPrompts = [
    '이 논문의 핵심 주장을 쉽게 설명해줘.',
    '연구 방법과 결과를 짧게 정리해줘.',
    '이 논문의 한계와 주의할 점을 알려줘.',
  ];
  const activeTurnSourceContext = useMemo(() => {
    if (!isLoading) return undefined;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === 'user' && message.sourceContext) return message.sourceContext;
    }
    return undefined;
  }, [isLoading, messages]);
  const composerSourceContext = activeTurnSourceContext ?? composerSelectionSourceContext ?? (activeSessionKind === 'pdf' && pdfScope !== 'general'
    ? {
      id: 'composer-scope-preview',
      scope: pdfScope,
      documentId: activePdf?.documentId,
      page: pdfScope === 'page' ? activePdfPage : undefined,
    } satisfies ChatSourceContext
    : undefined);
  const ownsActivePdfPopup = Boolean(activeSessionId && pdfChatOwnerState?.sessionId === activeSessionId && pdfChatOwnerState.composerOwner === 'popup');
  const pdfChatComposerReadOnly = activeSessionKind === 'pdf' && (pdfChatPopoutPending || (pdfChatWindowMode ? !ownsActivePdfPopup : ownsActivePdfPopup));
  const composerSourceLabel = composerSourceContext?.scope === 'selection'
    ? `선택문 1${composerSourceContext.page ? ` · p.${composerSourceContext.page}` : ''}`
    : composerSourceContext?.scope === 'page'
      ? `현재 페이지 · p.${composerSourceContext.page}`
      : composerSourceContext?.scope === 'pdf'
        ? '현재 PDF'
        : '';
  const getSourceChipLabel = (sourceContext: ChatSourceContext): string => {
    if (sourceContext.scope === 'selection') return `p.${sourceContext.page} · 선택 영역`;
    if (sourceContext.scope === 'page') return `p.${sourceContext.page} · 현재 페이지`;
    return '현재 PDF';
  };
  const openSourceContext = (sourceContext: ChatSourceContext) => {
    const pdfPath = activeSessionPdfPath || activePdf?.path;
    if (!pdfPath || !sourceContext.page) return;
    navigateToPdfSource({
      id: crypto.randomUUID(),
      pdfPath,
      page: sourceContext.page,
      rects: sourceContext.rects,
    });
  };
  const renderSourceChip = (sourceContext: ChatSourceContext | undefined) => {
    if (!sourceContext) return null;
    const canNavigate = Boolean(
      (activeSessionPdfPath || activePdf?.path)
      && sourceContext.page
      && (typeof window === 'undefined' || window.location.pathname !== '/chat-window'),
    );
    return (
      <button
        type="button"
        onClick={() => openSourceContext(sourceContext)}
        disabled={!canNavigate}
        className="mt-1 inline-flex items-center gap-1 rounded-full border border-outline-variant/25 bg-surface-container-lowest px-2 py-1 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container disabled:cursor-default disabled:hover:bg-surface-container-lowest"
        title={sourceContext.scope === 'selection' ? sourceContext.text?.slice(0, 240) : getSourceChipLabel(sourceContext)}
      >
        <MapPin size={10} aria-hidden="true" />
        {getSourceChipLabel(sourceContext)}
      </button>
    );
  };
  const questionForAnswer = (answer: ChatMessage): ChatMessage | undefined => {
    if (answer.replyToMessageId) return messages.find((message) => message.id === answer.replyToMessageId);
    const answerIndex = messages.findIndex((message) => message.id === answer.id);
    for (let index = answerIndex - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === 'user') return messages[index];
    }
    return undefined;
  };
  const moveFollowUpToPopout = async (handoff: { sessionId: string; threadId: string; parentMessageId: string; parentThreadId?: string }) => {
    const pdfChat = window.pageDockDesktop?.pdfChat;
    if (!pdfChat) {
      notify('이어진 질문 창을 열 수 없습니다.', 'error');
      return;
    }
    try {
      const folderPath = activeSessionFolder;
      if (!folderPath) throw new Error('대화 폴더를 확인할 수 없습니다.');
      const query = new URLSearchParams({ folderPath, sessionId: handoff.sessionId });
      const response = await fetch(`/api/sessions?${query.toString()}`, { cache: 'no-store' });
      const session = await response.json() as Session;
      const thread = session.followUpThreads?.find((item) => item.id === handoff.threadId);
      if (!response.ok || !thread || thread.parentMessageId !== handoff.parentMessageId) {
        throw new Error('이어진 질문 초안을 창으로 옮기지 못했습니다. 다시 시도해 주세요.');
      }
      const result = await pdfChat.open({ ...handoff, documentId: activePdf?.documentId });
      setPdfChatOwnerState(result.state);
    } catch (error) {
      notify(error instanceof Error ? error.message : '이어진 질문 창을 열지 못했습니다.', 'error');
    }
  };
  const renderRecordContext = (snapshot: ChatRecordContextSnapshot | undefined) => {
    if (!snapshot?.records.length) return null;
    return <div className="mt-2 space-y-1 border-t border-current/10 pt-1.5" aria-label="이번 질문에 전송한 내 기록">
      <p className="text-[9px] font-semibold opacity-80">이번 질문에 참고한 기록 · {snapshot.scope === 'document' ? '현재 PDF' : '내 자료'}</p>
      {snapshot.records.map((record) => {
        const draftHref = studioDraftHrefFromRecordId(record.id);
        const href = draftHref ?? buildKnowledgeSourceReaderUrl(treeRoot, record.anchor ? { documentId: record.anchor.documentId, page: record.anchor.page, rects: record.anchor.rects } : null);
        return <div key={record.id} className="rounded-md bg-black/5 px-2 py-1 text-[9px] leading-4">
          <div className="flex items-center justify-between gap-2"><span className="min-w-0"><span className="block truncate font-semibold">{record.title}</span><span className="block truncate opacity-80">{recordOriginForDisplay(record)} · {recordProvenanceForDisplay(record)}</span></span>{href && <button type="button" onClick={() => { window.location.href = href; }} className="shrink-0 underline">{draftHref ? '개인 초안 열기' : '원문'}</button>}</div>
          <p className="line-clamp-2 whitespace-pre-wrap opacity-80">{record.excerpt}</p>
        </div>;
      })}
      {snapshot.omittedCount > 0 && <p className="text-[9px] opacity-70">추가 일치 기록 {snapshot.omittedCount}개는 분량 한도로 제외됨</p>}
    </div>;
  };
  const canCreateStudyCard = (message: ChatMessage): boolean => Boolean(
    message.role === 'assistant'
    && message.replyToMessageId
    && message.sourceContext?.page
    && (message.sourceContext.scope === 'selection' || message.sourceContext.scope === 'page')
    && (activeSessionPdfPath || activePdf?.path)
    && (typeof window === 'undefined' || window.location.pathname !== '/chat-window'),
  );
  const createStudyCardFromAssistant = (message: ChatMessage) => {
    if (!message.replyToMessageId || !message.sourceContext) return;
    const pdfPath = activeSessionPdfPath || activePdf?.path;
    const question = messages.find((candidate) => candidate.id === message.replyToMessageId);
    if (!pdfPath || !question || !message.sourceContext.page) return;
    queueStudyCardRequest({
      id: crypto.randomUUID(),
      pdfPath,
      sourceContext: message.sourceContext,
      front: question.content,
      back: message.content,
      origin: 'chat',
    });
  };
  const canPromoteKnowledge = (message: ChatMessage): boolean => Boolean(
    message.role === 'assistant'
    && message.content.trim()
    && !message.content.trim().startsWith('**오류'),
  );
  const promoteAssistantMessage = (message: ChatMessage) => {
    if (!message.content.trim()) return;
    setKnowledgePromotionCandidate({
      text: message.content,
      sourceName: `${activePdf?.name || sessionTitle || 'AI 대화'} · AI 답변`,
      defaultKind: 'ai_inference',
      sourceAnchors: message.sourceContext ? [message.sourceContext] : undefined,
      provenance: {
        ai: {
          answerId: message.id,
          provider: selectedProvider,
          ...(message.model ? { model: message.model } : {}),
          generatedAt: message.timestamp,
        },
      },
      originDate: message.timestamp.slice(0, 10),
    });
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">{sessionLabel}</h2>
          {renderSummaryStatus()}
        </div>
        <div className="flex w-full min-w-0 items-center gap-1">
          <button
            onClick={() => void handleOpenSummaryExport()}
            disabled={!activeSessionId || exportableTurnCount === 0 || summaryStatus === 'generating'}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-container text-[11px] font-medium text-on-surface-variant transition-colors hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50"
            title="대화 요약 Markdown 미리보기"
          >
            <FileDown size={11} strokeWidth={2} />
            <span className="sr-only">내보내기</span>
          </button>
          {/* Model selector */}
          <div className="relative min-w-0 flex-1" ref={pickerRef}>
            <button
              onClick={() => setShowModelPicker(!showModelPicker)}
              className="flex h-7 w-full min-w-0 items-center justify-between gap-1 rounded-md bg-emerald-100 px-2 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-200"
            >
              {modelsLoading ? (
                <Loader2 size={10} className="animate-spin" />
              ) : (
                <>
                  <span className="truncate">{selectedModelMissing ? `다시 선택: ${selectedModel}` : selectedModel ? displayName(selectedModel) : '모델'}</span>
                  <ChevronDown size={10} strokeWidth={2.5} className="shrink-0" />
                </>
              )}
            </button>
            {showModelPicker && (
              <div className="absolute right-0 top-full mt-1 w-56 bg-surface-container-lowest rounded-lg shadow-ambient z-50 py-1 max-h-60 overflow-y-auto">
                <button
                  onClick={() => { selectModelPreference(AUTO_MODEL_ID); setShowModelPicker(false); }}
                  className={`w-full text-left px-3 py-1.5 text-[11px] transition-colors ${selectedModel === AUTO_MODEL_ID ? 'bg-emerald-50 text-emerald-700 font-semibold' : 'text-on-surface hover:bg-surface-container-low'}`}
                >
                  {getAutoModelLabel(selectedProvider)}
                </button>
                {selectedModelMissing && (
                  <div className="px-3 py-1.5 text-[10px] text-error" role="alert">
                    이전 모델을 계정에서 찾지 못했습니다. 아래 목록에서 다시 선택해 주세요.
                  </div>
                )}
                {models.filter((model) => model.id !== AUTO_MODEL_ID).map((model) => (
                  <button
                    key={model.id}
                    disabled={model.catalog_status === 'unconfirmed'}
                    onClick={() => { selectModelPreference(model.id); setShowModelPicker(false); }}
                    className={`w-full text-left px-3 py-1.5 text-[11px] transition-colors ${
                      model.id === selectedModel
                        ? 'bg-emerald-50 text-emerald-700 font-semibold'
                        : 'text-on-surface hover:bg-surface-container-low'
                    }`}
                  >
                    {model.display_name || model.id}{model.catalog_status === 'unconfirmed' ? ' · 계정 확인 전' : ''}
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedProvider === 'codex' && (
            <select
              data-testid="reasoning-effort-select"
              value={selectedReasoningEffort}
              onChange={(event) => setSelectedReasoningEffort(normalizeReasoningEffort(event.target.value))}
              className="h-7 min-w-0 flex-1 rounded-md border-0 bg-violet-100 px-2 text-[11px] font-semibold text-violet-700 outline-none hover:bg-violet-200 focus:ring-2 focus:ring-violet-300"
              aria-label="추론 수준"
              title="추론 수준이 높을수록 더 오래 생각하며 사용량이 늘어날 수 있습니다."
            >
              <option value={AUTO_REASONING_EFFORT}>
                추론 자동{defaultReasoningLabel ? ` (기본 ${defaultReasoningLabel})` : ''}
              </option>
              {reasoningLevels.map((effort) => (
                <option key={effort} value={effort}>
                  추론 {getReasoningEffortLabel(effort)}
                </option>
              ))}
            </select>
          )}

          <button
            onClick={() => void fetchModels(selectedProvider)}
            disabled={modelsLoading}
            className="w-6 h-6 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high transition-colors disabled:opacity-50"
            title="사용 가능한 모델 새로고침"
            aria-label="사용 가능한 모델 목록 새로고침"
          >
            <RefreshCw size={12} className={modelsLoading ? 'animate-spin' : ''} />
          </button>

          <button
            onClick={toggleChat}
            className="w-6 h-6 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high transition-colors"
          >
            <X size={13} strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 space-y-3">
        {!activeSessionId && !sessionLoading && (
          <div className="rounded-xl bg-surface-container px-3 py-2 text-xs text-on-surface-variant">
            {activeSessionKind === 'pdf'
              ? '첫 메시지를 보내면 이 PDF의 대화를 시작하거나 최근 대화를 다시 엽니다.'
              : '첫 메시지를 보내면 이 폴더의 연구 대화를 시작하거나 최근 대화를 다시 엽니다.'}
          </div>
        )}

        {modelsError && <div role="alert" className="rounded-xl border border-error/25 bg-error-container/40 px-3 py-2 text-[11px] leading-5 text-error">{modelsError}</div>}
        {selectedModelMissing && !modelsError && <div role="alert" className="rounded-xl border border-error/25 bg-error-container/40 px-3 py-2 text-[11px] leading-5 text-error">선택한 모델을 현재 계정에서 찾지 못했습니다. 모델 목록을 새로고침하고 다시 선택해 주세요.</div>}

        {sessionLoading && messages.length === 0 && (
          <div className="flex gap-2.5">
            <div className="w-6 h-6 rounded-full bg-surface-container flex items-center justify-center shrink-0">
              <Loader2 size={11} strokeWidth={2} className="text-on-surface-variant animate-spin" />
            </div>
            <span className="text-xs text-on-surface-variant mt-1">대화를 불러오는 중...</span>
          </div>
        )}

        {(exportableTurnCount > 0 || summaryStatus !== 'idle') && (
          <section className="rounded-2xl border border-outline-variant/15 bg-surface-container-lowest p-3 shadow-ambient">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant">
                  대화별 요약
                </div>
                <p className="mt-1 text-[11px] text-on-surface-variant">
                  내보낼 때 전체 대화 기록을 바탕으로 요약을 생성합니다.
                </p>
              </div>
              <button
                onClick={() => void handleOpenSummaryExport()}
                disabled={!activeSessionId || exportableTurnCount === 0 || summaryStatus === 'generating'}
                className="rounded-md bg-surface-container px-2 py-1 text-[10px] font-medium text-on-surface-variant transition-colors hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50"
              >
                Markdown 미리보기
              </button>
            </div>

            {turnSummaries.length > 0 ? (
              <div className="mt-3 space-y-2">
                {[...turnSummaries].reverse().map((summary, index) => (
                  <div
                    key={summary.id}
                    className="rounded-xl bg-surface-container px-3 py-3"
                  >
                    <div className="mb-2 text-[10px] uppercase tracking-widest text-outline">
                      대화 {turnSummaries.length - index}
                    </div>
                    <div className="space-y-2">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">
                          질문
                        </div>
                        <p className="selectable-text mt-1 text-xs text-on-surface whitespace-pre-wrap break-words">
                          {summary.question}
                        </p>
                      </div>
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant">
                          답변 요약
                        </div>
                        <p className="selectable-text mt-1 text-xs text-on-surface whitespace-pre-wrap break-words">
                          {summary.answerSummary}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-3 rounded-xl bg-surface-container px-3 py-2 text-xs text-on-surface-variant">
                {summaryStatus === 'generating'
                  ? '최근 대화의 요약을 생성하는 중입니다.'
                  : summaryStatus === 'error'
                    ? (summaryStatusMessage || '요약 생성에 실패했습니다.')
                    : '저장된 요약이 없습니다. 내보내기를 누르면 전체 대화에서 요약을 생성합니다.'}
              </div>
            )}
          </section>
        )}

        {messages.map((msg) => (
          <div key={msg.id} ref={(node) => { messageRefs.current[msg.id] = node; }}>
            {msg.role === 'user' ? (
              <div className="flex justify-end">
                <div className="max-w-[90%] bg-primary text-on-primary px-3.5 py-2.5 rounded-2xl rounded-tr-sm">
                  <p className="selectable-text whitespace-pre-wrap break-words" style={userFontStyle}>{msg.content}</p>
                  {renderSourceChip(msg.sourceContext)}
                  {renderRecordContext(msg.recordContext)}
                  {deepSeek.buildTarget(msg) && (
                    <DeepSeekActions
                      message={msg}
                      target={deepSeek.buildTarget(msg)}
                      onRequest={deepSeek.requestPerspective}
                      onImport={deepSeek.openImport}
                      onCompare={deepSeek.compare}
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="flex gap-2.5">
                <div className="w-6 h-6 rounded-full bg-surface-container flex items-center justify-center shrink-0 mt-0.5">
                  <Sparkles size={11} strokeWidth={2} className="text-on-surface-variant" />
                </div>
                <div className="flex-1 min-w-0">
                  <MaybeFollowUpAnswerActions
                    enabled={activeSessionKind === 'pdf' && Boolean(activeSessionId)}
                    folderPath={activeSessionFolder || ''}
                    sessionId={activeSessionId || 'preview-session'}
                    parentMessage={msg}
                    sourceContext={questionForAnswer(msg)?.sourceContext ?? msg.sourceContext}
                    onMoveToPopout={moveFollowUpToPopout}
                    onSaved={() => notifyChatSaved()}
                  >
                    <div className="chat-markdown selectable-text font-editorial text-on-surface" style={assistantFontStyle}>
                      <ChatMarkdown content={msg.content} fontSize={chatFontSize} />
                    </div>
                  </MaybeFollowUpAnswerActions>
                  <p className="mt-1 text-[9px] leading-4 text-outline">
                    {msg.model && msg.model !== AUTO_MODEL_ID
                      ? `${msg.modelSource === 'response' ? '응답 보고 모델' : msg.modelSource === 'resolved_request' ? '요청에서 확인한 모델' : '기록된 모델'}: ${displayName(msg.model)}`
                      : '답변 당시 모델 정보 없음'}
                    {' · '}
                    {msg.reasoningEffort
                      ? `${msg.reasoningEffortSource === 'response' ? '응답 보고 추론' : msg.reasoningEffortSource === 'resolved_request' ? '요청에서 확인한 추론' : '기록 추론'}: ${getReasoningEffortLabel(msg.reasoningEffort)}`
                      : '추론 정보 없음'}
                  </p>
                  {renderSourceChip(msg.sourceContext)}
                  {canRequestDeepSeekWebPerspective(msg) && (
                    <DeepSeekActions
                      message={msg}
                      target={deepSeek.buildTarget(msg)}
                      onRequest={deepSeek.requestPerspective}
                      onImport={deepSeek.openImport}
                      onCompare={deepSeek.compare}
                    />
                  )}
                  {canCreateStudyCard(msg) && (
                    <button
                      type="button"
                      onClick={() => createStudyCardFromAssistant(msg)}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-outline-variant/25 px-2 py-1 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container"
                    >
                      <Layers3 size={11} aria-hidden="true" />
                      복습 카드로 저장
                    </button>
                  )}
                  {canPromoteKnowledge(msg) && (
                    <button
                      type="button"
                      onClick={() => promoteAssistantMessage(msg)}
                      className="mt-2 ml-2 inline-flex items-center gap-1.5 rounded-lg border border-outline-variant/25 px-2 py-1 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container"
                    >
                      <BookOpenText size={11} aria-hidden="true" />
                      지식 후보로 보내기
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}

        {isLoading && (
          <div className="rounded-xl bg-surface-container px-3 py-2.5">
            <button
              onClick={handleThinkingToggle}
              className="w-full flex items-center justify-between gap-3 text-left"
            >
              <div className="flex items-center gap-2">
                <Loader2 size={12} strokeWidth={2} className="text-on-surface-variant animate-spin" />
                <span className="text-xs font-medium text-on-surface-variant">생각하는 중</span>
              </div>
              <div className="flex items-center gap-2 text-[10px] text-outline">
                {thinkingDraft ? '자세히 보기' : '출력 기다리는 중'}
                <ChevronDown
                  size={12}
                  strokeWidth={2.5}
                  className={`transition-transform ${thinkingOpen ? 'rotate-180' : ''}`}
                />
              </div>
            </button>

            {thinkingOpen && (
              <div className="mt-3 border-t border-outline-variant/20 pt-3">
                <div className="rounded-lg bg-surface-container-low px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wider text-outline mb-1">
                    실시간 출력
                  </div>
                  {thinkingDraft ? (
                    <pre className="selectable-text whitespace-pre-wrap break-words text-[11px] text-on-surface-variant font-functional">
                      {thinkingDraft}
                    </pre>
                  ) : (
                    <div className="text-[11px] text-outline">아직 실시간 출력이 없습니다.</div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="px-4 py-3 shrink-0">
        {pendingSelectionCandidate && (
          <section className="mb-2 rounded-xl border border-primary/25 bg-primary-container/25 px-3 py-2" aria-label="선택 원문 후보">
            <p className="text-[10px] font-semibold text-primary">선택 원문 후보 · p.{pendingSelectionCandidate.page}</p>
            <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-[11px] leading-4 text-on-surface">{pendingSelectionCandidate.text}</p>
            {confirmSelectionReplacement ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[10px] text-on-surface-variant">작성 중인 질문은 유지합니다. {pendingSelectionPopout ? '이 인용으로 바꾸고 창을 열까요?' : '이번 인용을 바꿀까요?'}</span>
                <button type="button" onClick={() => { discardSelectionCandidate(); inputRef.current?.focus(); }} className="rounded-md px-2 py-1 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container-lowest">기존 초안 유지</button>
                <button type="button" disabled={isLoading || pdfChatComposerReadOnly} onClick={() => attachSelectionCandidate(true)} className="rounded-md bg-primary px-2 py-1 text-[10px] font-semibold text-on-primary disabled:opacity-50">{pendingSelectionPopout ? '인용 바꾸고 창 열기' : '인용 바꾸기'}</button>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[10px] text-on-surface-variant">초안은 보존됩니다. {pendingSelectionPopout ? '이 선택을 인용으로 사용해 창을 열 수 있습니다.' : '이 선택을 이번 질문에 붙일 수 있습니다.'}</span>
                <button type="button" disabled={isLoading || pdfChatComposerReadOnly} onClick={() => attachSelectionCandidate(false)} className="rounded-md bg-primary px-2 py-1 text-[10px] font-semibold text-on-primary disabled:opacity-50">{pendingSelectionPopout ? '인용 첨부 후 창 열기' : composerSelectionSourceContext ? '인용 바꾸기' : '질문에 첨부'}</button>
                <button type="button" disabled={isLoading} onClick={discardSelectionCandidate} className="rounded-md px-2 py-1 text-[10px] font-semibold text-on-surface-variant hover:bg-surface-container-lowest disabled:opacity-50">후보 닫기</button>
              </div>
            )}
          </section>
        )}
        {activeSessionKind === 'pdf' && composerSourceContext && (
          <div
            className="mb-2 rounded-lg border border-primary/20 bg-primary-container/35 px-2.5 py-2 text-[10px] leading-4 text-on-primary-container"
            aria-label="이번 AI 질문의 전송 범위"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
              <span>전송 범위</span>
              <span className="rounded-full bg-surface-container-lowest px-1.5 py-0.5 text-on-surface">{composerSourceLabel}</span>
              <span className="rounded-full border border-outline-variant/25 bg-surface-container-lowest px-1.5 py-0.5 text-on-surface-variant">제외됨 · 개인·업무·Knowledge 메모</span>
              <span className="text-on-surface-variant">외부 AI</span>
            </div>
            <p className="mt-1 text-on-surface-variant">
              {composerSourceContext.scope === 'selection'
                ? '선택한 원문을 AI에 전송합니다.'
                : '전송하면 Codex가 선택한 PDF 범위의 원문을 직접 읽고 분석합니다.'}
            </p>
            {composerSourceContext.scope === 'selection' && (
              <div className="mt-2 flex items-start justify-between gap-2 rounded-md border border-primary/15 bg-surface-container-lowest px-2 py-1.5">
                <p className="line-clamp-2 min-w-0 whitespace-pre-wrap break-words text-[10px] leading-4 text-on-surface">p.{composerSourceContext.page} · {composerSourceContext.text}</p>
                {composerSelectionSourceContext?.id === composerSourceContext.id && !isLoading && (
                  <button type="button" onClick={() => setComposerSelectionSourceContext(undefined)} className="shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold text-on-surface-variant hover:bg-surface-container" aria-label="질문에서 선택 인용 해제">인용 해제</button>
                )}
              </div>
            )}
          </div>
        )}
        <div className="mb-2 flex gap-1.5 overflow-x-auto">
          {quickPrompts.map((prompt) => (
          <button
            key={prompt}
              onClick={() => {
                setInput(prompt);
                inputRef.current?.focus();
              }}
              disabled={isLoading || pdfChatComposerReadOnly}
              className="h-8 shrink-0 rounded-lg bg-surface-container px-2.5 text-[11px] font-medium text-on-surface-variant transition-colors hover:bg-surface-container-high disabled:opacity-50"
            >
              {prompt.replace('이 논문의 ', '').replace(' 알려줘.', '').replace(' 정리해줘.', '').replace(' 설명해줘.', '')}
            </button>
          ))}
        </div>
        {activeSessionKind === 'pdf' && <section className="mb-2 rounded-xl border border-outline-variant/20 bg-surface-container-lowest px-3 py-2" aria-label="내 기록 참고 설정">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="flex items-center gap-2 text-[10px] font-semibold text-on-surface-variant">
              <input type="checkbox" checked={recordLookupEnabled} disabled={isLoading} onChange={(event) => {
                setRecordLookupEnabled(event.target.checked);
                recordSearchEpochRef.current += 1;
                setRecordPreview(null); setRecordPreviewQuery(''); setIncludedRecordIds([]); setRecordPreviewError('');
              }} />
              내 기록 참고
            </label>
            <InfoHint label="내 기록 참고 안내" text="기본은 꺼져 있습니다. 켜면 질문과 관련된 기록을 이 기기에서 찾습니다. 현재 PDF가 기본 범위이고, 다른 자료까지 찾으려면 범위를 직접 바꾸세요. 선택한 발췌만 AI 요청에 포함되며 원본 PDF와 이미지는 보내지 않습니다. 한 번에 최대 8개 기록, 발췌 전체 8,000자까지입니다." />
            {recordLookupEnabled && <>
              <select aria-label="내 기록 검색 범위" value={recordLookupScope} disabled={isLoading} onChange={(event) => setRecordLookupScope(event.target.value === 'library' ? 'library' : 'document')} className="rounded-md border border-outline-variant/25 bg-white px-2 py-1 text-[10px]">
                <option value="document">현재 PDF 기록</option><option value="library">내 자료 전체에서 찾기</option>
              </select>
              <span className="inline-flex items-center gap-1 text-[11px] text-on-surface-variant">{recordPreviewLoading && <Loader2 size={12} className="animate-spin" />}{recordPreviewLoading ? '관련 기록을 찾는 중…' : recordPreviewHash ? '보낼 발췌를 확인할 수 있습니다' : '질문을 입력하면 관련 기록을 찾습니다'}</span>
            </>}
            {!recordLookupEnabled && <span className="text-[11px] text-on-surface-variant">기본 꺼짐 · 켜면 관련 기록을 찾고, 선택한 부분만 함께 보냅니다.</span>}
          </div>
          {recordLookupEnabled && <p className="mt-1 text-[11px] leading-4 text-on-surface-variant">끄면 다음 질문부터 찾지 않습니다. 이미 보낸 내용은 이전 대화에 남습니다.</p>}
          {recordPreviewError && <p role="alert" className="mt-1 text-[10px] text-error">{recordPreviewError}</p>}
          {recordCandidates && recordPreviewQuery === input.trim() && <div className="mt-2 max-h-32 space-y-1 overflow-y-auto border-t border-outline-variant/15 pt-2">
            {!recordCandidates.records.length && <p className="text-[10px] text-outline">질문과 일치하는 기록이 없습니다.</p>}
            {(recordCandidates.searchStatus?.incomplete || recordCandidates.searchStatus?.candidateLimitReached || recordCandidates.searchStatus?.resultLimitReached) && <p role="status" className="rounded-md bg-amber-50 px-2 py-1 text-[10px] leading-4 text-amber-900">{recordCandidates.searchStatus?.documentListFailed ? '자료 목록 읽기 실패' : ''}{recordCandidates.searchStatus?.unscannedDocumentCount ? `PDF ${recordCandidates.searchStatus.scannedDocumentCount}/${recordCandidates.searchStatus.totalDocumentCount}개 검색 완료·${recordCandidates.searchStatus.unscannedDocumentCount}개 미검색` : ''}{recordCandidates.searchStatus?.failedDocumentCount ? ` · PDF ${recordCandidates.searchStatus.failedDocumentCount}개 읽기 실패` : ''}{recordCandidates.searchStatus?.unavailableDocumentCount ? ` · 원본을 찾을 수 없는 PDF ${recordCandidates.searchStatus.unavailableDocumentCount}개 제외` : ''}{recordCandidates.searchStatus?.recordScanLimitReached ? ` · 기록 ${recordCandidates.searchStatus.scannedRecordCount}개 검색 완료·5,000개 탐색 한도` : ''}{recordCandidates.searchStatus?.candidateLimitReached ? ' · 검색 후보 300개 한도' : ''}{recordCandidates.searchStatus?.resultLimitReached ? ' · 결과 표시 100개 한도' : ''} — 범위를 좁히려면 ‘현재 PDF 기록’을 선택하세요.</p>}
            {recordCandidates.records.map((record) => <label key={record.id} className="flex cursor-pointer gap-2 rounded-md px-1.5 py-1 hover:bg-surface-container-low">
              <input type="checkbox" checked={includedRecordIds.includes(record.id)} disabled={isLoading || recordPreviewLoading} onChange={(event) => void refreshSelectedRecords(event.target.checked ? [...includedRecordIds, record.id].slice(0, 8) : includedRecordIds.filter((id) => id !== record.id))} className="mt-0.5" />
              <span className="min-w-0"><span className="block truncate text-[11px] font-semibold text-on-surface">{record.title}</span>{studioDraftHrefFromRecordId(record.id) ? <span className="my-0.5 inline-flex rounded-full bg-tertiary-container px-2 py-0.5 text-[11px] font-semibold text-on-surface">개인 초안 · 검토 전 · 문헌 근거 아님</span> : <span className="block text-[11px] text-on-surface-variant">{record.provenanceLabel}</span>}<span className="line-clamp-2 block whitespace-pre-wrap text-[11px] leading-5 text-on-surface-variant">{record.excerpt}</span></span>
            </label>)}
            {!!recordCandidates.records.length && <><p className="flex items-center gap-1 px-1.5 text-[11px] text-on-surface-variant">검색 결과 {recordCandidates.records.length}개 · 선택 {includedRecordIds.length}개{recordCandidates.omittedCount ? ` · ${recordCandidates.omittedCount}개 더 있음` : ''} · {recordLookupScope === 'library' ? '내 자료 전체' : '현재 PDF'}<InfoHint label="검색 및 발췌 한도 안내" text="한 질문에 최대 8개 기록과 발췌 8,000자까지 포함됩니다. 표시되는 미리보기에서 실제로 보낼 제목, 출처 성격, 내용을 확인하세요." /></p><details className="mx-1.5 rounded border border-outline-variant/15 px-2 py-1"><summary className="cursor-pointer text-[11px] font-semibold">{recordPreviewHash ? '실제 보낼 발췌 확인' : '발췌 미리보기 준비 중'}</summary>{recordPreview?.records.map((record) => <div key={record.id} className="mt-2 whitespace-pre-wrap text-[11px] leading-5"><b>{record.title}</b><span className="block text-on-surface-variant">{studioDraftHrefFromRecordId(record.id) ? '개인 초안 · 검토 전 · 문헌 근거 아님' : `${recordOriginForDisplay(record)} · ${recordProvenanceForDisplay(record)}`}</span><span className="block">{record.excerpt}</span><details className="mt-1"><summary className="cursor-pointer text-[10px] text-outline">고급 정보 · 자료 식별자</summary><code className="block break-all text-[10px] text-outline">{record.id}</code></details></div>)}</details></>}
          </div>}
        </section>}
        {pdfChatComposerReadOnly && (
          <p role="status" className="mb-2 rounded-lg border border-primary/20 bg-primary-container/35 px-2.5 py-2 text-[10px] leading-4 text-on-primary-container">
            {pdfChatPopoutPending ? 'PDF 질문창으로 초안을 옮기는 중입니다.' : 'PDF 질문창에서 작성 중입니다. 대화를 이어가려면 창을 Reader로 돌려 주세요.'}
          </p>
        )}
        <div className="flex items-end gap-2 bg-surface-container-low rounded-xl px-3 py-2.5">
          {activeSessionKind === 'pdf' && (
            <>
            <select
              value={pdfScope}
              onChange={(event) => setPdfScope(event.target.value === 'page' ? 'page' : event.target.value === 'general' ? 'general' : 'pdf')}
              disabled={isLoading || pdfChatComposerReadOnly}
              className="h-7 max-w-24 shrink-0 rounded-md bg-surface-container-high px-1.5 text-[10px] font-semibold text-on-surface-variant outline-none disabled:opacity-50"
              aria-label="PDF 질문 출처 범위"
              title={pdfScope === 'page' ? `현재 페이지 ${activePdfPage}` : '현재 PDF'}
            >
              <option value="pdf">현재 PDF 읽기</option>
              <option value="page">현재 페이지 읽기</option>
              <option value="general">일반 질문</option>
            </select>
            <button type="button" onClick={openSideChatForPdf} disabled={isLoading || pdfScope === 'general' || (pdfScope === 'page' && !activePdfPage)} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-primary-container px-2 text-[10px] font-semibold text-primary disabled:opacity-50" title={pdfScope === 'page' ? '현재 페이지 범위를 사이드채팅에 전달' : 'PDF 범위를 사이드채팅에 전달'}>
              <ExternalLink size={11} /> 사이드채팅
            </button>
            </>
          )}
          <textarea
            ref={inputRef}
            value={input}
            disabled={pdfChatComposerReadOnly}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (shouldSubmitChatOnEnter(e)) { e.preventDefault(); handleSend(); }
            }}
            placeholder="논문에 관해 질문하세요..."
            rows={1}
            className="flex-1 bg-transparent text-on-surface outline-none resize-none placeholder:text-outline font-editorial"
            style={inputFontStyle}
          />
          <button
            onClick={handleSend}
            disabled={isLoading || pdfChatComposerReadOnly || !selectedModel || selectedModelMissing || !activeSessionFolder || !activeSessionKind || (recordLookupEnabled && (!recordPreview || recordPreviewQuery !== input.trim() || !recordPreviewHash || recordPreviewLoading))}
            className="w-7 h-7 rounded-lg bg-primary text-on-primary flex items-center justify-center hover:opacity-90 transition-opacity disabled:opacity-50 shrink-0"
          >
            <Send size={13} strokeWidth={2} />
          </button>
          {deepSeekDirectComposer && composerSourceContext?.scope === 'selection' && (
            <button
              type="button"
              onClick={handleDirectDeepSeek}
              disabled={isLoading || !input.trim() || !activeSessionFolder || !activeSessionKind}
              className="shrink-0 rounded-lg border border-primary/25 px-2 py-1.5 text-[10px] font-semibold text-primary hover:bg-primary-container/50 disabled:opacity-50"
              title="질문을 먼저 로컬 세션에 저장한 뒤 DeepSeek 웹에서 직접 묻습니다."
            >
              DeepSeek 웹에 물어보기
            </button>
          )}
        </div>
      </div>

      <MarkdownPreviewDialog
        open={summaryExportOpen}
        title="대화 요약 Markdown 미리보기"
        description="다운로드 전에 전체 대화에서 만든 Markdown을 확인하세요."
        fileName={summaryMarkdownFileName}
        markdown={summaryMarkdown}
        loading={summaryStatus === 'generating'}
        confirmLabel="Markdown 내려받기"
        onCancel={() => setSummaryExportOpen(false)}
        onConfirm={handleSummaryExport}
      />
      {deepSeek.promptTarget && (
        <DeepSeekPromptDialog
          prompt={deepSeek.promptTarget.prompt}
          question={deepSeek.promptTarget.question}
          sourceText={deepSeek.promptTarget.sourceText}
          page={deepSeek.promptTarget.page}
          rects={deepSeek.promptTarget.sourceContext.rects}
          opening={deepSeek.opening}
          onClose={deepSeek.closePrompt}
          onCopy={deepSeek.copyPrompt}
          onOpen={deepSeek.openWeb}
          onImport={() => deepSeek.openImportTarget(deepSeek.promptTarget!)}
        />
      )}
      {deepSeek.importTarget && (
        <DeepSeekImportDialog
          saving={deepSeek.importing}
          responseText={deepSeek.importDrafts[`${deepSeek.importTarget.sessionId}:${deepSeek.importTarget.assistantMessageId ?? deepSeek.importTarget.questionMessageId}`] ?? ''}
          question={deepSeek.importTarget.question}
          sourceText={deepSeek.importTarget.sourceText}
          page={deepSeek.importTarget.page}
          rects={deepSeek.importTarget.sourceContext.rects}
          onChange={deepSeek.setImportDraft}
          onClose={deepSeek.closeImport}
          onSave={deepSeek.saveImport}
          onReadClipboard={deepSeek.readClipboard}
        />
      )}
      <DeepSeekComparisonDialog
        open={Boolean(deepSeek.comparison)}
        primaryAnswer={deepSeek.comparison?.primaryAnswer ?? ''}
        perspective={deepSeek.comparison?.perspective ?? null}
        question={deepSeek.comparison?.question ?? ''}
        sourceContext={deepSeek.comparison?.sourceContext ?? { id: 'empty', scope: 'selection' }}
        onClose={deepSeek.closeComparison}
        onReturnToSource={() => {
          if (deepSeek.comparison?.sourceContext) {
            openSourceContext(deepSeek.comparison.sourceContext);
            deepSeek.closeComparison();
          }
        }}
      />
      <KnowledgePromotionDialog
        candidate={knowledgePromotionCandidate}
        onClose={() => setKnowledgePromotionCandidate(null)}
      />
      {memoPreviewSeed && <AnswerMemoPreview seed={memoPreviewSeed} onCancel={() => setMemoPreviewSeed(null)} onSaved={() => setMemoPreviewSeed(null)} />}
    </div>
  );
}
