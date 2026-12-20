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
  Object.defineProperty(window, 'pageDockDesktop', {
    value: Object.freeze({
      selectDirectory: () => window.__TAURI_INTERNALS__.invoke('select_directory'),
      setTheme: (theme) => window.__TAURI_INTERNALS__.invoke('set_display_theme', { theme }),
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
