import { beforeEach, describe, expect, test, vi } from 'vitest';

import { fetchCodexModels } from '@/lib/codex-auth';
import { CodexModelUnavailableError, runCodexStructured } from '@/lib/codex-exec';
import { analyzeKnowledgeNote, buildKnowledgeCandidateContext } from '@/lib/knowledge-ai';
import type { KnowledgeNote, KnowledgeTopic } from '@/lib/knowledge-store';

vi.mock(import('@/lib/codex-exec'), async (original) => ({
  ...await original(),
  runCodexStructured: vi.fn(),
}));
vi.mock(import('@/lib/codex-auth'), () => ({ fetchCodexModels: vi.fn() }));

function topic(id: string, bodyMarkdown: string): KnowledgeTopic {
  return {
    id,
    slug: id,
    title: `Topic ${id}`,
    summary: 'summary',
    bodyMarkdown,
    sourceNoteIds: [],
    revision: 1,
    revisions: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('knowledge candidate context', () => {
  test('marks truncation and preserves both ends of a long topic', () => {
    const body = `BEGIN-${'x'.repeat(7_000)}-END`;
    const context = buildKnowledgeCandidateContext([topic('long', body)]);
    expect(context.truncatedTopicIds).toEqual(['long']);
    expect(context.text).toContain('CONTEXT_TRUNCATED: yes');
    expect(context.text).toContain('BEGIN-');
    expect(context.text).toContain('-END');
    expect(context.text).toContain('가운데 내용 일부 생략');
    expect(context.text.length).toBeLessThanOrEqual(36_000);
  });

  test('never exceeds the total context ceiling with many long topics', () => {
    const topics = Array.from({ length: 8 }, (_, index) => topic(`long-${index}`, 'x'.repeat(10_000)));
    const context = buildKnowledgeCandidateContext(topics);
    expect(context.text.length).toBeLessThanOrEqual(36_000);
    expect(context.truncatedTopicIds.length + context.omittedTopicIds.length).toBeGreaterThan(0);
  });
});

describe('Knowledge account model selection', () => {
  const run = vi.mocked(runCodexStructured);
  const list = vi.mocked(fetchCodexModels);
  const note = { id: 'synthetic-note', rawText: '# Sample\nA synthetic note.' } as KnowledgeNote;
  const response = { title: 'Sample', summary: 'Synthetic note', proposals: [] };
  const model = (id: string) => ({ id, owned_by: 'codex', created: 0, display_name: id, default_reasoning_level: undefined, supported_reasoning_levels: [] });
  beforeEach(() => vi.resetAllMocks());

  test('auto picks the current recommended model and refreshes once if it becomes unavailable', async () => {
    list.mockResolvedValueOnce([model('recommended')]).mockResolvedValueOnce([model('new-model')]);
    run.mockRejectedValueOnce(new CodexModelUnavailableError('recommended')).mockResolvedValueOnce(response);
    await expect(analyzeKnowledgeNote(note, [])).resolves.toMatchObject(response);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0][0].model).toBe('recommended');
    expect(run.mock.calls[1][0]).toMatchObject({ model: 'new-model', prompt: run.mock.calls[0][0].prompt });
  });

  test('a removed manual model is rejected before sending the note', async () => {
    list.mockResolvedValueOnce([model('recommended')]);
    await expect(analyzeKnowledgeNote(note, [], { modelChoice: 'removed' })).rejects.toMatchObject({ status: 409 });
    expect(run).not.toHaveBeenCalled();
  });

  test('a manual model is sent explicitly and never silently replaced', async () => {
    list.mockResolvedValueOnce([model('recommended'), model('selected')]);
    run.mockRejectedValueOnce(new CodexModelUnavailableError('selected'));
    await expect(analyzeKnowledgeNote(note, [], { modelChoice: 'selected' })).rejects.toMatchObject({ status: 409 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0].model).toBe('selected');
  });
});
