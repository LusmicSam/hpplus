// Builds the two standalone scripts in dist/ and checks them:
//   dist/hpplus.cjs      the CLI (render, follow-up edits, library search, component picker)
//   dist/hpplus-mcp.cjs  the library search as an MCP server (stdio)
// Each is one file with everything inside (components, widget examples, React's production build), so it runs with
// plain `node` and no node_modules. Then every example is rendered with the built CLI, normally and with code
// generation from strings switched off, and the two outputs must be identical and match the source CLI.
//   npm run build
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { libDefines } from '../src/defines.js';

const ROOT = new URL('..', import.meta.url).pathname;
const DIST = join(ROOT, 'dist');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };

// the widget layer grew from OpenUI's code (MIT): its notice travels inside each script (a comment esbuild keeps)
const openui = readFileSync(join(ROOT, 'src', 'ui', 'LICENSE-OpenUI.txt'), 'utf8').trim();
if (openui.includes('*/')) throw new Error('the OpenUI notice cannot go in a comment');
const banner = (what: string) =>
  `#!/usr/bin/env node\n/*! hpplus ${pkg.version} ${what} · MIT · https://github.com/LusmicSam/hpplus\n` +
  `The widget layer is grown from OpenUI's code (thesysdev/openui), used under this licence:\n\n${openui}\n*/`;

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
for (const [entry, out, what] of [
  ['src/cli.ts', 'hpplus.cjs', 'CLI'],
  ['src/mcp.ts', 'hpplus-mcp.cjs', 'MCP search server'],
] as const) {
  await build({
    entryPoints: [join(ROOT, entry)], bundle: true, platform: 'node', format: 'cjs', target: 'node20',
    outfile: join(DIST, out), legalComments: 'eof', logLevel: 'error', banner: { js: banner(what) }, define: libDefines(),
  });
  chmodSync(join(DIST, out), 0o755);
}
const cli = join(DIST, 'hpplus.cjs');
const code = readFileSync(cli, 'utf8');
if (/\beval\(|new Function|[^\w.]Function\(/.test(code)) throw new Error('hpplus.cjs builds code from text');
if (/development\.js/.test(code)) throw new Error('hpplus.cjs bundles React development builds');
if (!code.includes('Copyright (c) 2011-2024 Thesys Inc.')) throw new Error('hpplus.cjs lost the OpenUI notice');
console.log(`dist/hpplus.cjs ${Math.round(code.length / 1024)} KB, dist/hpplus-mcp.cjs ${Math.round(readFileSync(join(DIST, 'hpplus-mcp.cjs')).length / 1024)} KB`);

// every example: built CLI = source CLI, and the same with eval switched off
const tmp = mkdtempSync(join(tmpdir(), 'hpplus-build-'));
const run = (args: string[]) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
const examples = readdirSync(join(ROOT, 'examples')).filter((f) => f.endsWith('.hpx') && !f.endsWith('-edit.hpx'));
for (const f of examples) {
  const outs = [
    [cli],
    ['--disallow-code-generation-from-strings', cli],
    ['--import', 'tsx', join(ROOT, 'src', 'cli.ts')],
  ].map((pre, k) => {
    const out = join(tmp, `${f}.${k}.html`);
    const p = run([...pre, join('examples', f), '--out', out]);
    if (p.status !== 0) throw new Error(`${f} (${pre.join(' ')}): exit ${p.status}\n${p.stdout}${p.stderr}`);
    return readFileSync(out, 'utf8');
  });
  if (outs[0] !== outs[1]) throw new Error(`${f}: the page differs with eval switched off`);
  if (outs[0] !== outs[2]) throw new Error(`${f}: the built CLI and the source CLI disagree`);
  console.log(`  ${f}: clean, same page built/source/eval-off (${Math.round(outs[0].length / 1024)} KB)`);
}

// the MCP server answers tools/list, a search and a lookup
{
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_components', arguments: { query: 'pricing plans' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'show_component', arguments: { name: 'pricing-tier' } } },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n';
  const p = spawnSync(process.execPath, [join(DIST, 'hpplus-mcp.cjs')], { input: lines, encoding: 'utf8', timeout: 20000 });
  const res = p.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }> } });
  const tools = res.find((r) => r.id === 2)?.result?.tools?.map((t) => t.name).join(',');
  const found = res.find((r) => r.id === 3)?.result?.content?.[0]?.text ?? '';
  const shown = res.find((r) => r.id === 4)?.result?.content?.[0]?.text ?? '';
  if (tools !== 'find_components,show_component' || !found.includes('pricing-tier') || !shown.startsWith('Component pricing-tier')) {
    throw new Error(`hpplus-mcp.cjs smoke failed: ${p.stdout}${p.stderr}`.slice(0, 600));
  }
  console.log('  hpplus-mcp.cjs: tools/list + find + show ok');
}
rmSync(tmp, { recursive: true, force: true });
