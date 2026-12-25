import type { ChatSourceContext } from '@/types';

/** Reading a file requires an explicit document scope and a stable identity. */
export function canReadChatPdf(source: ChatSourceContext | undefined, path: string | null | undefined): boolean {
  return Boolean(path?.trim() && source?.documentId?.trim()
    && (source.scope === 'pdf' || (source.scope === 'page' && Number.isInteger(source.page) && (source.page ?? 0) > 0)));
}
