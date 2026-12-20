import { promises as fs } from 'fs';
import path from 'path';
import { getPageDockConfigDirectory } from '@/lib/platform-paths';

import { DEFAULT_DISPLAY_PREFERENCES, type DisplayPreferences, type DisplayTheme } from './display-defaults';
export * from './display-defaults';

function settingsFile(): string {
  return path.join(getPageDockConfigDirectory(), 'display-preferences.json');
}

function normalize(value: unknown): DisplayPreferences {
  const candidate = value && typeof value === 'object' ? value as Partial<DisplayPreferences> : {};
  const theme: DisplayTheme = candidate.theme === 'light' || candidate.theme === 'dark' ? candidate.theme : 'system';
  const fontSize = Number(candidate.noteFontSize);
  const lineHeight = Number(candidate.noteLineHeight);
  const brightness = Number(candidate.pdfPaperBrightness);
  const updatedAt = Number(candidate.updatedAt);
  return {
    version: 1,
    theme,
    noteFontSize: Number.isInteger(fontSize) && fontSize >= 14 && fontSize <= 20 ? fontSize : 16,
    noteLineHeight: lineHeight === 1.5 || lineHeight === 2 ? lineHeight : 1.75,
    pdfPaperBrightness: brightness === 70 || brightness === 85 ? brightness : 100,
    updatedAt: Number.isSafeInteger(updatedAt) && updatedAt > 0 ? updatedAt : 0,
  };
}

let writeQueue: Promise<unknown> = Promise.resolve();

async function readFile(): Promise<DisplayPreferences> {
  try {
    return normalize(JSON.parse(await fs.readFile(settingsFile(), 'utf8')));
  } catch {
    // Missing, unreadable, or malformed device settings fall back to OS theme
    // and default reading preferences. Portable Library data is never involved.
    return { ...DEFAULT_DISPLAY_PREFERENCES };
  }
}

export async function readDisplayPreferences(): Promise<DisplayPreferences> {
  await writeQueue;
  return readFile();
}

export async function updateDisplayPreferences(updates: Partial<Omit<DisplayPreferences, 'version' | 'updatedAt'>>): Promise<DisplayPreferences> {
  let result!: DisplayPreferences;
  const operation = writeQueue.then(async () => {
    const current = await readFile();
    result = normalize({ ...current, ...updates, updatedAt: Math.max(Date.now(), current.updatedAt + 1) });
    const filePath = settingsFile();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${process.pid}.${result.updatedAt}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(result), 'utf8');
    try {
      await fs.rename(temporary, filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw error;
      await fs.rm(filePath, { force: true });
      await fs.rename(temporary, filePath);
    }
  });
  writeQueue = operation.catch(() => undefined);
  await operation;
  return result;
}
