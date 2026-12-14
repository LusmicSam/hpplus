// One chat turn through the user's own Claude Code login: `claude -p` in stream-json mode.
// No tools, no MCP servers, no settings/CLAUDE.md, run from an empty folder: the model sees only
// the kit's system prompt and the conversation. Foundry/Bedrock/Vertex/API-key variables are
// removed from the child's environment so it always uses the logged-in session (OAuth).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export interface TurnOptions {
  prompt: string;
  system: string;
  model: string;
  effort?: string;
  /** Claude Code session id of the conversation so far. */
  resume?: string;
  /** MCP tools for this turn (the library search): config file + the tool names allowed. Built-in tools stay off. */
  mcp?: { config: string; tools: string[] };
  signal?: AbortSignal;
}

export interface TurnEvents {
  onInit?(e: { sessionId: string; model: string; apiKeySource: string }): void;
  onText?(delta: string): void;
  onThinking?(delta: string): void;
  /** A new message after a tool call: what was written before it (e.g. "let me look that up") is not the page. */
  onRestart?(): void;
}

export interface TurnResult {
  sessionId: string;
  isError: boolean;
  text: string;
  durationMs: number;
  costUsd: number | null;
  usage: { input: number; cacheWrite: number; cacheRead: number; output: number; thinking: number };
  model: string;
  apiKeySource: string;
  /** Model requests in the turn (1 + one per round of tool calls). */
  turns: number;
  /** Tool calls the model made. */
  toolCalls: number;
}

/** Variables that would route the child away from the user's Claude login. */
const STRIP = /^(ANTHROPIC_.*|CLAUDE_CODE_USE_(FOUNDRY|BEDROCK|VERTEX)|CLAUDE_CODE_SKIP_.*_AUTH|AWS_BEARER_TOKEN_BEDROCK|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/;

export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!STRIP.test(k)) out[k] = v;
  return out;
}

export function claudeArgs(o: TurnOptions): string[] {
  return [
    '-p',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--model', o.model,
    '--system-prompt', o.system,
    ...(o.effort ? ['--effort', o.effort] : []),
    ...(o.resume ? ['--resume', o.resume] : []),
    ...(o.mcp ? ['--mcp-config', o.mcp.config, '--allowedTools', ...o.mcp.tools] : []),
  ];
}

/** Sessions must resume from the same folder; keep it empty and outside any project. */
export const CHAT_CWD = join(tmpdir(), 'hp-chat-cwd');

export function runTurn(o: TurnOptions, ev: TurnEvents = {}, bin = process.env.HPCHAT_CLAUDE_BIN || 'claude'): Promise<TurnResult> {
  mkdirSync(CHAT_CWD, { recursive: true });
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new Error('stopped')); // stopped before it began (e.g. while picking)
    const child = spawn(bin, claudeArgs(o), { cwd: CHAT_CWD, env: cleanEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    let text = '';
    let sawDelta = false;
    let afterTool = false;
    let toolCalls = 0;
    let init = { sessionId: '', model: o.model, apiKeySource: '' };
    let result: TurnResult | null = null;
    const abort = () => child.kill('SIGTERM');
    o.signal?.addEventListener('abort', abort, { once: true });
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    child.on('error', (e) => reject(new Error(`could not start ${bin}: ${e.message}`)));
    createInterface({ input: child.stdout }).on('line', (line) => {
      let e: Record<string, any>;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.type === 'system' && e.subtype === 'init') {
        init = { sessionId: e.session_id, model: e.model, apiKeySource: e.apiKeySource ?? '' };
        ev.onInit?.(init);
      } else if (e.type === 'stream_event' && e.event?.type === 'content_block_delta') {
        const d = e.event.delta;
        if (d?.type === 'text_delta') {
          sawDelta = true;
          text += d.text;
          ev.onText?.(d.text);
        } else if (d?.type === 'thinking_delta') ev.onThinking?.(d.thinking ?? '');
      } else if (e.type === 'stream_event' && e.event?.type === 'content_block_start' && e.event.content_block?.type === 'thinking') {
        ev.onThinking?.('');
      } else if (e.type === 'stream_event' && e.event?.type === 'content_block_start' && e.event.content_block?.type === 'tool_use') {
        afterTool = true;
        toolCalls++;
      } else if (e.type === 'stream_event' && e.event?.type === 'message_start' && afterTool) {
        // the page is the message after the tool results; anything said before the call is not part of it
        afterTool = false;
        text = '';
        ev.onRestart?.();
      } else if (e.type === 'assistant' && !sawDelta) {
        // no partial messages came through: take the whole message
        for (const b of e.message?.content ?? []) if (b.type === 'text') {
          text += b.text;
          ev.onText?.(b.text);
        }
      } else if (e.type === 'result') {
        const u = e.usage ?? {};
        result = {
          sessionId: e.session_id ?? init.sessionId,
          isError: !!e.is_error,
          text: text || (typeof e.result === 'string' ? e.result : ''),
          durationMs: e.duration_ms ?? 0,
          costUsd: typeof e.total_cost_usd === 'number' ? e.total_cost_usd : null,
          usage: {
            input: u.input_tokens ?? 0,
            cacheWrite: u.cache_creation_input_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            thinking: u.output_tokens_details?.thinking_tokens ?? 0,
          },
          model: init.model,
          apiKeySource: init.apiKeySource,
          turns: e.num_turns ?? 1,
          toolCalls,
        };
        if (result.isError && !result.text) result.text = String(e.result ?? e.subtype ?? 'error');
      }
    });
    child.on('close', (code, sig) => {
      o.signal?.removeEventListener('abort', abort);
      if (result) resolve(result);
      else if (o.signal?.aborted) reject(new Error('stopped'));
      else reject(new Error(`claude exited ${sig ?? code} without a result${stderr.trim() ? `: ${stderr.trim().slice(-600)}` : ''}`));
    });
    child.stdin.end(o.prompt);
  });
}
