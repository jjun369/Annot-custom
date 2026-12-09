import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { randomUUID } from 'crypto';
import os from 'os';
import path from 'path';

import { getWorkspaceRoot } from '@/lib/annot-sessions';
import {
  buildExecutableCandidates,
  finalizeResolvedCommand,
  ResolvedCommand,
  resolveExecutable,
} from '@/lib/command-runtime';
import { isAutoModel } from '@/lib/ai-providers/model-policy';
import { isAutoReasoningEffort, normalizeReasoningEffort } from '@/lib/ai-providers/reasoning-policy';
import { buildProviderRecordContextBlock, buildProviderSourceContextBlock } from '@/lib/ai-providers/source-context';
import type { ChatRecordContextSnapshot, ChatSourceContext, ReasoningEffort, SessionKind } from '@/types';

export interface ExecResult {
  codexSessionId: string;
  content: string;
}

export interface CodexTurnEvent {
  type: 'status' | 'assistant_delta' | 'tool_use' | 'tool_result';
  message?: string;
  text?: string;
  name?: string;
  input?: string;
  output?: string;
  exitCode?: number | null;
}

interface RunTurnOptions {
  onEvent?: (event: CodexTurnEvent) => void;
}

interface RunTurnInput {
  codexSessionId?: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  folderPath: string;
  sessionKind: SessionKind;
  prompt: string;
  currentPdfPath?: string | null;
  sourceContext?: ChatSourceContext;
  recordContext?: ChatRecordContextSnapshot;
  ephemeral?: boolean;
}

export interface CodexCatalogModel {
  id: string;
  owned_by: string;
  created: number;
  display_name?: string;
  default_reasoning_level?: ReasoningEffort;
  supported_reasoning_levels?: Array<{
    effort: ReasoningEffort;
    description?: string;
  }>;
}

export interface CodexCliAuthStatus {
  authenticated: boolean;
  authMethod?: string;
}

export interface StructuredCodexInput {
  prompt: string;
  schema: Record<string, unknown>;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  imagePaths?: string[];
}

export interface StructuredCodexOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface ParsedEvent {
  type?: string;
  event?: string;
  thread_id?: string;
  item?: {
    id?: string;
    type?: string;
    text?: string;
    message?: string;
    command?: string;
    aggregated_output?: string;
    exit_code?: number | null;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  };
  message?: string;
  error?: { message?: string };
}

export class CodexModelUnavailableError extends Error {
  constructor(readonly model: string) {
    super(`현재 Codex 계정에서 ${model} 모델을 사용할 수 없습니다.`);
  }
}

let resolvedCodexExecutablePromise: Promise<ResolvedCommand> | null = null;

async function getResolvedCodexExecutable(): Promise<ResolvedCommand> {
  if (!resolvedCodexExecutablePromise) {
    resolvedCodexExecutablePromise = resolveCodexExecutable();
  }
  try {
    return await resolvedCodexExecutablePromise;
  } catch (error) {
    resolvedCodexExecutablePromise = null;
    throw error;
  }
}

export function resetCodexExecutableCache(): void {
  resolvedCodexExecutablePromise = null;
}

export async function resolveCodexExecutableFresh(): Promise<ResolvedCommand> {
  return await resolveCodexExecutable();
}

function buildPrompt({
  folderPath,
  sessionKind,
  prompt,
  currentPdfPath,
  sourceContext,
  recordContext,
}: Omit<RunTurnInput, 'codexSessionId' | 'model'>): string {
  const workspaceRoot = getWorkspaceRoot();
  const contextLines = sessionKind === 'sidechat'
    ? [
      'PageDock independent side-chat context:',
      '- This conversation is separate from every PDF and folder conversation.',
      '- No PageDock Library, PDF path, work note, Knowledge note, or other file context is provided implicitly.',
    ]
    : [
      'PageDock session context:',
      `- Workspace root: ${workspaceRoot}`,
      `- Current session folder: ${folderPath || '.'}`,
      `- Session type: ${sessionKind === 'pdf' ? 'PDF-focused reading session' : 'Folder-wide research session'}`,
      currentPdfPath ? `- Current PDF open in the viewer: ${currentPdfPath}` : '- No PDF is currently open in the viewer.',
      sessionKind === 'pdf'
        ? '- Treat the current PDF as the primary document for this conversation. Only branch out when it materially helps.'
        : '- Prefer the current folder first, but you may inspect other files in the workspace if needed.',
    ];
  contextLines.push(
    '- When writing math, wrap standalone equations in \\[ ... \\] (or $$ ... $$). Do not emit bare equation lines.',
    '- Wrap inline math in \\( ... \\) or $ ... $. Do not leave LaTeX commands bare inside prose.',
    '- Keep inline variables or short expressions inline, for example `x`, `M_t`, or `alpha_t`.',
    '- Use tools and shell commands silently when needed.',
    '- In your final answer to the user, do not include progress updates, tool narration, or chain-of-thought.',
    '- The final answer should contain only the user-facing result.',
    ...buildProviderSourceContextBlock(sourceContext),
    ...buildProviderRecordContextBlock(recordContext),
    '',
    'User request:',
    prompt,
  );

  return contextLines.join('\n');
}

function getCodexExecutableCandidates(): string[] {
  const home = os.homedir();
  const envCandidates = [
    process.env.CODEX_BIN,
    process.env.CODEX_PATH,
  ];

  return buildExecutableCandidates(envCandidates, 'codex', [
    path.join(home, '.npm-global', 'bin', 'codex'),
    path.join(home, '.local', 'bin', 'codex'),
    path.join(home, '.bun', 'bin', 'codex'),
    path.join(home, '.volta', 'bin', 'codex'),
    path.join(home, 'Library', 'pnpm', 'codex'),
    path.join(home, '.codex', 'bin', 'codex'),
    path.join(home, 'AppData', 'Roaming', 'npm', 'codex'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'codex'),
    path.join('/Applications', 'Codex.app', 'Contents', 'Resources', 'codex'),
    path.join('/Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex'),
    path.join('/opt/homebrew/bin', 'codex'),
    path.join('/usr/local/bin', 'codex'),
  ]);
}

async function resolveCodexExecutable(): Promise<ResolvedCommand> {
  const candidates = getCodexExecutableCandidates();
  const executable = await resolveExecutable(candidates);

  if (executable) {
    return finalizeResolvedCommand(executable);
  }

  const searchedPaths = candidates.slice(0, 12).join(', ');
  throw new Error(
    `Could not find the Codex CLI executable. Searched: ${searchedPaths}. ` +
    'Set CODEX_BIN to the full path to your codex binary if needed.',
  );
}

function createCodexArgs(input: RunTurnInput): string[] {
  const baseArgs = ['exec'];

  if (input.codexSessionId) {
    baseArgs.push('resume', '--json', '--skip-git-repo-check', input.codexSessionId);
  } else {
    if (input.ephemeral) {
      baseArgs.push('--ephemeral');
    }
    baseArgs.push(
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--cd',
      input.sessionKind === 'sidechat' ? os.tmpdir() : getWorkspaceRoot(),
    );
  }

  if (!isAutoModel(input.model)) {
    baseArgs.push('--model', input.model);
  }
  if (!isAutoReasoningEffort(input.reasoningEffort)) {
    baseArgs.push('-c', `model_reasoning_effort="${input.reasoningEffort}"`);
  }

  baseArgs.push(buildPrompt(input));
  return baseArgs;
}

function describeCodexSpawnError(error: Error): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM' || /access is denied|operation not permitted/i.test(error.message)) {
    const unavailableError = (message: string) => {
      const nextError = new Error(message) as NodeJS.ErrnoException;
      nextError.code = 'CODEX_CLI_UNAVAILABLE';
      return nextError;
    };
    if (process.platform === 'darwin') {
      return unavailableError(
        'Codex CLI 실행 권한을 확인하지 못했습니다. 공식 Codex 앱 또는 CLI를 다시 설치하고 PageDock에서 연결 상태를 새로고침해 주세요.',
      );
    }
    return unavailableError(
      'Codex CLI를 실행할 권한이 없습니다. WindowsApps에 포함된 실행 파일 대신 ' +
      'standalone Codex CLI를 설치하거나 CODEX_BIN에 실행 가능한 codex.exe 경로를 지정해 주세요.',
    );
  }
  return error;
}

/**
 * The Codex desktop app can expose an internal `codex.exe` through PATH, but
 * that binary is not a standalone CLI and Windows refuses to spawn it from a
 * different process. In that case the account-authenticated API transport is
 * a valid fallback. Other CLI failures (for example a real turn failure) must
 * still surface to the user instead of silently changing transports.
 */
export function isCodexCliUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  const message = error instanceof Error ? error.message : String(error);
  return (
    code === 'CODEX_CLI_UNAVAILABLE' ||
    code === 'ENOENT' ||
    code === 'EACCES' ||
    code === 'EPERM' ||
    /^spawn (?:EACCES|EPERM)\b/i.test(message) ||
    /^Could not find the Codex CLI executable\b/i.test(message)
  );
}

function collectCatalogRecords(payload: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is Record<string, unknown> => (
      typeof item === 'object' && item !== null
    ));
  }

  if (!payload || typeof payload !== 'object') return [];
  const record = payload as Record<string, unknown>;
  for (const key of ['models', 'data', 'catalog']) {
    if (Array.isArray(record[key])) {
      return collectCatalogRecords(record[key]);
    }
  }
  return [];
}

function parseCatalogModels(stdout: string): CodexCatalogModel[] {
  const payload = JSON.parse(stdout) as unknown;
  const models: CodexCatalogModel[] = [];
  const seen = new Set<string>();
  for (const record of collectCatalogRecords(payload)) {
    if (record.visibility === 'hide') continue;
    const id = [record.slug, record.id, record.model]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName = [record.display_name, record.displayName, record.name]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
    const defaultReasoningLevel = normalizeReasoningEffort(record.default_reasoning_level);
    const supportedReasoningLevels: Array<{ effort: ReasoningEffort; description?: string }> = [];
    if (Array.isArray(record.supported_reasoning_levels)) {
      for (const value of record.supported_reasoning_levels) {
        if (!value || typeof value !== 'object') continue;
        const level = value as Record<string, unknown>;
        const effort = normalizeReasoningEffort(level.effort);
        if (effort === 'auto') continue;
        supportedReasoningLevels.push({
          effort,
          description: typeof level.description === 'string' ? level.description : undefined,
        });
      }
    }
    models.push({
      id,
      owned_by: 'codex',
      created: 0,
      display_name: displayName || id,
      default_reasoning_level: defaultReasoningLevel === 'auto' ? undefined : defaultReasoningLevel,
      supported_reasoning_levels: supportedReasoningLevels,
    });
  }
  return models;
}

export async function listCodexModelsFromCli(): Promise<CodexCatalogModel[]> {
  const codexExecutable = await getResolvedCodexExecutable();
  return await new Promise<CodexCatalogModel[]>((resolve, reject) => {
    const child = spawn(
      codexExecutable.command,
      [...codexExecutable.argsPrefix, 'debug', 'models'],
      { stdio: ['ignore', 'pipe', 'pipe'], env: process.env },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => reject(describeCodexSpawnError(error)));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `codex debug models failed with exit code ${code}`));
        return;
      }
      try {
        resolve(parseCatalogModels(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function getCodexCliAuthStatus(): Promise<CodexCliAuthStatus> {
  const codexExecutable = await getResolvedCodexExecutable();
  return await new Promise<CodexCliAuthStatus>((resolve, reject) => {
    const child = spawn(
      codexExecutable.command,
      [...codexExecutable.argsPrefix, 'login', 'status'],
      { stdio: ['ignore', 'pipe', 'pipe'], env: process.env },
    );
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('error', (error) => reject(describeCodexSpawnError(error)));
    child.on('close', (code) => {
      if (code !== 0) {
        resolve({ authenticated: false });
        return;
      }
      const normalized = output.trim().toLowerCase();
      const authMethod = normalized.includes('api key')
        ? 'API key'
        : normalized.includes('chatgpt')
          ? 'ChatGPT'
          : 'Codex CLI';
      resolve({ authenticated: true, authMethod });
    });
  });
}

function truncateForEvent(value: string, maxLength = 600): string {
  const text = value.trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function shouldIgnoreStatusMessage(message: string): boolean {
  return (
    message.includes('Under-development features enabled:') ||
    message.includes('failed to open state db') ||
    message.includes('failed to initialize state runtime') ||
    message.includes('Failed to delete shell snapshot')
  );
}

function collectAssistantText(event: ParsedEvent): string[] {
  if (event.item?.type !== 'agent_message') return [];

  const parts: string[] = [];
  if (typeof event.item.text === 'string' && event.item.text.length > 0) {
    parts.push(event.item.text);
  }

  for (const part of event.item.content ?? []) {
    if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
      parts.push(part.text);
    }
  }

  return parts;
}

function emitParsedEvent(
  event: ParsedEvent,
  emit: ((event: CodexTurnEvent) => void) | undefined,
  completedAgentMessageIds: Set<string>,
): void {
  if (!emit) return;

  const eventType = event.type || event.event;
  if (!eventType) return;

  if (eventType === 'thread.started') {
    emit({ type: 'status', message: 'Connected to Codex session.' });
    return;
  }

  if (eventType === 'turn.started') {
    emit({ type: 'status', message: 'Thinking...' });
    return;
  }

  if (eventType === 'error' && event.message && !shouldIgnoreStatusMessage(event.message)) {
    emit({ type: 'status', message: event.message });
    return;
  }

  if (event.item?.type === 'error' && event.item.message && !shouldIgnoreStatusMessage(event.item.message)) {
    emit({ type: 'status', message: event.item.message });
    return;
  }

  if (event.item?.type === 'command_execution') {
    if (eventType === 'item.started' && event.item.command) {
      emit({
        type: 'tool_use',
        name: 'shell',
        input: event.item.command,
      });
      return;
    }

    if (eventType === 'item.completed') {
      emit({
        type: 'tool_result',
        name: 'shell',
        input: event.item.command,
        output: event.item.aggregated_output ? truncateForEvent(event.item.aggregated_output) : undefined,
        exitCode: event.item.exit_code ?? null,
      });
      return;
    }
  }

  const itemId = event.item?.id;
  if (eventType === 'item.delta') {
    const assistantTexts = collectAssistantText(event);
    for (const text of assistantTexts) {
      emit({ type: 'assistant_delta', text });
    }
    if (itemId) {
      completedAgentMessageIds.add(itemId);
    }
    return;
  }

  if (eventType === 'item.completed' && event.item?.type === 'agent_message') {
    if (itemId && completedAgentMessageIds.has(itemId)) {
      return;
    }

    const assistantTexts = collectAssistantText(event);
    for (const text of assistantTexts) {
      emit({ type: 'assistant_delta', text });
    }
  }
}

export async function runCodexTurn(input: RunTurnInput, options: RunTurnOptions = {}): Promise<ExecResult> {
  const codexExecutable = await getResolvedCodexExecutable();
  const args = createCodexArgs(input);

  return new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(codexExecutable.command, [...codexExecutable.argsPrefix, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    let stdoutBuffer = '';
    const completedAgentMessageIds = new Set<string>();

    const handleStdoutLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      try {
        const event = JSON.parse(trimmed) as ParsedEvent;
        emitParsedEvent(event, options.onEvent, completedAgentMessageIds);
      } catch {
        // Ignore non-JSON lines in stdout.
      }
    };

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      stdoutBuffer += text;

      let newlineIndex = stdoutBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = stdoutBuffer.slice(0, newlineIndex);
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        handleStdoutLine(line);
        newlineIndex = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      reject(describeCodexSpawnError(error));
    });

    child.on('close', (code) => {
      if (stdoutBuffer.trim()) {
        handleStdoutLine(stdoutBuffer);
      }

      const events = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as ParsedEvent];
          } catch {
            return [];
          }
        });

      const threadStarted = events.find((event) => event.type === 'thread.started');
      const codexSessionId = threadStarted?.thread_id || input.codexSessionId;

      const agentMessages = events
        .filter((event) => event.type === 'item.completed' && event.item?.type === 'agent_message')
        .map((event) => event.item?.text || '')
        .filter((text) => text.length > 0);

      const errorMessages = events
        .filter((event) => event.type === 'item.completed' && event.item?.type === 'error')
        .map((event) => event.item?.message || '')
        .filter((text) => text.length > 0);

      const content = agentMessages.join('\n\n').trim();

      if (code !== 0) {
        const detail = [content, ...errorMessages, stderr.trim()].filter(Boolean).join('\n');
        reject(new Error(detail || `codex exec failed with exit code ${code}`));
        return;
      }

      if (!codexSessionId) {
        reject(new Error('Codex did not return a session id'));
        return;
      }

      if (!content) {
        const detail = errorMessages.join('\n') || stderr.trim() || 'Codex returned no assistant message';
        reject(new Error(detail));
        return;
      }

      resolve({
        codexSessionId,
        content,
      });
    });
  });
}

export async function runCodexStructured<T>(
  input: StructuredCodexInput,
  options: StructuredCodexOptions = {},
): Promise<T> {
  const abortError = () => {
    if (options.signal?.reason instanceof Error && options.signal.reason.name === 'TimeoutError') return options.signal.reason;
    return Object.assign(new Error('사용자가 AI 정리를 취소했습니다.'), { name: 'AbortError' });
  };
  if (options.signal?.aborted) throw abortError();
  const codexExecutable = await getResolvedCodexExecutable();
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'pagedock-codex-'));
  const schemaPath = path.join(temporaryDirectory, `${randomUUID()}.schema.json`);
  const outputPath = path.join(temporaryDirectory, `${randomUUID()}.result.json`);
  await fs.writeFile(schemaPath, JSON.stringify(input.schema), 'utf8');
  const args = [
    ...codexExecutable.argsPrefix,
    '--ask-for-approval',
    'never',
    'exec',
    '--json',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--cd',
    getWorkspaceRoot(),
    '--output-schema',
    schemaPath,
    '--output-last-message',
    outputPath,
  ];
  if (input.model && !isAutoModel(input.model)) args.push('--model', input.model);
  if (input.reasoningEffort && !isAutoReasoningEffort(input.reasoningEffort)) {
    args.push('-c', `model_reasoning_effort="${input.reasoningEffort}"`);
  }
  if (input.imagePaths?.length) args.push('--image', ...input.imagePaths);
  args.push('--', '-');
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(codexExecutable.command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env,
        windowsHide: true,
      });
      let outputTail = '';
      let diagnosticsTail = '';
      let stopError: Error | null = null;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', abort);
        if (timer) clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const stop = (error: Error) => {
        if (settled || stopError) return;
        stopError = error;
        if (!child.kill()) finish(error);
      };
      const abort = () => stop(abortError());
      const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 0;
      const timer = timeoutMs > 0 ? setTimeout(() => {
        const error = new Error(`AI 정리가 ${Math.ceil(timeoutMs / 60_000)}분 제한시간을 넘겨 중지되었습니다.`);
        error.name = 'TimeoutError';
        stop(error);
      }, timeoutMs) : null;
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { outputTail = (outputTail + chunk).slice(-65_536); });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { diagnosticsTail = (diagnosticsTail + chunk).slice(-8_192); });
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') stop(new Error('Codex에 요청을 전달하지 못했습니다.'));
      });
      child.on('error', (error) => finish(stopError ?? describeCodexSpawnError(error)));
      child.on('close', (code) => {
        if (stopError) finish(stopError);
        else if (code === 0) finish();
        else {
          const diagnostics = outputTail.split('\n').flatMap((line) => {
            try {
              const event = JSON.parse(line) as ParsedEvent;
              if (event.type === 'turn.failed') return [event.error?.message ?? ''];
              if (event.type === 'error') return [event.message ?? ''];
              if (event.type === 'item.completed' && event.item?.type === 'error') return [event.item.message ?? ''];
            } catch { /* Ignore incomplete or non-event lines. */ }
            return [];
          });
          diagnostics.push(...diagnosticsTail.split('\n').filter((line) => /^\s*error:/i.test(line)));
          const unsupported = diagnostics.map((line) => /['"]([\w.-]+)['"] model is not supported when using Codex with a ChatGPT account/i.exec(line)?.[1]).find(Boolean);
          const missing = input.model && diagnostics.some((line) => /\bmodel_not_found\b|\bmodel_not_supported\b/i.test(line)) ? input.model : undefined;
          const model = unsupported ?? missing;
          finish(model ? new CodexModelUnavailableError(model) : new Error(`Codex 정리 요청이 실패했습니다. 다시 시도해 주세요. (종료 코드 ${code ?? '없음'})`));
        }
      });
      if (!stopError) child.stdin.end(input.prompt, 'utf8');
    });
    try {
      return JSON.parse(await fs.readFile(outputPath, 'utf8')) as T;
    } catch {
      throw new Error('Codex가 정리 결과를 반환하지 못했습니다. 다시 시도해 주세요.');
    }
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}
