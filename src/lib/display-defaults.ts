export type DisplayTheme = 'system' | 'light' | 'dark';
export type NoteLineHeight = 1.5 | 1.75 | 2;

export interface DisplayPreferences {
  version: 1;
  theme: DisplayTheme;
  noteFontSize: number;
  noteLineHeight: NoteLineHeight;
  pdfPaperBrightness: 100 | 85 | 70;
  updatedAt: number;
}

export const DEFAULT_DISPLAY_PREFERENCES: DisplayPreferences = {
  version: 1,
  theme: 'system',
  noteFontSize: 16,
  noteLineHeight: 1.75,
  pdfPaperBrightness: 100,
  updatedAt: 0,
};
