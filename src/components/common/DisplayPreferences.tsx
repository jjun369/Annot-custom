'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DEFAULT_DISPLAY_PREFERENCES,
  type DisplayPreferences,
  type DisplayTheme,
  type NoteLineHeight,
} from '@/lib/display-defaults';

const CHANGE_EVENT = 'pagedock-display-preferences-change';
const CHANNEL_NAME = 'pagedock-display-preferences';
const Context = createContext<{
  preferences: DisplayPreferences;
  update: (partial: Partial<Pick<DisplayPreferences, 'theme' | 'noteFontSize' | 'noteLineHeight' | 'pdfPaperBrightness'>>) => Promise<void>;
} | null>(null);

let current: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFERENCES };
let lastPersisted: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFERENCES };
let changeEpoch = 0;
let channel: BroadcastChannel | null = null;

function normalize(value: unknown): DisplayPreferences {
  const item = value && typeof value === 'object' ? value as Partial<DisplayPreferences> : {};
  return {
    version: 1,
    theme: item.theme === 'light' || item.theme === 'dark' ? item.theme : 'system',
    noteFontSize: Number.isInteger(item.noteFontSize) && item.noteFontSize! >= 14 && item.noteFontSize! <= 20 ? item.noteFontSize! : 16,
    noteLineHeight: item.noteLineHeight === 1.5 || item.noteLineHeight === 2 ? item.noteLineHeight : 1.75,
    pdfPaperBrightness: item.pdfPaperBrightness === 70 || item.pdfPaperBrightness === 85 ? item.pdfPaperBrightness : 100,
    updatedAt: Number.isSafeInteger(item.updatedAt) && item.updatedAt! > 0 ? item.updatedAt! : 0,
  };
}

function apply(value: DisplayPreferences, broadcast = false): void {
  current = normalize(value);
  if (typeof window === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = current.theme;
  root.style.colorScheme = current.theme === 'system' ? 'light dark' : current.theme;
  root.style.setProperty('--note-font-size', `${current.noteFontSize}px`);
  root.style.setProperty('--note-line-height', String(current.noteLineHeight));
  root.style.setProperty('--pdf-paper-brightness', String(current.pdfPaperBrightness / 100));
  void window.pageDockDesktop?.setTheme?.(current.theme).catch(() => undefined);
  window.dispatchEvent(new CustomEvent<DisplayPreferences>(CHANGE_EVENT, { detail: current }));
  if (broadcast) channel?.postMessage(current);
}

function startChannel(): void {
  if (typeof BroadcastChannel === 'undefined' || channel) return;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.addEventListener('message', (event: MessageEvent<unknown>) => {
    const next = normalize(event.data);
    if (next.updatedAt < current.updatedAt) return;
    changeEpoch += 1;
    lastPersisted = next;
    apply(next);
  });
}

async function updatePreferences(partial: Partial<Pick<DisplayPreferences, 'theme' | 'noteFontSize' | 'noteLineHeight' | 'pdfPaperBrightness'>>): Promise<void> {
  const epoch = ++changeEpoch;
  const updatedAt = Math.max(Date.now(), current.updatedAt + 1);
  const optimistic = normalize({ ...current, ...partial, updatedAt });
  apply(optimistic);
  try {
    const response = await fetch('/api/display-preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    });
    const data = await response.json() as unknown;
    if (!response.ok) throw new Error('화면 설정을 저장하지 못했습니다.');
    const saved = normalize(data);
    if (saved.updatedAt >= lastPersisted.updatedAt) lastPersisted = saved;
    if (epoch === changeEpoch) apply(saved, true);
  } catch (error) {
    if (epoch === changeEpoch) {
      const rollback = normalize({ ...lastPersisted, updatedAt: Math.max(Date.now(), current.updatedAt + 1) });
      apply(rollback, true);
    }
    throw error;
  }
}

export function DisplayPreferencesBootstrap({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<DisplayPreferences>(current);
  const [setUpdate] = useState(() => updatePreferences);

  useEffect(() => {
    startChannel();
    const onChange = (event: Event) => setPreferences((event as CustomEvent<DisplayPreferences>).detail);
    window.addEventListener(CHANGE_EVENT, onChange);
    const epoch = changeEpoch;
    void fetch('/api/display-preferences', { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((data: unknown) => {
        if (data && epoch === changeEpoch) {
          const loaded = normalize(data);
          if (loaded.updatedAt >= current.updatedAt) {
            lastPersisted = loaded;
            apply(loaded);
          }
        }
      })
      .catch(() => undefined);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChange);
      channel?.close();
      channel = null;
    };
  }, []);

  const value = useMemo(() => ({ preferences, update: setUpdate }), [preferences, setUpdate]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useDisplayPreferences() {
  const value = useContext(Context);
  if (!value) throw new Error('DisplayPreferencesBootstrap is required.');
  return value;
}

export type { DisplayTheme, NoteLineHeight };
