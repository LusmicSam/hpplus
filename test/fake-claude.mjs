#!/usr/bin/env node
// Stands in for `claude -p --output-format stream-json --include-partial-messages --verbose` in tests.
// FAKE_REPLY_FILE = reply text, FAKE_ARGS_FILE = where to record argv/env/stdin, FAKE_FAIL = exit without a result,
// FAKE_DELAY_MS = pause between text chunks, FAKE_TOOL = say a sentence and call a tool before the page,
// FAKE_PLAIN_REPLY_FILE = reply for a plain-HTML system prompt (compare mode).
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  if (process.env.FAKE_ARGS_FILE)
    appendFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ args, input, apiKey: 'ANTHROPIC_API_KEY' in process.env, foundry: 'CLAUDE_CODE_USE_FOUNDRY' in process.env, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\n');
  const sid = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'fake-session-1';
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-fake-1-0', apiKeySource: 'ANTHROPIC_API_KEY' in process.env ? 'ANTHROPIC_API_KEY' : 'none', tools: [] });
  if (process.env.FAKE_FAIL) {
    process.stderr.write('fake failure');
    process.exit(3);
  }
  // FAKE_PLAIN_REPLY_FILE answers the plain-HTML side of compare mode (its system prompt asks for HTML)
  const system = args[args.indexOf('--system-prompt') + 1] ?? '';
  const plain = process.env.FAKE_PLAIN_REPLY_FILE && /you reply with the page (as one HTML document|written as plain HTML)/.test(system);
  const reply = plain ? readFileSync(process.env.FAKE_PLAIN_REPLY_FILE, 'utf8') : process.env.FAKE_REPLY_FILE ? readFileSync(process.env.FAKE_REPLY_FILE, 'utf8') : '@say ok\n@title T\np hi\n';
  const delay = Number(process.env.FAKE_DELAY_MS ?? 2);
  out({ type: 'stream_event', event: { type: 'message_start' } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'planning the page' } } });
  if (process.env.FAKE_TOOL) {
    // FAKE_TOOL: a sentence, a tool call, then the page in the next message (how a real lookup arrives)
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me look up the components first.\n' } } });
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'mcp__hpplus__show_component' } } });
    out({ type: 'stream_event', event: { type: 'message_start' } });
  }
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text' } } });
  for (let i = 0; i < reply.length; i += 37) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: reply.slice(i, i + 37) } } });
    await new Promise((r) => setTimeout(r, delay));
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
  out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 123, total_cost_usd: args.includes('--resume') ? 0.0246 : 0.0123, /* like the real CLI: a resumed session reports its running total */ session_id: sid, result: reply, num_turns: process.env.FAKE_TOOL ? 2 : 1, usage: { input_tokens: 5, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 420, output_tokens_details: { thinking_tokens: 7 } } });
});
