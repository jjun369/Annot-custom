'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage, ChatSourceContext, FollowUpThread, Session } from '@/types';
import { FolderDestination } from '@/components/notes/FolderDestination';

export interface FollowUpWindowHandoff {
  sessionId: string;
  threadId: string;
  parentMessageId: string;
  parentThreadId?: string;
}

export interface FollowUpAnswerActionsProps {
  folderPath: string;
  sessionId: string;
  parentMessage: ChatMessage;
  sourceContext?: ChatSourceContext;
  parentThreadId?: string;
  threadId?: string;
  placement?: 'inline' | 'popout';
  children: ReactNode;
  onMoveToPopout?: (handoff: FollowUpWindowHandoff) => void;
  onReturnToInline?: (handoff: { sessionId: string; threadId: string }) => void;
  onSaved?: (session: Session) => void;
}

export interface FollowUpThreadPanelProps {
  folderPath: string;
  sessionId: string;
  thread: FollowUpThread;
  parentMessage?: ChatMessage;
  sourceContext?: ChatSourceContext;
  placement?: 'inline' | 'popout';
  onClose: () => void;
  onMoveToPopout?: (handoff: FollowUpWindowHandoff) => void;
  onReturnToInline?: (handoff: { sessionId: string; threadId: string }) => void;
  onSaved?: (session: Session) => void;
}

export type AnswerMemoSeed = {
  title: string;
  body: string;
  sourceContext?: ChatSourceContext;
  sessionId: string;
  answerId: string;
  provider?: string;
  model?: string;
  generatedAt?: string;
};

const cleanCommand = (text: string) => text.trim().replace(/[.!。！\s]+$/g, '').replace(/\s+/g, ' ');
export function isMemoSaveCommand(text: string): boolean {
  return ['메모로 저장', '이 답변 메모로 저장', '메모로 저장해 줘', '이 답변을 메모로 저장해 줘']
    .includes(cleanCommand(text));
}

function titleFromAnswer(text: string): string {
  return text.trim().split(/\r?\n/).map((line) => line.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 80) || 'AI 답변 메모';
}

async function readError(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: string } | null;
  return data?.error || `요청에 실패했습니다 (${response.status}).`;
}

const sessionCache = new Map<string, Session>();
const sessionFlights = new Map<string, Promise<Session>>();
function sessionKey(folderPath: string, sessionId: string) { return `${folderPath}\0${sessionId}`; }
function cacheSession(session: Session) { sessionCache.set(sessionKey(session.folderPath, session.id), session); }
async function loadSession(folderPath: string, sessionId: string): Promise<Session> {
  const key = sessionKey(folderPath, sessionId);
  const cached = sessionCache.get(key);
  if (cached) return cached;
  const existing = sessionFlights.get(key);
  if (existing) return existing;
  const request = fetch(`/api/sessions?folderPath=${encodeURIComponent(folderPath)}&sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) throw new Error(await readError(response));
      const session = await response.json() as Session;
      cacheSession(session);
      return session;
    }).finally(() => sessionFlights.delete(key));
  sessionFlights.set(key, request);
  return request;
}

export function FollowUpAnswerActions(props: FollowUpAnswerActionsProps) {
  const { folderPath, sessionId, parentMessage, sourceContext, parentThreadId, children,
    threadId: requestedThreadId, placement = 'inline', onMoveToPopout, onReturnToInline, onSaved } = props;
  const answerRef = useRef<HTMLDivElement>(null);
  const [selectedText, setSelectedText] = useState('');
  const [thread, setThread] = useState<FollowUpThread | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [memoOpen, setMemoOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedThreads, setSavedThreads] = useState<FollowUpThread[]>([]);

  useEffect(() => {
    if (!requestedThreadId) return;
    let cancelled = false;
    void loadSession(folderPath, sessionId)
      .then((session) => {
        const found = session.followUpThreads?.find((item) => item.id === requestedThreadId);
        if (!found) throw new Error('이어진 질문을 찾을 수 없습니다.');
        if (!cancelled) { setThread(found); setPanelOpen(true); }
      })
      .catch((error: unknown) => { if (!cancelled) setNotice(error instanceof Error ? error.message : '대화를 열지 못했습니다.'); });
    return () => { cancelled = true; };
  }, [folderPath, requestedThreadId, sessionId]);

  const pickSelection = useCallback(() => {
    const selection = window.getSelection();
    const text = selection?.toString().trim() ?? '';
    const root = answerRef.current;
    if (text && root && selection?.anchorNode && root.contains(selection.anchorNode)) {
      if (Array.from(text).length > 12_000) {
        setSelectedText('');
        setNotice('인용은 12,000자까지 선택할 수 있습니다. 더 작은 구간을 선택해 주세요.');
      } else {
        setSelectedText(text);
        setNotice('');
      }
    }
  }, []);

  const createThread = useCallback(async (quote: string) => {
    if (busy) return;
    if (Array.from(quote).length > 12_000) {
      setNotice('인용은 12,000자까지 선택할 수 있습니다. 더 작은 구간을 선택해 주세요.');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/sessions/follow-ups', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath, sessionId, parentMessageId: parentMessage.id, parentThreadId, quote }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const data = await response.json() as { thread: FollowUpThread; session?: Session };
      if (data.session) cacheSession(data.session);
      setThread(data.thread);
      setSavedThreads((current) => current.some((item) => item.id === data.thread.id) ? current : [...current, data.thread]);
      setPanelOpen(true);
      setSelectedText('');
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '이어진 질문을 열지 못했습니다.');
    } finally { setBusy(false); }
  }, [busy, folderPath, parentMessage.id, parentThreadId, sessionId]);

  const showSavedThreads = useCallback(async () => {
    try {
      const session = await loadSession(folderPath, sessionId);
      setSavedThreads((session.followUpThreads ?? []).filter((item) => item.parentMessageId === parentMessage.id
        && (item.parentThreadId ?? '') === (parentThreadId ?? '')));
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : '이어진 질문을 불러오지 못했습니다.'); }
  }, [folderPath, parentMessage.id, parentThreadId, sessionId]);

  const saveSeed = useMemo<AnswerMemoSeed>(() => ({
    title: titleFromAnswer(parentMessage.content), body: parentMessage.content,
    sourceContext, sessionId, answerId: parentMessage.id, provider: 'codex', model: parentMessage.model, generatedAt: parentMessage.timestamp,
  }), [parentMessage.content, parentMessage.id, parentMessage.model, parentMessage.timestamp, sessionId, sourceContext]);

  return <section className="space-y-2" data-answer-message-id={parentMessage.id}>
    <div ref={answerRef} onMouseUp={pickSelection} onKeyUp={pickSelection}>{children}</div>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {selectedText && <>
        <span className="max-w-[28rem] truncate text-muted-foreground" title={selectedText}>선택: {selectedText}</span>
        <button type="button" className="rounded border px-2 py-1" disabled={busy} onClick={() => void createThread(selectedText)}>이 부분 질문</button>
      </>}
      <button type="button" className="rounded border px-2 py-1" disabled={busy} onClick={() => void createThread(parentMessage.content)}>답변 질문</button>
      <button type="button" className="rounded border px-2 py-1" onClick={() => void showSavedThreads()}>이어진 질문</button>
      <button type="button" className="rounded border px-2 py-1" onClick={() => setMemoOpen(true)}>메모로 저장</button>
      {notice && <span role="status" className="text-destructive">{notice}</span>}
    </div>
    {savedThreads.length > 0 && <div className="flex flex-wrap gap-2 text-xs" aria-label="저장된 이어진 질문">
      {savedThreads.map((item, index) => <button type="button" key={item.id} className="rounded border px-2 py-1" onClick={() => { setThread(item); setPanelOpen(true); }}>
        이어진 질문 {index + 1}{item.messages.length ? ` · ${item.messages.filter((message) => message.role === 'user').length}개` : ''}
      </button>)}
    </div>}
    {panelOpen && thread && <FollowUpThreadPanel folderPath={folderPath} sessionId={sessionId} thread={thread} parentMessage={parentMessage}
      sourceContext={thread.sourceContext ?? sourceContext} placement={placement} onClose={() => setPanelOpen(false)}
      onMoveToPopout={onMoveToPopout} onReturnToInline={onReturnToInline} onSaved={onSaved} />}
    {memoOpen && <AnswerMemoPreview seed={saveSeed} onCancel={() => setMemoOpen(false)} onSaved={() => setMemoOpen(false)} />}
  </section>;
}

export function FollowUpThreadPanel({ folderPath, sessionId, thread, parentMessage, sourceContext, placement = 'inline', onClose, onMoveToPopout, onReturnToInline, onSaved }: FollowUpThreadPanelProps) {
  const [input, setInput] = useState(thread.draft ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [draftSaved, setDraftSaved] = useState(true);
  const [ownerId] = useState(() => crypto.randomUUID());
  const [ownerReady, setOwnerReady] = useState(false);
  const [visibleThread, setVisibleThread] = useState(thread);
  const [memoSeed, setMemoSeed] = useState<AnswerMemoSeed | null>(null);
  const composing = useRef(false);
  const lastAnswer = [...thread.messages].reverse().find((message) => message.role === 'assistant');
  const memoTarget = lastAnswer ?? parentMessage;
  const commandSeed = memoTarget ? {
    title: titleFromAnswer(memoTarget.content), body: memoTarget.content, sourceContext: memoTarget.sourceContext ?? sourceContext,
    sessionId, answerId: memoTarget.id, provider: memoTarget.model ? 'codex' : undefined, model: memoTarget.model, generatedAt: memoTarget.timestamp,
  } satisfies AnswerMemoSeed : null;

  useEffect(() => {
    let cancelled = false;
    setOwnerReady(false);
    void fetch('/api/sessions/follow-ups/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'claim', folderPath, sessionId, threadId: thread.id, ownerId }) })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readError(response));
        const data = await response.json() as { session: Session };
        cacheSession(data.session);
        const current = data.session.followUpThreads?.find((item) => item.id === thread.id);
        if (!current) throw new Error('이어진 질문을 찾을 수 없습니다.');
        if (!cancelled) { setInput(current.draft ?? ''); setVisibleThread(current); setOwnerReady(true); setError(''); }
      })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : '초안 입력 권한을 열지 못했습니다.'); });
    return () => { cancelled = true; };
  }, [folderPath, ownerId, sessionId, thread.id]);

  const persistDraft = useCallback(async (draft: string) => {
    const response = await fetch('/api/sessions/follow-ups/draft', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', folderPath, sessionId, threadId: thread.id, ownerId, draft }),
    });
    if (!response.ok) {
      if (response.status === 409) setOwnerReady(false);
      throw new Error(await readError(response));
    }
    const data = await response.json() as { session: Session };
    cacheSession(data.session);
    setDraftSaved(true);
  }, [folderPath, ownerId, sessionId, thread.id]);

  const releaseOwner = useCallback(async () => {
    await fetch('/api/sessions/follow-ups/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'release', folderPath, sessionId, threadId: thread.id, ownerId }) }).catch(() => undefined);
  }, [folderPath, ownerId, sessionId, thread.id]);

  useEffect(() => {
    if (input === (thread.draft ?? '')) return;
    setDraftSaved(false);
    const timer = window.setTimeout(() => {
      void persistDraft(input).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '초안을 저장하지 못했습니다.'));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [input, persistDraft, thread.draft]);

  const closePanel = useCallback(() => {
    void persistDraft(input).then(() => releaseOwner()).then(onClose).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '초안을 저장하지 못해 패널을 닫지 않았습니다.');
    });
  }, [input, onClose, persistDraft, releaseOwner]);
  const moveToPopout = useCallback(() => {
    void persistDraft(input).then(() => releaseOwner()).then(() => {
      setOwnerReady(false);
      onMoveToPopout?.({ sessionId, threadId: thread.id, parentMessageId: thread.parentMessageId, parentThreadId: thread.parentThreadId });
    }).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '초안을 저장하지 못해 창을 옮기지 않았습니다.');
    });
  }, [input, onMoveToPopout, persistDraft, releaseOwner, sessionId, thread.id, thread.parentMessageId, thread.parentThreadId]);
  const returnToInline = useCallback(() => {
    void persistDraft(input).then(() => releaseOwner()).then(() => onReturnToInline?.({ sessionId, threadId: thread.id })).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '초안을 저장하지 못해 Reader로 돌아가지 않았습니다.');
    });
  }, [input, onReturnToInline, persistDraft, releaseOwner, sessionId, thread.id]);
  useEffect(() => {
    if (placement !== 'popout' || !onReturnToInline) return;
    const onReturnRequest = () => returnToInline();
    window.addEventListener('pagedock-pdf-chat-return-request', onReturnRequest);
    return () => window.removeEventListener('pagedock-pdf-chat-return-request', onReturnRequest);
  }, [onReturnToInline, placement, returnToInline]);
  useEffect(() => {
    if (placement !== 'inline') return;
    const bridge = window.pageDockDesktop?.pdfChat;
    if (!bridge) return;
    return bridge.onReturn((state) => {
      if (state.sessionId !== sessionId || state.threadId !== thread.id || state.composerOwner !== 'main') return;
      setOwnerReady(false);
      void fetch('/api/sessions/follow-ups/draft', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'claim', folderPath, sessionId, threadId: thread.id, ownerId }),
      }).then(async (response) => {
        if (!response.ok) throw new Error(await readError(response));
        const data = await response.json() as { session: Session };
        cacheSession(data.session);
        const current = data.session.followUpThreads?.find((item) => item.id === thread.id);
        if (!current) throw new Error('이어진 질문을 찾을 수 없습니다.');
        setInput(current.draft ?? '');
        setVisibleThread(current);
        setOwnerReady(true);
        setError('');
      }).catch((cause: unknown) => {
        setOwnerReady(false);
        setError(cause instanceof Error ? cause.message : '이어진 질문을 다시 열지 못했습니다.');
      });
    });
  }, [folderPath, ownerId, placement, sessionId, thread.id]);

  const send = useCallback(async () => {
    const prompt = input.trim();
    if (!prompt || sending || !ownerReady) return;
    if (isMemoSaveCommand(prompt)) {
      if (!commandSeed) { setError('저장할 답변이 아직 없습니다.'); return; }
      setMemoSeed(commandSeed); setInput(''); setError(''); return;
    }
    setSending(true); setError('');
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath, sessionId, prompt, followUpThreadId: thread.id,
          followUpOwnerId: ownerId, sourceContext: thread.sourceContext ?? sourceContext, userMessageId: `u-${crypto.randomUUID()}` }),
      });
      if (!response.ok) {
        if (response.status === 409) setOwnerReady(false);
        throw new Error(await readError(response));
      }
      const raw = await response.text();
      const events = raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as { type?: string; error?: string; session?: Session });
      const final = [...events].reverse().find((event) => event.type === 'final');
      if (!final?.session) throw new Error(events.find((event) => event.type === 'error')?.error || '답변 저장을 확인하지 못했습니다.');
      cacheSession(final.session);
      onSaved?.(final.session);
      setInput('');
      // Refresh this component from the canonical session branch after persistence.
      window.dispatchEvent(new CustomEvent('pagedock-follow-up-updated', { detail: { sessionId, threadId: thread.id } }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : '질문 전송에 실패했습니다.'); }
    finally { setSending(false); }
  }, [commandSeed, folderPath, input, onSaved, ownerId, ownerReady, sending, sessionId, sourceContext, thread.id, thread.sourceContext]);

  const refresh = useCallback(async () => {
    const session = await loadSession(folderPath, sessionId);
    const latest = session.followUpThreads?.find((item) => item.id === thread.id);
    if (latest) { onSaved?.(session); setVisibleThread(latest); }
  }, [folderPath, onSaved, sessionId, thread.id]);
  useEffect(() => { setVisibleThread(thread); }, [thread]);
  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent<{sessionId?: string; threadId?: string}>).detail?.threadId === thread.id) void refresh();
    };
    window.addEventListener('pagedock-follow-up-updated', listener);
    return () => window.removeEventListener('pagedock-follow-up-updated', listener);
  }, [refresh, thread.id]);

  return <div className="rounded-lg border bg-background p-3" aria-label="이어진 질문">
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">이 부분 이어서 질문</h3>
      <div className="flex gap-2">
        {placement === 'inline' && onMoveToPopout && <button type="button" className="text-xs underline" onClick={moveToPopout}>별도 창으로</button>}
        {placement === 'popout' && onReturnToInline && <button type="button" className="text-xs underline" onClick={returnToInline}>사이드바에서 열기</button>}
        <button type="button" className="text-xs underline" onClick={closePanel}>닫기</button>
      </div>
    </div>
    <blockquote className="mb-3 border-l-2 pl-3 text-sm text-muted-foreground">{thread.quote}</blockquote>
    <div className="max-h-72 space-y-3 overflow-y-auto">
      {visibleThread.messages.map((message) => message.role === 'assistant' ? <div key={message.id} className="rounded bg-muted/40 p-2">
        <FollowUpAnswerActions folderPath={folderPath} sessionId={sessionId} parentMessage={message}
          sourceContext={message.sourceContext ?? visibleThread.sourceContext ?? sourceContext} parentThreadId={visibleThread.id}
          placement={placement} onMoveToPopout={onMoveToPopout} onReturnToInline={onReturnToInline} onSaved={onSaved}>
          <p className="whitespace-pre-wrap text-sm">{message.content}</p>
        </FollowUpAnswerActions>
      </div> : <p key={message.id} className="rounded bg-muted px-2 py-1 text-sm">{message.content}</p>)}
    </div>
    <div className="mt-3 space-y-2">
      <textarea maxLength={20_000} disabled={!ownerReady || sending} value={input} onChange={(event) => setInput(event.target.value)} onBlur={() => { if (!draftSaved && ownerReady) void persistDraft(input).catch(() => undefined); }} onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
        className="min-h-20 w-full resize-y rounded border bg-background p-2 text-sm" placeholder="이 답변에서 궁금한 점을 물어보세요. Shift+Enter는 줄바꿈입니다." />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-between gap-2"><span className="text-xs text-muted-foreground">{!ownerReady ? '다른 창에서 입력 중이거나 초안 권한을 여는 중입니다.' : draftSaved ? '초안 저장됨' : '초안 저장 중…'} · 이 갈래의 질문과 인용 답변만 포함됩니다.</span><button type="button" disabled={!ownerReady || sending || !input.trim()} onClick={() => void send()} className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground">{sending ? '답변 중…' : '질문 보내기'}</button></div>
    </div>
    {memoSeed && <AnswerMemoPreview seed={memoSeed} onCancel={() => setMemoSeed(null)} onSaved={() => setMemoSeed(null)} />}
  </div>;
}

export function AnswerMemoPreview({ seed, onCancel, onSaved }: { seed: AnswerMemoSeed; onCancel: () => void; onSaved?: () => void }) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [title, setTitle] = useState(seed.title);
  const [body, setBody] = useState(seed.body);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!title.trim() || !body.trim() || saving) return;
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/notes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', id: crypto.randomUUID(), title: title.trim(), text: body, folderId,
          sourceAnchors: seed.sourceContext ? [seed.sourceContext] : [],
          provenance: { kind: 'ai_inference', ai: { answerId: seed.answerId, sessionId: seed.sessionId,
            provider: seed.provider, model: seed.model, generatedAt: seed.generatedAt ?? new Date().toISOString() } } }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const result = await response.json() as { duplicate?: boolean };
      if (result.duplicate) { setDuplicate(true); return; }
      onSaved?.();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '메모를 저장하지 못했습니다.'); }
    finally { setSaving(false); }
  };
  return <div className="fixed inset-0 z-[100] grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="answer-memo-title">
    <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-lg border bg-background p-4 shadow-xl">
      <div className="mb-3 flex items-center justify-between"><h2 id="answer-memo-title" className="font-semibold">메모 미리보기</h2><button type="button" onClick={onCancel} aria-label="닫기">×</button></div>
      <label className="mb-2 block text-sm">제목<input className="mt-1 w-full rounded border bg-background p-2" maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="block text-sm">내용<textarea className="mt-1 min-h-[min(16rem,30dvh)] w-full rounded border bg-background p-2" value={body} onChange={(event) => setBody(event.target.value)} /></label>
      <p className="mt-2 text-xs text-muted-foreground">AI 답변으로 표시하고 대화 출처를 연결합니다. 저장은 이 확인 후에만 진행됩니다.</p>
      <div className="mt-2"><FolderDestination value={folderId} onChange={setFolderId} disabled={saving || duplicate} /></div>
      {duplicate && <p role="status" className="mt-2 text-xs text-on-surface-variant">같은 내용이 이미 있어 기존 노트와 저장 위치를 유지했습니다.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-4 flex justify-end gap-2"><button type="button" className="rounded border px-3 py-1.5" onClick={onCancel}>{duplicate ? '닫기' : '취소'}</button>{!duplicate && <button type="button" className="rounded bg-primary px-3 py-1.5 text-primary-foreground" disabled={saving || !title.trim() || !body.trim()} onClick={() => void save()}>{saving ? '저장 중…' : '메모 저장'}</button>}</div>
    </div>
  </div>;
}
