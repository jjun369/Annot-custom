if (window.top === window && window.location.origin === __PAGEDOCK_ORIGIN__) {
  Object.defineProperty(window, 'pageDockDesktop', {
    value: Object.freeze({
      selectDirectory: () => window.__TAURI_INTERNALS__.invoke('select_directory'),
    }),
  });
}
