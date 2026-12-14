// The hp+ library: components written in hp+, the catalogue a model searches instead of reading everything, the MCP
// search tool, the component picker, the chat's handling of a turn that looks things up first, and follow-up edits.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { components, find, names, parseComponent, show, withComponents } from '../src/catalog.js';
import { claudeArgs, runTurn } from '../src/chat/claude.js';
import { getKit } from '../src/chat/kits.js';
import { renderReply } from '../src/chat/reply.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const FAKE = join(HERE, 'fake-claude.mjs');
const web = getKit('web');

describe('components written in hp+', () => {
  it('every component parses, has an example, and its example renders clean in the web kit', () => {
    expect(components().length).toBeGreaterThan(8);
    expect(new Set(components().map((c) => c.kit))).toEqual(new Set(['web']));
    for (const c of components()) {
      // a block component is called on its own line (+name, arguments optional); an inline one inside text ({{name}})
      expect(c.use, c.name).toMatch(c.inline ? new RegExp(`\\{\\{${c.name}[ }]`) : new RegExp(`^\\+${c.name}( |$)`));
      expect(c.about.length, c.name).toBeGreaterThan(10);
      const r = renderReply(`@title T\nsection#s\n .wrap\n  ${c.use}\n`, web, true);
      expect(r.problems, c.name).toEqual([]);
      if (c.inline) expect(r.html, c.name).toMatch(/<svg class="ic"/);
    }
  });

  it('the page calls, the library defines: after the last line, with its CSS; a page\'s own macro wins', () => {
    const r = withComponents('section#s\n +faq Q?|A.\n +faq Q2?|A2.', 'web');
    expect(r.used).toEqual(['faq']);
    expect(r.doc.split('\n').slice(0, 3)).toEqual(['section#s', ' +faq Q?|A.', ' +faq Q2?|A2.']);
    expect(r.doc).toContain('@macro faq');
    expect(r.css).toContain('.faq');
    expect(withComponents('@macro faq\np mine $1\n@end\nsection\n +faq x', 'web').used).toEqual([]);
    expect(withComponents('section\n +faq x', 'print').used).toEqual([]); // a kit with no such component
    expect(withComponents('section\n p no calls', 'web')).toEqual({ doc: 'section\n p no calls', css: '', used: [] });
    const page = renderReply('@title T\nsection#s\n .wrap\n  +faq Can I cancel?|Yes.\n  p **broken', web, true);
    expect(page.html).toContain('<details class="faq">');
    expect(page.problems.join()).toContain('line 5: ** opened'); // lines stay the model's
  });

  it('icons are used inside text, shapes on their own line; both come from the library', () => {
    const r = renderReply('@title T\nsection#s\n .wrap\n  +wave-divider var(--surface)\n  ul.checks\n   +check-item Unlimited projects\n  p {{icon-shield}} Bank-grade security\n  +orbit-art\n', web, true);
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<svg class="wave"');
    expect(r.html).toMatch(/<li><svg class="ic"[^>]*><path d="M4 12l5 5L20 6"\/><\/svg> Unlimited projects<\/li>/); // a component using an icon
    expect(r.html).toMatch(/<p><svg class="ic"[\s\S]*?<\/svg> Bank-grade security<\/p>/);
    expect(r.html).toContain('<svg class="orbit"');
    expect(find('security shield icon', 'web')[0].name).toBe('icon-shield');
  });

  it('a component file without its parts is refused with the reason', () => {
    expect(() => parseComponent('@about x\n@macro y\n@end', 'web')).toThrow(/@component/);
    expect(() => parseComponent('@component y\n@about x', 'web')).toThrow(/@macro y/);
    const c = parseComponent('@component tag\n@about A small tag.\n@args text\n@use +tag New\n@css\n.tg{color:red}\n@end\n@macro tag\nspan.tg $1\n@end\n', 'web');
    expect(c).toMatchObject({ name: 'tag', args: ['text'], css: '.tg{color:red}', macro: ['@macro tag', 'span.tg $1', '@end'], inline: false });
  });
});

describe('the catalogue: search instead of reading everything', () => {
  it('finds by need, shows one in full, suggests close names, lists names only', () => {
    expect(find('pricing plans', 'web')[0].name).toBe('pricing-tier');
    expect(find('customer quote', 'web')[0].name).toBe('testimonial');
    expect(find('org chart structure', 'web').map((e) => e.name)).toContain('Diagram');
    expect(find('zzqx', 'web')).toEqual([]);
    const bars = show('Bars', 'web');
    expect(bars).toContain('Write: Bars title|unit|keys|horizontal');
    expect(bars).toContain('Example:\nBars Installs by month|units');
    expect(show('+pricing-tier', 'web')).toContain('Built in: call it, never define it.');
    expect(show('pricing', 'web')).toMatch(/No widget or component named "pricing".*pricing-tier/);
    expect(names('web').widgets).toEqual(['Kpis', 'Bars', 'Line', 'Donut', 'Table', 'Diagram', 'Callout', 'Steps']);
    expect(names('web').components).toContain('hero');
  });

  it('the chat\'s web prompt lists no components and no widget descriptions', () => {
    expect(web.system).toContain('each request comes with the entries picked for it');
    for (const c of components()) expect(web.system, c.name).not.toContain(`+${c.name}`); // no list: it grows with the library
    expect(web.system).not.toContain('Kpis — KPI tiles'); // descriptions come from show_component
    expect(web.search).toBe(true);
  });
});

describe('the search tool (MCP, stdio)', () => {
  it('answers initialize, lists both tools, finds and shows (several names at once), refuses an unknown tool', async () => {
    const p = spawn(process.execPath, ['--import', 'tsx', 'src/mcp.ts', '--kit', 'web'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    const msgs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_components', arguments: { query: 'pricing plans' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'show_component', arguments: { name: 'faq, Bars' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'drop_tables', arguments: {} } },
    ];
    for (const m of msgs) p.stdin.write(`${JSON.stringify(m)}\n`);
    for (let i = 0; i < 150 && out.split('\n').filter(Boolean).length < msgs.length; i++) await new Promise((r) => setTimeout(r, 100));
    p.kill();
    const res = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(res.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(res[0].result.serverInfo.name).toBe('hpplus');
    expect(res[1].result.tools.map((t: { name: string }) => t.name)).toEqual(['find_components', 'show_component']);
    expect(res[1].result.tools[0].description).toContain('of the web kit');
    expect(res[2].result.content[0].text).toMatch(/^\+pricing-tier /);
    expect(res[3].result.content[0].text).toContain('Component faq');
    expect(res[3].result.content[0].text).toContain('Widget Bars');
    expect(res[4].error).toMatchObject({ code: -32601, message: 'unknown tool drop_tables' });
  }, 20000);

  it('a turn gets the tool through --mcp-config and --allowedTools, built-in tools still off', () => {
    const a = claudeArgs({ prompt: 'x', system: 's', model: 'opus', mcp: { config: '/tmp/c.json', tools: ['mcp__hpplus__find_components'] } });
    expect(a.slice(a.indexOf('--mcp-config'), a.indexOf('--mcp-config') + 4)).toEqual(['--mcp-config', '/tmp/c.json', '--allowedTools', 'mcp__hpplus__find_components']);
    expect(a[a.indexOf('--tools') + 1]).toBe('');
    expect(a).toContain('--strict-mcp-config');
  });

  it('the picker keeps only names the library has, and the page model gets their full entries', async () => {
    const { pickEntries, withPicked } = await import('../src/chat/router.js');
    const dir = mkdtempSync(join(tmpdir(), 'hp-pick-'));
    writeFileSync(join(dir, 'pick.txt'), '+faq, Kpis, `testimonial`, Nonsense\n');
    process.env.FAKE_REPLY_FILE = join(dir, 'pick.txt');
    process.env.FAKE_ARGS_FILE = join(dir, 'args.jsonl');
    try {
      const p = await pickEntries('an FAQ with customer quotes and some numbers', 'web', FAKE);
      expect(p.names).toEqual(['faq', 'Kpis', 'testimonial']);
      // the chat sends exactly what the CLI's --pick prints (one picker, src/pick.ts)
      const { PICK_SYSTEM, pickPrompt } = await import('../src/pick.js');
      const call = JSON.parse(readFileSync(join(dir, 'args.jsonl'), 'utf8').trim().split('\n').pop()!);
      expect(call.input).toBe(pickPrompt('an FAQ with customer quotes and some numbers', 'web'));
      expect(call.args[call.args.indexOf('--system-prompt') + 1]).toBe(PICK_SYSTEM);
      expect(call.args[call.args.indexOf('--model') + 1]).toBe('haiku');
      const asked = withPicked('make a page', p);
      expect(asked).toContain('Component faq (web)');
      expect(asked).toContain('Widget Kpis (web)');
      expect(withPicked('x', { ...p, names: [] })).toBe('x');
    } finally {
      delete process.env.FAKE_ARGS_FILE;
      delete process.env.FAKE_REPLY_FILE;
    }
  });

  it('picked names: + / backticks / stars ignored, unknown words dropped, no repeats, at most 8, in order', async () => {
    const { pickedNames, PICK_MAX } = await import('../src/pick.js');
    expect(pickedNames('**hero**, `faq`, +faq, Bars., nope\n-Kpis', 'web')).toEqual(['hero', 'faq', 'Bars', 'Kpis']);
    const all = names('web');
    expect(pickedNames([...all.widgets, ...all.components].join(', '), 'web')).toHaveLength(PICK_MAX);
  });

  // was a bug: the line was trimmed before "-" was stripped, so "- Kpis" kept a leading space and matched nothing
  it('a reply written as a "- name" bullet list is read too', async () => {
    const { pickedNames } = await import('../src/pick.js');
    expect(pickedNames('- Kpis\n- faq', 'web')).toEqual(['Kpis', 'faq']);
  });

  it('what the model says before a lookup never becomes part of the page', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hp-tool-'));
    writeFileSync(join(dir, 'reply.hpx'), '@title T\nsection#s\n p The page\n');
    Object.assign(process.env, { FAKE_REPLY_FILE: join(dir, 'reply.hpx'), FAKE_TOOL: '1' });
    let restarts = 0;
    try {
      const r = await runTurn({ prompt: 'x', system: 's', model: 'opus' }, { onRestart: () => restarts++ }, FAKE);
      expect(r.text).toBe('@title T\nsection#s\n p The page\n');
      expect(r.toolCalls).toBe(1);
      expect(r.turns).toBe(2);
      expect(restarts).toBe(1);
    } finally {
      delete process.env.FAKE_TOOL;
      delete process.env.FAKE_REPLY_FILE;
    }
  });
});

describe('words that are not the page stay out of the page', () => {
  it('narration and tool calls typed as text before the page go to the chat, the page starts at the first hp+ line', async () => {
    const { splitReply, looksLikeHp } = await import('../src/chat/reply.js');
    const reply = "I'll start by reading the brief.\n<invoke name=\"Bash\">\n<parameter name=\"command\">cat /work/art/brief.md</parameter>\n</invoke>\nls -la /work\n@title T\nsection#s\n p Real page\n";
    const r = splitReply(reply, new Set(['Kpis']));
    expect(r.doc).toBe('@title T\nsection#s\n p Real page\n');
    expect(r.say).toContain("I'll start by reading the brief.");
    expect(r.offset).toBe(5); // problem lines still count from the top of the reply
    expect(looksLikeHp('<table class="x">')).toBe(true);
    expect(looksLikeHp('a quick note')).toBe(true); // a real tag first: page (rare in prose)
    expect(looksLikeHp('The brief says')).toBe(false);
    expect(looksLikeHp('Kpis', new Set(['Kpis']))).toBe(true);
  });

  it('a tag that is not HTML inside a page is reported and shown as text, not passed as markup', () => {
    const r = renderReply('@title T\nsection#s\n <invoke name="Bash">\n p ok', web, true);
    expect(r.problems.join()).toContain('<invoke> is not an HTML element');
    expect(r.html).toContain('<p>&lt;invoke name="Bash"&gt;</p>');
  });
});

describe('follow-ups edit lines, like Claude Code', () => {
  const prevPage = '@title T\nsection#s\n .wrap\n  h2 Plans\n  p Pro costs $29\n  p Basic is free\nfooter#end\n p © 2026';
  const edit = (reply: string, final = true) => renderReply(reply, web, final, prevPage);

  it('replaces, deletes, inserts next to an anchor, keeps context lines, adds @css; the rest stays', () => {
    const r = edit('@edit\n-  p Pro costs $29\n+  p Pro costs $39\n@end\n@edit\n-  p Basic is free\n@end\n@edit\n- p © 2026\n+ p © 2026\n+ p Made in Lisbon\n@end\n@css\nh2{color:red}\n@end');
    expect(r.problems).toEqual([]);
    expect(r.doc).toBe('@title T\nsection#s\n .wrap\n  h2 Plans\n  p Pro costs $39\nfooter#end\n p © 2026\n p Made in Lisbon\n@css\nh2{color:red}\n@end');
    expect(edit('@edit\n   h2 Plans\n-  p Pro costs $29\n+  p Pro costs $49\n@end').doc).toContain('  h2 Plans\n  p Pro costs $49');
    // a context line (" " in front) tells two identical lines apart
    const two = renderReply('@edit\n  h2 B\n- p x\n+ p y\n@end', web, true, '@title T\nsection\n h2 A\n p x\nsection\n h2 B\n p x');
    expect(two.problems).toEqual([]);
    expect(two.doc).toBe('@title T\nsection\n h2 A\n p x\nsection\n h2 B\n p y');
  });

  it('a follow-up with only @css restyles the page and one with only a question keeps it: never a blank page', () => {
    // a style change answered with @say + @css only, as the prompt says
    const css = edit('@say Added more character.\n\n@css\nh2{color:red}\n@end');
    expect(css.problems).toEqual([]);
    expect(css.doc).toBe(`${prevPage}\n@css\nh2{color:red}\n@end`);
    expect(css.hasBody).toBe(true);
    expect(css.html).toContain('Pro costs $29');
    expect(css.html).toContain('h2{color:red}');
    const ask = edit('@say Which colour do you want?');
    expect(ask.doc).toBe(prevPage);
    expect(ask.html).toContain('Basic is free');
    // while it streams there is nothing new to show yet: the previous page stays on screen
    expect(edit('@css\nh2{color:red}\n@end', false).hasBody).toBe(false);
    // a whole new page still replaces the page
    expect(edit('@title N\nsection\n p New page').doc).toBe('@title N\nsection\n p New page');
  });

  it('lines copied with the wrong indent still match, and are re-indented', () => {
    expect(edit('@edit\n-p Pro costs $29\n+p Pro costs $39\n@end').doc).toContain('\n  p Pro costs $39\n');
  });

  it('reports "-" lines that are not on the page, or appear twice, and an edit with no "-" lines; nothing else changes', () => {
    const twice = renderReply('@edit\n- p x\n+ p y\n@end', web, true, '@title T\nsection\n p x\nsection\n p x');
    expect(twice.problems.join()).toContain('appear 2 times on the page');
    const missing = edit('@say ok\n@edit\n-  p Gold costs $99\n+  p Gold costs $89\n@end');
    expect(missing.problems.join()).toContain('line 2: the "-" lines of this @edit are not on the page as written');
    expect(missing.doc).toBe(prevPage);
    expect(edit('@edit\n+  p new\n@end').problems.join()).toContain('has no "-" lines');
  });

  it('while streaming, finished edits show and an unfinished one waits; the page never goes blank', () => {
    const r = edit('@edit\n-  p Pro costs $29\n+  p Pro costs $39\n@end\n@edit\n-  p Basic is', false);
    expect(r.hasBody).toBe(true);
    expect(r.html).toContain('Pro costs $39');
    expect(r.html).toContain('Basic is free');
  });

  it('a problem in an edited line names the reply line; one in an untouched line says "page line"', () => {
    const r = edit('@say x\n@edit\n-  p Pro costs $29\n+  p Pro costs **$39\n@end');
    expect(r.problems.join()).toContain('line 4: ** opened');
    const untouched = renderReply('@edit\n- p x\n+ p y\n@end', web, true, '@title T\nsection\n p x\n p **z');
    expect(untouched.problems.join()).toContain('page line 4: ** opened');
  });
});
