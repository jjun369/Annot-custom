export {};

declare global {
  interface DesktopBackupSummary {
    selectionId: string;
    fileName: string;
    size: number;
    formatVersion: number;
    includesPdfs: boolean;
    fileCount: number;
    totalBytes: number;
  }

  interface DesktopBackupReceipt {
    fileName: string;
    size: number;
    sha256: string;
    formatVersion: number;
    includesPdfs: boolean;
  }

  interface DesktopPdfChatHandoff {
    sessionId: string;
    documentId?: string;
    threadId?: string;
    parentMessageId?: string;
    parentThreadId?: string;
  }

  interface DesktopPdfChatState {
    sessionId: string;
    composerOwner: 'main' | 'popup';
    transferId: string;
    threadId?: string;
    parentMessageId?: string;
    parentThreadId?: string;
  }

  interface DesktopPdfChatTransfer {
    composer?: {
      input: string;
      sourceContext?: import('@/types').ChatSourceContext;
    };
    thread?: {
      threadId: string;
      parentMessageId: string;
      input: string;
      sourceContext?: import('@/types').ChatSourceContext;
    };
  }

  interface DesktopPdfChatBootstrap {
    sessionId: string;
    documentId?: string;
    folderPath: string;
    pdfPath: string;
    threadId?: string;
    parentMessageId?: string;
    parentThreadId?: string;
    state: DesktopPdfChatState;
    transfer?: DesktopPdfChatTransfer;
  }

  interface Window {
    pageDockDesktop?: {
      selectDirectory: () => Promise<string | null>;
      exportBackupZip?: () => Promise<DesktopBackupReceipt | null>;
      inspectBackupZip?: () => Promise<DesktopBackupSummary | null>;
      restoreLegacyBackup?: (selectionId: string, confirmed: boolean) => Promise<Record<string, unknown>>;
      restoreSnapshotBackup?: (selectionId: string, targetPath: string, confirmed: boolean) => Promise<Record<string, unknown>>;
      setTheme?: (theme: 'system' | 'light' | 'dark') => Promise<void>;
      deepseekWeb?: {
        open: () => Promise<{ mode: 'window' | 'focused' | 'external-fallback' }>;
        clearStoredSession: () => Promise<boolean>;
        copyPrompt: (text: string) => Promise<boolean>;
        readClipboardOnUserAction: () => Promise<string>;
      };
      sideChat?: {
        open: (handoff?: { sourceContext?: import('@/types').ChatSourceContext; pdfPath?: string }) => Promise<{ mode: 'window' | 'focused' }>;
        showWebProvider: (providerId: import('@/types').SideChatWebProviderId) => Promise<{ mode: 'embedded' | 'external-fallback' | 'failed' | 'cancelled' }>;
        hideWebProvider: () => Promise<void>;
        setWebViewBounds: (bounds: { x: number; y: number; width: number; height: number }) => void;
        copyText: (text: string) => Promise<boolean>;
        sourceJump: (request: { id?: string; pdfPath?: string; documentId?: string; page: number; rects?: import('@/types').HighlightRect[] }) => Promise<{ delivered: boolean }>;
        onHandoff: (callback: (handoff: { sourceContext?: import('@/types').ChatSourceContext; pdfPath?: string }) => void) => () => void;
        onWebFailed: (callback: (failure: { providerId: import('@/types').SideChatWebProviderId; errorCode: number; errorDescription: string }) => void) => () => void;
        onSourceJump: (callback: (request: { id: string; pdfPath: string; documentId?: string; page: number; rects?: import('@/types').HighlightRect[] }) => void) => () => void;
      };
      pdfChat?: {
        open: (handoff: DesktopPdfChatHandoff, transfer?: DesktopPdfChatTransfer) => Promise<{ mode: 'window' | 'focused'; state: DesktopPdfChatState }>;
        returnToReader: (state: DesktopPdfChatState, transfer?: DesktopPdfChatTransfer) => Promise<{ delivered: boolean }>;
        getState: (sessionId: string) => Promise<DesktopPdfChatState>;
        getBootstrap: () => Promise<DesktopPdfChatBootstrap | null>;
        takeTransfer: (sessionId: string, transferId: string) => Promise<DesktopPdfChatTransfer | null>;
        onHandoff: (callback: (handoff: DesktopPdfChatHandoff) => void) => () => void;
        onStateChanged: (callback: (state: DesktopPdfChatState) => void) => () => void;
        onReturn: (callback: (state: DesktopPdfChatState) => void) => () => void;
      };
    };
  }
}
