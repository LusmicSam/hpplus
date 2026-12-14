// The library's search tool for a chat turn: the MCP server (src/mcp.ts) bundled once with everything it needs
// built in (it starts in ~50 ms, every turn), plus one --mcp-config file per kit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { libDefines } from '../defines.js';
import { CHAT_CWD } from './claude.js';

export interface SearchTool {
  config: string;
  tools: string[];
}
const TOOLS = ['mcp__hpplus__find_components', 'mcp__hpplus__show_component'];
let bundled: Promise<string> | undefined;

/** The next turn bundles the search server again (a component file changed: the bundle carries the components). */
export function rebuildSearchTool(): void {
  bundled = undefined;
}

export async function searchTool(kit: string): Promise<SearchTool> {
  mkdirSync(CHAT_CWD, { recursive: true });
  bundled ??= (async () => {
    const out = join(CHAT_CWD, 'hpplus-mcp.cjs');
    await build({ entryPoints: [new URL('../mcp.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', target: 'node18', outfile: out, define: libDefines(), logLevel: 'error' });
    return out;
  })();
  const server = await bundled;
  const config = join(CHAT_CWD, `hpplus-mcp-${kit}.json`);
  writeFileSync(config, JSON.stringify({ mcpServers: { hpplus: { command: process.execPath, args: [server, '--kit', kit] } } }));
  return { config, tools: TOOLS };
}
