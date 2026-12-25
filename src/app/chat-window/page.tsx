'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from '@/navigation';
import { useSearchParams } from '@/navigation';

import { ChatPanel } from '@/components/workspace/ChatPanel';
import { FollowUpThreadPanel } from '@/components/chat/FollowUpThreadPanel';
import { WorkspaceContext, WorkspaceState } from '@/lib/workspace-store';
import { ChatMessage, FollowUpThread, Session, SessionKind, TreeNode } from '@/types';

export default function ChatWindowPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center text-sm text-on-surface-variant">대화창을 준비하는 중...</div>}>
      <ChatWindowContent />
    </Suspense>
  );
}

function ChatWindowContent() {
  const params = useSearchParams();
  const initialFolder = params.get('folderPath') || '';
  const initialKind: SessionKind = params.get('sessionKind') === 'folder' ? 'folder' : 'pdf';
  const initialPdfPath = params.get('pdfPath');
  const initialSessionId = params.get('sessionId');
  const [nativePopupReady, setNativePopupReady] = useState(false);
  const [nativePopupStatus, setNativePopupStatus] = useState('');
  const [pdfChatState, setPdfChatState] = useState<DesktopPdfChatState | null>(null);
  const [popupBranch, setPopupBranch] = useState<{ thread: FollowUpThread; parentMessage: ChatMessage } | null>(null);
  const [state, setState] = useState<WorkspaceState>({
    treeRoot: null,
    treeLoading: false,
    selectedNode: null,
    activePdf: initialPdfPath ? pdfNode(initialPdfPath) : null,
    activeSessionFolder: initialFolder,
    activeSessionKind: initialKind,
    activeSessionPdfPath: initialPdfPath,
    activeSessionId: initialSessionId,
    explorerOpen: false,
    chatOpen: true,
    activePdfPage: 1,
    pendingChatRequest: null,
    pendingPdfSourceNavigation: null,
    focusChatMessageId: null,
    chatRevision: 0,
    pendingStudyCardRequest: null,
    pendingReaderReviewRequest: null,
    studyReviewOpen: false,
    studyCardsRevision: 0,
  });
  useEffect(() => {
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge) {
      setNativePopupReady(true);
      return;
    }
    let cancelled = false;
    const loadBootstrap = async () => {
      try {
        const bootstrap = await bridge.getBootstrap();
        if (cancelled || !bootstrap) return;
        setPdfChatState(bootstrap.state);
        if (bootstrap.threadId && bootstrap.parentMessageId) {
          const query = new URLSearchParams({ folderPath: bootstrap.folderPath, sessionId: bootstrap.sessionId });
          const response = await fetch(`/api/sessions?${query.toString()}`, { cache: 'no-store' });
          const session = await response.json() as Session;
          if (!response.ok || !session?.id) throw new Error('이어진 질문을 불러오지 못했습니다.');
          const thread = session.followUpThreads?.find((item) => item.id === bootstrap.threadId);
          if (!thread || thread.parentMessageId !== bootstrap.parentMessageId) throw new Error('이어진 질문의 원본 답변을 확인하지 못했습니다.');
          const parentMessages = thread.parentThreadId
            ? session.followUpThreads?.find((item) => item.id === thread.parentThreadId)?.messages
            : session.messages;
          const parentMessage = parentMessages?.find((message) => message.id === bootstrap.parentMessageId && message.role === 'assistant');
          if (!parentMessage) throw new Error('이어진 질문의 원본 답변을 확인하지 못했습니다.');
          setPopupBranch({ thread, parentMessage });
        } else {
          setPopupBranch(null);
        }
        setState((current) => ({
          ...current,
          activeSessionFolder: bootstrap.folderPath,
          activeSessionKind: 'pdf',
          activeSessionPdfPath: bootstrap.pdfPath,
          activeSessionId: bootstrap.sessionId,
          activePdf: pdfNode(bootstrap.pdfPath, bootstrap.documentId),
          chatOpen: true,
        }));
        setNativePopupStatus('');
      } catch (error) {
        if (!cancelled) {
          setPopupBranch(null);
          setNativePopupStatus(error instanceof Error ? error.message : 'PDF 대화 정보를 확인하지 못했습니다. Reader에서 다시 열어 주세요.');
        }
      } finally {
        if (!cancelled) setNativePopupReady(true);
      }
    };
    const offHandoff = bridge.onHandoff(() => { void loadBootstrap(); });
    const offState = bridge.onStateChanged((next) => setPdfChatState(next));
    const offReturn = bridge.onReturn((next) => setPdfChatState(next));
    void loadBootstrap();
    return () => {
      cancelled = true;
      offHandoff();
      offState();
      offReturn();
    };
  }, []);

  useEffect(() => {
    const onClose = (event: Event) => {
      if (!pdfChatState || pdfChatState.composerOwner !== 'popup') return;
      event.preventDefault();
      window.dispatchEvent(new Event('pagedock-pdf-chat-return-request'));
    };
    window.addEventListener('pagedock-close', onClose);
    return () => window.removeEventListener('pagedock-close', onClose);
  }, [pdfChatState]);
  const openSession = useCallback((session: Pick<Session, 'id' | 'folderPath' | 'sessionKind' | 'pdfPath'>) => {
    setState((current) => ({
      ...current,
      activeSessionFolder: session.folderPath,
      activeSessionKind: session.sessionKind,
      activeSessionPdfPath: session.pdfPath || null,
      activeSessionId: session.id,
    }));
  }, []);
  const returnToReader = useCallback(async () => {
    const bridge = window.pageDockDesktop?.pdfChat;
    const current = pdfChatState;
    if (!bridge || !current || current.composerOwner !== 'popup') return;
    try {
      await bridge.returnToReader(current);
    } catch {
      setNativePopupStatus('Reader로 돌아가지 못했습니다. 초안은 이 창에 유지됩니다. 다시 시도해 주세요.');
    }
  }, [pdfChatState]);

  const value = useMemo(() => ({
    ...state,
    selectNode: () => undefined,
    clearSelection: () => undefined,
    openPdf: () => undefined,
    openSession,
    closePdf: () => undefined,
    toggleExplorer: () => undefined,
    toggleChat: () => window.close(),
    openChat: () => undefined,
    setActivePdfPage: () => undefined,
    queueChatRequest: () => undefined,
    consumeChatRequest: () => undefined,
    navigateToPdfSource: () => undefined,
    consumePdfSourceNavigation: () => undefined,
    focusChatMessage: () => undefined,
    consumeFocusChatMessage: () => undefined,
    notifyChatSaved: () => undefined,
    queueStudyCardRequest: () => undefined,
    consumeStudyCardRequest: () => undefined,
    openPdfReview: () => undefined,
    consumeReaderReviewRequest: () => undefined,
    openStudyReview: () => undefined,
    closeStudyReview: () => undefined,
    notifyStudyCardsChanged: () => undefined,
    refreshTree: async () => null,
  }), [openSession, state]);

  return (
    <WorkspaceContext value={value}>
      <main className="h-screen bg-surface-container-lowest">
        {!nativePopupReady ? (
          <div className="flex h-full items-center justify-center text-sm text-on-surface-variant">PDF 대화를 여는 중...</div>
        ) : state.activeSessionFolder ? (
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-outline-variant/15 bg-surface px-4 py-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-widest text-on-surface-variant">분리된 AI 대화창</div>
                <div className="mt-0.5 truncate text-xs font-medium text-on-surface">
                  {popupBranch ? '이어진 질문 · ' : ''}{state.activePdf?.name || state.activeSessionFolder}
                </div>
              </div>
              {pdfChatState?.composerOwner === 'popup' && (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new Event('pagedock-pdf-chat-return-request'))}
                  className="shrink-0 rounded-lg border border-outline-variant/25 px-3 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container"
                >Reader로 돌아가기
                </button>
              )}
            </div>
            {nativePopupStatus && <p role="alert" className="border-b border-error/20 bg-error-container/30 px-4 py-2 text-xs text-error">{nativePopupStatus}</p>}
            <div className="min-h-0 flex-1">
              {popupBranch ? (
                <div className="h-full overflow-y-auto p-3">
                  <FollowUpThreadPanel
                    folderPath={state.activeSessionFolder || '.'}
                    sessionId={state.activeSessionId || ''}
                    thread={popupBranch.thread}
                    parentMessage={popupBranch.parentMessage}
                    sourceContext={popupBranch.thread.sourceContext ?? popupBranch.parentMessage.sourceContext}
                    placement="popout"
                    onClose={() => void returnToReader()}
                    onReturnToInline={() => void returnToReader()}
                  />
                </div>
              ) : !pdfChatState ? (
                <ChatPanel />
              ) : pdfChatState.composerOwner === 'popup' ? (
                <ChatPanel pdfChatWindowMode />
              ) : (
                <div className="p-4 text-sm text-on-surface-variant">PDF 대화를 불러오는 중...</div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <div className="max-w-sm space-y-3">
              <p className="text-sm font-semibold text-on-surface">이전 대화의 문맥을 불러오지 못했습니다.</p>
              <p className="text-sm leading-6 text-on-surface-variant">기존 대화는 PageDock에 보존됩니다. 이 창에서는 새 대화를 시작하지 않습니다.</p>
              <Link href="/" className="inline-flex rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-on-primary">
                PageDock 열기
              </Link>
            </div>
          </div>
        )}
      </main>
    </WorkspaceContext>
  );
}

function pdfNode(pdfPath: string, documentId?: string): TreeNode {
  const name = pdfPath.split('/').at(-1) || 'PDF';
  return { id: documentId || `pdf:${pdfPath}`, documentId, name, type: 'pdf', path: pdfPath };
}
