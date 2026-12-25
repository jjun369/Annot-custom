const pageDockTheme = "__PAGEDOCK_THEME__";
function applyInitialTheme() {
  document.documentElement.dataset.theme = pageDockTheme;
  document.documentElement.style.colorScheme = pageDockTheme === 'system' ? 'light dark' : pageDockTheme;
}

if (document.documentElement) applyInitialTheme();
else {
  const observer = new MutationObserver(() => { if (document.documentElement) { observer.disconnect(); applyInitialTheme(); } });
  observer.observe(document, {childList:true});
}

window.addEventListener('pagedock-close-ready', () => {
  void window.__TAURI_INTERNALS__?.invoke('finish_window_close').catch(() => undefined);
});

if (window.top === window && window.location.origin === __PAGEDOCK_ORIGIN__) {
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  const listen = (name, callback) => {
    const listener = (event) => callback(event.detail);
    window.addEventListener(name, listener);
    return () => window.removeEventListener(name, listener);
  };
  const handoffListeners = new Set();
  let pendingHandoff;
  window.addEventListener('pagedock-side-chat-handoff', (event) => {
    if (handoffListeners.size === 0) pendingHandoff = event.detail;
    else for (const callback of handoffListeners) callback(event.detail);
  });
  const pdfHandoffListeners = new Set();
  const pdfStateListeners = new Set();
  const pdfReturnListeners = new Set();
  const pendingPdfStates = new Map();
  let pendingPdfHandoff;
  window.addEventListener('pagedock-pdf-chat-handoff', (event) => {
    if (pdfHandoffListeners.size === 0) pendingPdfHandoff = event.detail;
    else for (const callback of pdfHandoffListeners) callback(event.detail);
  });
  window.addEventListener('pagedock-pdf-chat-state-changed', (event) => {
    const state = event.detail;
    if (!state?.sessionId) return;
    pendingPdfStates.set(state.sessionId, state);
    for (const callback of pdfStateListeners) callback(state);
  });
  window.addEventListener('pagedock-pdf-chat-return', (event) => {
    for (const callback of pdfReturnListeners) callback(event.detail);
  });
  const sideChat = Object.freeze({
    open: (handoff) => invoke('open_side_chat', handoff ? { handoff } : {}),
    showWebProvider: async () => ({ mode: 'external-fallback' }),
    hideWebProvider: async () => undefined,
    setWebViewBounds: () => undefined,
    copyText: async (text) => {
      try { await navigator.clipboard.writeText(text); return true; }
      catch { throw new Error('클립보드에 내용을 복사하지 못했습니다. 미리보기에서 직접 복사해 주세요.'); }
    },
    sourceJump: (request) => invoke('side_chat_source_jump', { request }).then((delivered) => ({ delivered })),
    onHandoff: (callback) => {
      handoffListeners.add(callback);
      if (pendingHandoff !== undefined) {
        const handoff = pendingHandoff;
        pendingHandoff = undefined;
        callback(handoff);
      }
      return () => handoffListeners.delete(callback);
    },
    onWebFailed: () => () => undefined,
    onSourceJump: (callback) => listen('pagedock-side-chat-source-jump', callback),
  });
  const pdfChat = Object.freeze({
    open: (handoff, transfer) => invoke('open_pdf_chat', transfer === undefined ? { handoff } : { handoff, transfer }),
    returnToReader: (state, transfer) => invoke('return_pdf_chat_to_reader', transfer === undefined
      ? { handoff: state }
      : { handoff: state, transfer }),
    getState: (sessionId) => invoke('get_pdf_chat_state', { sessionId }),
    getBootstrap: () => invoke('get_pdf_chat_bootstrap'),
    takeTransfer: (sessionId, transferId) => invoke('take_pdf_chat_transfer', { sessionId, transferId }),
    onHandoff: (callback) => {
      pdfHandoffListeners.add(callback);
      if (pendingPdfHandoff !== undefined) {
        const handoff = pendingPdfHandoff;
        pendingPdfHandoff = undefined;
        callback(handoff);
      }
      return () => pdfHandoffListeners.delete(callback);
    },
    onStateChanged: (callback) => {
      pdfStateListeners.add(callback);
      for (const state of pendingPdfStates.values()) callback(state);
      return () => pdfStateListeners.delete(callback);
    },
    onReturn: (callback) => {
      pdfReturnListeners.add(callback);
      return () => pdfReturnListeners.delete(callback);
    },
  });
  Object.defineProperty(window, 'pageDockDesktop', {
    value: Object.freeze({
      selectDirectory: () => window.__TAURI_INTERNALS__.invoke('select_directory'),
      exportBackupZip: () => window.__TAURI_INTERNALS__.invoke('export_backup_zip'),
      inspectBackupZip: () => window.__TAURI_INTERNALS__.invoke('inspect_backup_zip'),
      restoreLegacyBackup: (selectionId, confirmed) => window.__TAURI_INTERNALS__.invoke('restore_legacy_backup', { selectionId, confirmed }),
      restoreSnapshotBackup: (selectionId, targetPath, confirmed) => window.__TAURI_INTERNALS__.invoke('restore_snapshot_backup', { selectionId, targetPath, confirmed }),
      setTheme: (theme) => window.__TAURI_INTERNALS__.invoke('set_display_theme', { theme }),
      sideChat,
      pdfChat,
    }),
  });

  const browserFetch = window.fetch.bind(window);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return browserFetch(input, init);
    const request = new Request(input,init);
    const signal = request.signal;
    signal.throwIfAborted();
    const files = [];
    const parts = [];
    let body;
    if (init?.body instanceof FormData) {
      const fields = Object.create(null);
      for(const [field,value] of init.body) {
        if(typeof value === 'string') fields[field] = value;
        else {
          files.push({ field, name:value.name, mime:value.type, size:value.size });
          parts.push(value);
        }
      }
      body = encoder.encode(JSON.stringify(fields));
    } else body = await request.arrayBuffer();
    const meta = {method:request.method,path:url.pathname,query:Object.fromEntries(url.searchParams),
      headers:Object.fromEntries(request.headers),size:body.byteLength,files};
    const message = await new Blob([JSON.stringify(meta),'\n',body,...parts]).arrayBuffer();
    signal.throwIfAborted();
    const bytes = new Uint8Array(await window.__TAURI_INTERNALS__.invoke('native_request', message));
    signal.throwIfAborted();
    const split = bytes.indexOf(10);
    const options = JSON.parse(decoder.decode(bytes.subarray(0,split)));
    return new Response([204,205,304].includes(options.status) ? null : bytes.subarray(split+1), options);
  };
  window.addEventListener('click',async event=>{
    const link=event.target.closest?.('a[href]');
    if(!link || link.origin!==location.origin || !link.pathname.startsWith('/api/')) return;
    event.preventDefault();
    try {
      const response=await fetch(link.href);
      if(!response.ok) throw new Error((await response.json()).error);
      const download=document.createElement('a');
      download.href=URL.createObjectURL(await response.blob());
      const disposition=response.headers.get('content-disposition')||'';
      download.download=decodeURIComponent(disposition.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i)?.[1]||link.download||'PageDock');
      download.click();
      setTimeout(()=>URL.revokeObjectURL(download.href),60000);
    } catch(error) { window.alert(error.message); }
  },true);
}
