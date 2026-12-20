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
}
