import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { fetchCodexModels } from '@/lib/codex-auth';
import { getKnowledgeModelCatalogModels } from '@/lib/knowledge-models';

vi.mock(import('@/lib/codex-auth'), () => ({ fetchCodexModels: vi.fn() }));

describe('Knowledge model catalog', () => {
  const temporaryHomes: string[] = [];
  const fetchModels = vi.mocked(fetchCodexModels);

  afterEach(async () => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(temporaryHomes.splice(0).map((home) => fs.rm(home, { recursive: true, force: true })));
  });

  test('keeps account models selectable and shows desktop-only cached models as unverified', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pagedock-models-'));
    temporaryHomes.push(home);
    vi.stubEnv('CODEX_HOME', home);
    await fs.writeFile(path.join(home, 'models_cache.json'), JSON.stringify({ models: [
      { slug: 'gpt-next', display_name: 'GPT Next', visibility: 'list' },
      { slug: 'hidden-model', visibility: 'hide' },
    ] }));
    fetchModels.mockResolvedValue([{
      id: 'gpt-current', display_name: 'GPT Current', created: 0, owned_by: 'codex',
      supported_reasoning_levels: [], default_reasoning_level: undefined,
    }]);

    const result = await getKnowledgeModelCatalogModels();
    expect(result.liveModels.map(({ id }) => id)).toEqual(['gpt-current']);
    expect(result.models).toEqual([
      { id: 'gpt-current', label: 'GPT Current', verified: true },
      { id: 'gpt-next', label: 'GPT Next', verified: false },
    ]);
  });
});
