import { describe, expect, test } from 'vitest';
import { hasKnowledgeMarkdown, knowledgeMarkdownPreviewSource } from '@/lib/knowledge-markdown';

describe('Knowledge Markdown previews', () => {
  test('recognizes pasted Markdown and imported Markdown filenames', () => {
    expect(hasKnowledgeMarkdown('# 회의 메모\n- 후속 확인')).toBe(true);
    expect(hasKnowledgeMarkdown('항목 | 결과\n--- | ---\n온도 | 20')).toBe(true);
    expect(hasKnowledgeMarkdown('이 문장은 **중요**합니다.')).toBe(true);
    expect(hasKnowledgeMarkdown('형식 없는 한 줄', 'my-note.MARKDOWN')).toBe(true);
    expect(hasKnowledgeMarkdown('시제품은 3개이며 결과는 다음 주에 확인합니다.', 'note.txt')).toBe(false);
  });

  test('unwraps one complete Markdown fence for display and preserves code blocks inside', () => {
    const body = '# 메모\n\n```js\nconst value = 1;\n```';
    const wrapped = `\`\`\`\`markdown\n${body}\n\`\`\`\``;
    expect(knowledgeMarkdownPreviewSource(wrapped)).toBe(body);
    expect(knowledgeMarkdownPreviewSource(body)).toBe(body);
    const multipleBlocks = '```markdown\n# Sample\n```\n\n```js\nconst value = 1;\n```';
    expect(knowledgeMarkdownPreviewSource(multipleBlocks)).toBe(multipleBlocks);
  });
});
