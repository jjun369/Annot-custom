'use client';

import { useEffect, useState } from 'react';
import type { LocalSearchHit, LocalSearchKind } from '@/lib/local-search-types';

type SearchState = {
  path: string; query: string; kind: LocalSearchKind | ''; cursor?: string;
  excerpt: string; timestamp: number; dialog: boolean;
};
const key = 'pagedock:search-origin';
export function rememberSearch(query: string, kind: SearchState['kind'], cursor: string | undefined, hit: LocalSearchHit, dialog: boolean) {
  try {
    const path = location.pathname + location.search;
    const state: SearchState = {path, query, kind, cursor, excerpt: hit.excerpt.slice(0, 320), timestamp: Date.now(), dialog};
    sessionStorage.setItem(key,JSON.stringify(state));
    history.replaceState({...history.state, pageDockSearch:state},'');
  } catch { /* Private browsing may disable session storage. */ }
}

export function previousSearch(): SearchState | undefined {
  const state = history.state?.pageDockSearch;
  if (state?.path === location.pathname + location.search && Date.now() - state.timestamp < 3600000) return state;
}

export function SearchReturn() {
  const [origin,setOrigin] = useState<SearchState>();
  useEffect(() => {
    try {
      const data = sessionStorage.getItem(key);
      if (!data) return;

      const state: SearchState = JSON.parse(data);
      if (Date.now() - state.timestamp < 15000 && !previousSearch() && document.referrer.startsWith(location.origin + '/')) {
        const timer = window.setTimeout(() => { sessionStorage.removeItem(key); setOrigin(state); },0);
        return () => clearTimeout(timer);
      }
    } catch { /* Returning with the browser controls is always possible. */ }
  }, []);
  if (!origin) return null;
  return <aside className="fixed bottom-4 left-4 z-50 flex max-w-[min(34rem,88vw)] items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-high px-4 py-2 text-xs shadow-lg">
    <button type="button" className="shrink-0 font-bold text-primary" onClick={() => history.back()}>← 검색으로</button>
    <span title={origin.excerpt} className="truncate">{origin.excerpt || origin.query}</span>
    <button type="button" aria-label="검색 문맥 닫기" onClick={() => setOrigin(undefined)}>×</button>
  </aside>;
}
