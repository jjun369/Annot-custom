import { hasDesktopOAuthSession } from '@/lib/codex-auth';
import { getCodexCliAuthStatus, isCodexCliUnavailableError } from '@/lib/codex-exec';

export async function getKnowledgeAuthStatus() {
  try {
    return await getCodexCliAuthStatus();
  } catch (error) {
    if (!isCodexCliUnavailableError(error) || !await hasDesktopOAuthSession()) throw error;
    return { authenticated: true, authMethod: 'ChatGPT' };
  }
}
