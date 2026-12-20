import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  getCommonPythonCandidateBases,
  getManagedPythonExecutable,
  getPageDockConfigDirectory,
} from '@/lib/platform-paths';
import { getResearchCredentialBackend } from '@/lib/research-settings';

describe('cross-platform runtime policy', () => {
  test('selects protected credential backends per desktop platform', () => {
    expect(getResearchCredentialBackend('win32')).toBe('dpapi');
    expect(getResearchCredentialBackend('darwin')).toBe('keychain');
    expect(getResearchCredentialBackend('linux')).toBe('unsupported');
  });

  test('keeps the managed Python environment outside the library', () => {
    expect(getManagedPythonExecutable()).toContain('python-env');
    expect(getManagedPythonExecutable().startsWith(getPageDockConfigDirectory())).toBe(true);
    expect(getCommonPythonCandidateBases()).toContain(getManagedPythonExecutable());
  });

  test('embeds only the static client and has no sidecar', () => {
    const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
    expect(config.build.frontendDist).toBe('../dist-web');
    expect(config.bundle.resources).toBeUndefined();
    const main = fs.readFileSync('src-tauri/src/main.rs', 'utf8');
    expect(main).not.toMatch(/node\.exe|TcpListener|LocalServer|start_server/);
  });

  test('keeps the primary navigation in library, sources, knowledge, studio, research order', () => {
    const header = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'layout', 'AppHeader.tsx'), 'utf8');
    expect(header.indexOf("id: 'library'")).toBeLessThan(header.indexOf("id: 'research'"));
    expect(header.indexOf("id: 'library'")).toBeLessThan(header.indexOf("id: 'sources'"));
    expect(header.indexOf("id: 'sources'")).toBeLessThan(header.indexOf("id: 'knowledge'"));
    expect(header.indexOf("id: 'knowledge'")).toBeLessThan(header.indexOf("id: 'studio'"));
    expect(header.indexOf("id: 'studio'")).toBeLessThan(header.indexOf("id: 'research'"));
  });

  test('restricts native IPC to bundled windows', () => {
    const main = fs.readFileSync('src-tauri/src/main.rs', 'utf8');
    const transport = fs.readFileSync('src-tauri/src/transport.rs', 'utf8');
    expect(main).toContain('allow-native-request');
    expect(main).not.toContain('.remote(');
    expect(transport).toContain('http://tauri.localhost');
  });

});
