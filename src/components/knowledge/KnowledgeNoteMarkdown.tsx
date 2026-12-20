'use client';

import { memo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import { hasKnowledgeMarkdown, knowledgeMarkdownPreviewSource } from '@/lib/knowledge-markdown';

export const KnowledgeNoteMarkdown = memo(function KnowledgeNoteMarkdown({ text }: { text: string }) {
  return <div className="pagedock-note-body break-words [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-outline-variant [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-surface-container [&_code]:px-1 [&_h1]:my-3 [&_h1]:text-lg [&_h1]:font-bold [&_h2]:my-3 [&_h2]:text-base [&_h2]:font-bold [&_h3]:my-2 [&_h3]:font-bold [&_h4]:font-semibold [&_hr]:my-4 [&_ol]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-surface-container [&_pre]:p-2 [&_pre_code]:px-0 [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_li_p]:mb-0">
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}
      skipHtml
      components={{
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        img: ({ alt }) => <span className="text-on-surface-variant">[이미지{alt ? ` · ${alt}` : ''}]</span>,
        table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-left text-xs [&_td]:border [&_td]:border-outline-variant/30 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-outline-variant/30 [&_th]:bg-surface-container [&_th]:px-2 [&_th]:py-1">{children}</table></div>,
      }}
    >{knowledgeMarkdownPreviewSource(text)}</ReactMarkdown>
  </div>;
});

export const KnowledgeNoteText = memo(function KnowledgeNoteText({ text, sourceName }: { text: string; sourceName?: string }) {
  const [showMarkdown, setShowMarkdown] = useState<boolean | null>(null);
  const markdown = showMarkdown ?? hasKnowledgeMarkdown(text, sourceName);
  return <div className="mt-2 min-w-0">
    <button type="button" onClick={() => setShowMarkdown(!markdown)} className="mb-2 rounded-lg bg-surface-container px-2.5 py-1.5 text-[11px] font-semibold text-on-surface-variant">
      {markdown ? '원문 보기' : 'Markdown 보기'}
    </button>
    {markdown ? <KnowledgeNoteMarkdown text={text} /> : <p className="pagedock-note-body whitespace-pre-wrap break-words">{text}</p>}
  </div>;
});
