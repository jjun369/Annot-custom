'use client';

import { useState } from 'react';

type Update = { version: string; url: string };
const RELEASES = 'https://github.com/jjun369/PageDock-Releases/releases/latest';

export function DesktopUpdateCard() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [update, setUpdate] = useState<Update | null>(null);

  async function check() {
    setBusy(true);
    setUpdate(null);
    setMessage('');
    try {
      const response = await fetch('/api/runtime/desktop-update', { cache: 'no-store' });
      const data = await response.json() as { update: Update | null; error?: string };
      if (!response.ok) throw new Error(data.error);
      setUpdate(data.update);
      if (!data.update) setMessage('최신 버전을 사용하고 있어요.');
    } catch (error) {
      setMessage(error instanceof Error && error.message ? error.message : '최신 버전을 확인할 수 없습니다.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
    <button type="button" disabled={busy} onClick={() => void check()} className="font-semibold text-primary hover:underline disabled:opacity-50">
      {busy ? '확인 중…' : '업데이트 확인'}
    </button>
    <a href={update?.url ?? RELEASES} target="_blank" rel="noreferrer" className="font-semibold text-primary hover:underline">
      {update ? `PageDock ${update.version} 받기` : '공식 다운로드'}
    </a>
    {message && <span role="status">{message}</span>}
  </div>;
}
