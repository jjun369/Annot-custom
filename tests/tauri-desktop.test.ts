import { NextRequest } from 'next/server';
import { afterEach, expect, test, vi } from 'vitest';
import { proxy } from '@/proxy';

afterEach(() => vi.unstubAllEnvs());

test('guards Tauri production routes with the shell session and checks browser origin on writes', () => {
  const origin = 'http://127.0.0.1:3542';
  vi.stubEnv('PAGEDOCK_DESKTOP_TOKEN', 'shell-session');
  vi.stubEnv('PAGEDOCK_TAURI_ORIGIN', origin);

  function result(headers: Record<string, string>, method = 'GET') {
    const response = proxy(new NextRequest('http://localhost:3542/api/library-evidence', {
      method, headers: { host: '127.0.0.1:3542', ...headers },
    }));
    return response.headers.get('x-middleware-next') === '1' ? 'next' : response.status;
  }
  const cookie = 'pagedock_tauri=shell-session';
  expect(result({})).toBe(403);
  expect(result({ cookie, host: '127.0.0.1:3543' })).toBe(403);
  expect(result({ cookie, 'sec-fetch-site': 'same-site' })).toBe(403);
  expect(result({ cookie, 'sec-fetch-site': 'none' })).toBe('next');
  expect(result({ cookie, origin: 'http://127.0.0.1:3543' }, 'POST')).toBe(403);
  expect(result({ cookie }, 'POST')).toBe(403);
  expect(result({ cookie, origin, 'sec-fetch-site': 'same-origin' }, 'POST')).toBe('next');
  expect(result({ 'x-pagedock-desktop-token': 'shell-session' }, 'POST')).toBe('next');
});
