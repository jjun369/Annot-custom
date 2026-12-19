const WRAPPED_MARKDOWN = /^\s*(`{3,}|~{3,})(?:markdown|md)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*\s*$/i;

export function hasKnowledgeMarkdown(text: string, sourceName = ''): boolean {
  return /\.(?:md|markdown)$/i.test(sourceName)
    || /^ {0,3}(?:#{1,6}[ \t]+\S|`{3,}|~{3,}|>[ \t]+\S|(?:[-*+]|\d{1,9}[.)])[ \t]+\S)/m.test(text)
    || /^ {0,3}(?:\|[ \t]*)?:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?[ \t]*(?:\||$)/m.test(text)
    || /\*\*[^\r\n*]+\*\*|__[^\r\n_]+__|~~[^\r\n~]+~~|`[^`\r\n]+`|\[[^\]\r\n]+\]\([^\s)]+\)/.test(text)
    || /(?:^|[\s(])(?:\*[^\s*][^*\r\n]*\*|_[^\s_][^_\r\n]*_)(?=$|[\s.,!?):])/m.test(text);
}

export function knowledgeMarkdownPreviewSource(text: string): string {
  const wrapper = WRAPPED_MARKDOWN.exec(text);
  if (!wrapper) return text;
  const [, fence, body] = wrapper;
  const embeddedCloser = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \t]*\r?$`, 'm').test(body);
  return embeddedCloser ? text : body;
}

export function recordPreview(text: string): string {
  const excerpt = text.slice(0, 400).trim().replace(/\s+/g, ' ');
  return excerpt.length > 120 ? `${excerpt.slice(0, 119).trimEnd()}…` : excerpt;
}

export function recordDisplayTitle(title: string): string {
  return title.trim().replace(/^#{1,6}[ \t]+/, '').trim() || '제목 없음';
}
