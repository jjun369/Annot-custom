import path from 'node:path';
import { readerSearchSessionsFile, readSavedReaderSessions } from '@/lib/annot-sessions';
import { annotationSearchFiles, readSearchAnnotations } from '@/lib/highlight-sidecar';
import type { LocalSearchHit, LocalSearchLocation } from '@/lib/local-search-types';
import type { ResearchDocument } from '@/types';

export type SearchRecord = Pick<LocalSearchHit, 'kind' | 'id' | 'title' | 'provenance'> & {
  text: string;
  version: string;
  tags?: string[];
  target?: LocalSearchLocation;
  documentIds?: string[];
};

export interface SearchOwner {
  key: string;
  files: string[];
  version?: string;
  load: () => Promise<SearchRecord[]>;
  chunkTokens?: boolean;
}

export function pdfSessionFolder(pdfPath: string): string {
  const parent = path.posix.dirname(pdfPath.replace(/\\/g, '/'));
  return parent === '.' ? '' : parent;
}

function partId(...parts: string[]): string {
  return JSON.stringify(parts);
}

function documentVersion(document: ResearchDocument): string {
  return document.sha256 ?? '';
}

export function annotationOwner(document: ResearchDocument & { currentPath: string }): SearchOwner {
  return {
    key: `reader:${document.id}`,
    files: [...annotationSearchFiles(document.currentPath, document.id)],
    version: JSON.stringify([documentVersion(document), document.displayTitle, document.currentPath]),
    load: async () => {
      const { highlights, regions } = await readSearchAnnotations(document.currentPath, document.id);
      return [
        ...highlights.filter((item) => item.text || item.note).map((item): SearchRecord => ({
          kind: 'highlight', id: partId(document.id, item.annotationId || item.id), title: document.displayTitle,
          text: [item.text, item.note].filter(Boolean).join('\n'), provenance: 'PDF 발췌 · 사용자 표시', version: documentVersion(document),
          tags: [item.studyKind, item.workKind].filter((tag): tag is NonNullable<typeof tag> => Boolean(tag)),
          target: { documentId: document.id, page: item.page, rects: item.rects },
        })),
        ...regions.filter((item) => item.memo.trim()).map((item): SearchRecord => ({
          kind: 'region', id: partId(document.id, item.id), title: document.displayTitle,
          text: item.memo, provenance: '사용자 영역 메모', version: documentVersion(document), tags: [item.kind],
          target: { documentId: document.id, page: item.page, rects: [item.rect] },
        })),
      ];
    },
  };
}

export function conversationOwner(folder: string, documents: Array<ResearchDocument & { currentPath: string }>): SearchOwner {
  const byId = new Map(documents.map((document) => [document.id, document]));
  const byPath = new Map(documents.map((document) => [document.currentPath.replace(/\\/g, '/'), document]));
  return {
    key: `conversations:${folder}`,
    files: [readerSearchSessionsFile(folder)],
    version: JSON.stringify(documents.map((document) => [document.id, document.currentPath, documentVersion(document)])),
    load: async () => (await readSavedReaderSessions(folder)).flatMap((session): SearchRecord[] => {
      const document = session.documentId ? byId.get(session.documentId) : byPath.get(session.pdfPath?.replace(/\\/g, '/') ?? '');
      if (!document) return [];
      return session.messages.filter((message) => message.id && typeof message.content === 'string' && message.content.trim()).map((message): SearchRecord => ({
        kind: 'chat', id: partId(document.id, session.id, message.id), title: session.title || document.displayTitle,
        text: message.content, provenance: message.role === 'assistant' ? 'AI 답변' : '사용자 질문', version: documentVersion(document),
        target: { documentId: document.id, conversation: { sessionId: session.id, messageId: message.id } },
      }));
    }),
  };
}
