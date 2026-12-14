// The library's search as an MCP tool (stdio, JSON-RPC 2.0, one message per line), so a model looks components up
// instead of getting all of them in its instructions.
//   node dist/hpplus-mcp.js [--kit web]      tools: find_components, show_component
import { createInterface } from 'node:readline';
import { find, line, show } from './catalog.js';

const kitArg = process.argv.indexOf('--kit');
const KIT = kitArg > 0 ? process.argv[kitArg + 1] : undefined;
const TOOLS = [
  {
    name: 'find_components',
    description: `Search the hp+ library for widgets and components${KIT ? ` of the ${KIT} kit` : ''} by what you need ("pricing plans", "org chart", "customer quote"). Returns one line each: how to write it and what it is.`,
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'what you need, in words' } }, required: ['query'] },
  },
  {
    name: 'show_component',
    description: 'One widget or component in full: how to write it (arguments in order), what it is, and an example. Look up several names in one call by separating them with commas.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'its name, e.g. pricing-tier, Bars; or several: hero, faq, Table' } }, required: ['name'] },
  },
];

const send = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
const text = (t: string) => ({ content: [{ type: 'text', text: t }] });

createInterface({ input: process.stdin }).on('line', (raw) => {
  let m: { id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, string>; protocolVersion?: string } };
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  const reply = (result: unknown) => send({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'hpplus', version: '1.0.0' } });
  else if (m.method === 'tools/list') reply({ tools: TOOLS });
  else if (m.method === 'tools/call') {
    const a = m.params?.arguments ?? {};
    if (m.params?.name === 'find_components') {
      const hits = find(String(a.query ?? ''), KIT);
      reply(text(hits.length ? hits.map(line).join('\n') : 'Nothing found: try other words.'));
    } else if (m.params?.name === 'show_component') {
      reply(text(String(a.name ?? '').split(',').map((n) => n.trim()).filter(Boolean).map((n) => show(n, KIT)).join('\n\n')));
    } else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unknown tool ${m.params?.name}` } });
  } else if (m.id !== undefined) reply({});
});
