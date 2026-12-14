// The chat end to end with the fake claude (test/fake-claude.mjs): reply rendering while it streams, the claude
// runner (args, env, stream-json), the server (token header, Host check, SSE, resume, follow-up edits, stop), @keep,
// the web widgets, every tag and attribute a page needs, problem line numbers, and the audit.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeArgs, cleanEnv, runTurn } from '../src/chat/claude.js';
import { getKit, KIT_IDS } from '../src/chat/kits.js';
import { expandKeeps, keepNames, renderReply, splitReply, streamable } from '../src/chat/reply.js';
import { stripScripts } from '../src/core/render.js';
import { WEB_EXAMPLE } from '../src/kits/web.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'hpchat-test-'));
const web = getKit('web');
const WIDGETS = new Set(Object.keys(web.library.components));

describe('chat reply rendering', () => {
  it('the web example renders clean, with every widget', () => {
    const r = renderReply(`@say Built it.\n${WEB_EXAMPLE}`, web, true);
    expect(r.problems).toEqual([]);
    expect(r.say).toEqual(['Built it.']);
    for (const cls of ['class="kpis"', 'class="vb"', 'class="lc"', 'dn', 'table class="data"', 'callout warn', 'class="steps"', 'class="dg"', '<tr class="tot">']) expect(r.html).toContain(cls);
    expect(r.html).toContain('<title>Brightwave Solar — Q3 update</title>');
    expect(r.html).toContain('<th class="n">Installs</th>');
    expect(r.html).toContain('<td class="n up">+41%</td>');
    expect(r.html).toContain('<th>Region</th>');
    expect(r.typed).not.toContain('--c6:#8b5cf6'); // template CSS is not counted as typed
  });

  it('the chat has one kit, web; another id is refused', () => {
    expect(KIT_IDS).toEqual(['web']);
    expect(() => getKit('print')).toThrow(/unknown kit print/);
  });

  it('every prefix of a streaming reply renders, and the last one equals the final page', () => {
    const reply = `@say Built it.\n${WEB_EXAMPLE}`;
    for (let i = 1; i <= reply.length; i += 3) expect(() => renderReply(reply.slice(0, i), web, false)).not.toThrow();
    expect(renderReply(reply, web, false).html).toBe(renderReply(reply, web, true).html);
  });

  it('splitReply takes @say lines out and drops code fences', () => {
    expect(splitReply('@say one\n```hpx\n@title T\np x\n```\n@say two\n')).toEqual({ say: ['one', 'two'], doc: '@title T\np x\n', offset: 2 });
  });

  it('streamable closes an open @css block and keeps plain text tails only', () => {
    expect(streamable('@title T\n@css\nbody{color:red}\n.a{x', WIDGETS)).toBe('@title T\n@css\nbody{color:red}\n@end\n');
    expect(streamable('p one\np.lead half a sent', WIDGETS)).toBe('p one\np.lead half a sent\n');
    expect(streamable('p one\nKpis', WIDGETS)).toBe('p one\n');
    expect(streamable('p one\nBars Sales|$m|["A","B', WIDGETS)).toBe('p one\n');
    expect(streamable('p one\np.le', WIDGETS)).toBe('p one\n'); // selector still being typed
    expect(streamable('p one\np see <a href="x', WIDGETS)).toBe('p one\np see \n');
    expect(streamable('p one\n< <svg viewBox', WIDGETS)).toBe('p one\n');
    expect(streamable('@macro m\n.card\n h3 $1', WIDGETS)).toBe('@macro m\n.card\n@end\n');
  });
});

describe('claude runner', () => {
  it('removes every variable that would route away from the Claude login', () => {
    const env = cleanEnv({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/x', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', ANTHROPIC_FOUNDRY_RESOURCE: 'r', CLAUDE_CODE_USE_FOUNDRY: '1', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_MODEL: 'm', CLAUDECODE: '1' });
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/x' });
  });

  it('runs without tools, MCP or settings, and resumes the session', () => {
    const a = claudeArgs({ prompt: 'p', system: 'S', model: 'opus', effort: 'low', resume: 'abc' });
    const at = (f: string) => a[a.indexOf(f) + 1];
    expect(at('--tools')).toBe('');
    expect(at('--setting-sources')).toBe('');
    expect(a).toContain('--strict-mcp-config');
    expect(at('--system-prompt')).toBe('S');
    expect(at('--resume')).toBe('abc');
    expect(at('--effort')).toBe('low');
    expect(a).not.toContain('--bare'); // --bare never reads the OAuth login
    expect(claudeArgs({ prompt: 'p', system: 'S', model: 'opus' })).not.toContain('--resume');
  });

  it('streams text deltas and reads the result, with API keys kept from the child', async () => {
    const argsFile = join(tmp, 'args-run.jsonl');
    const reply = join(tmp, 'reply.hpx');
    writeFileSync(reply, `@say Built it.\n${WEB_EXAMPLE}`);
    Object.assign(process.env, { FAKE_ARGS_FILE: argsFile, FAKE_REPLY_FILE: reply, ANTHROPIC_API_KEY: 'should-not-pass', CLAUDE_CODE_USE_FOUNDRY: '1' });
    try {
      let streamed = '';
      let thinking = 0;
      const r = await runTurn({ prompt: 'make a page', system: 'S', model: 'opus' }, { onText: (d) => (streamed += d), onThinking: (d) => (thinking += d.length) }, FAKE);
      expect(streamed).toBe(`@say Built it.\n${WEB_EXAMPLE}`);
      expect(r.text).toBe(streamed);
      expect(thinking).toBeGreaterThan(0);
      expect(r.apiKeySource).toBe('none');
      expect(r.usage).toEqual({ input: 5, cacheWrite: 1000, cacheRead: 0, output: 420, thinking: 7 });
      const rec = JSON.parse(readFileSync(argsFile, 'utf8').trim());
      expect(rec).toMatchObject({ input: 'make a page', apiKey: false, foundry: false });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.CLAUDE_CODE_USE_FOUNDRY;
    }
  });

  it('a run without a result is an error that carries stderr', async () => {
    process.env.FAKE_FAIL = '1';
    try {
      await expect(runTurn({ prompt: 'x', system: 'S', model: 'opus' }, {}, FAKE)).rejects.toThrow(/fake failure/);
    } finally {
      delete process.env.FAKE_FAIL;
    }
  });

  it('a missing claude binary is a clear error, and a stop before the start rejects at once', async () => {
    await expect(runTurn({ prompt: 'x', system: 'S', model: 'opus' }, {}, join(tmp, 'no-such-claude'))).rejects.toThrow(/could not start .*no-such-claude/);
    const ac = new AbortController();
    ac.abort();
    await expect(runTurn({ prompt: 'x', system: 'S', model: 'opus', signal: ac.signal }, {}, FAKE)).rejects.toThrow('stopped');
  });
});

describe('chat server (fake claude)', () => {
  let base = '';
  let token = '';
  let close: () => void = () => {};
  const argsFile = join(tmp, 'args-server.jsonl');

  beforeAll(async () => {
    const reply = join(tmp, 'reply-server.hpx');
    writeFileSync(reply, `@say Built it.\n${WEB_EXAMPLE}`);
    Object.assign(process.env, { HPCHAT_CLAUDE_BIN: FAKE, HPCHAT_OUT: join(tmp, 'out'), FAKE_ARGS_FILE: argsFile, FAKE_REPLY_FILE: reply });
    const { createChatServer } = await import('../src/chat/server.js');
    const server = createChatServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    token = (await (await fetch(`${base}/`)).text()).match(/"token":"([^"]+)"/)![1];
  });
  afterAll(() => close());

  const turn = (body: object, t = token) =>
    fetch(`${base}/api/turn`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hpchat-token': t }, body: JSON.stringify(body) });
  const events = async (res: Response) =>
    (await res.text()).split('\n\n').filter(Boolean).map((f) => ({ event: f.match(/^event: (.*)$/m)![1], data: JSON.parse(f.match(/^data: (.*)$/m)![1]) }));

  it('refuses calls without the page token, and other host names', async () => {
    expect((await turn({ message: 'x' }, 'wrong')).status).toBe(403);
    expect((await fetch(`${base}/api/chats`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403); // no token at all
    expect((await fetch(`${base}/api/chats`, { headers: { 'x-hpchat-token': token } })).status).toBe(403); // GET is never an API call
    // fetch drops a custom Host header, so ask with node:http, which sends it
    const status = await new Promise<number>((resolve, reject) =>
      request(`${base}/`, { headers: { host: 'evil.example:80' } }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end(),
    );
    expect(status).toBe(421);
    expect((await turn({ message: '  ' })).status).toBe(400); // an empty message is not a turn
  });

  it('streams a turn: deltas, several live renders, then the final page; the next turn resumes', async () => {
    FAKE_DELAY(20);
    const ev = await events(await turn({ kit: 'web', model: 'sonnet', effort: 'low', message: 'solar update page' }));
    const kinds = ev.map((e) => e.event);
    expect(kinds[0]).toBe('start');
    expect(kinds).toContain('init');
    expect(kinds.filter((k) => k === 'delta').length).toBeGreaterThan(10);
    expect(kinds.filter((k) => k === 'page').length).toBeGreaterThan(2);
    // no page while only @title/@css/macros have arrived: the first page already has body content
    expect(ev.find((e) => e.event === 'page')!.data.html).toContain('<nav id="top" class="nav">');
    const done = ev.find((e) => e.event === 'done')!.data;
    expect(done.problems).toEqual([]);
    expect(done.say).toEqual(['Built it.']);
    expect(done.stats).toMatchObject({ outputTokens: 420, auth: 'none' });
    expect(done.stats.htmlChars).toBeGreaterThan(done.stats.hpChars);
    // live renders grow towards the final page
    const pages = ev.filter((e) => e.event === 'page').map((e) => e.data.html.length);
    expect(pages[0]).toBeLessThan(pages[pages.length - 1]);

    const conv = ev[0].data.conv;
    const saved = await fetch(`${base}/p/${conv}/1.html`);
    expect(saved.status).toBe(200);
    expect(saved.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(saved.headers.get('content-security-policy')).toContain('media-src https: data:'); // <video src=https://…> plays
    expect(saved.headers.get('content-security-policy')).not.toContain('script-src'); // falls back to 'none': no script runs
    const ui = (await fetch(`${base}/`)).headers.get('content-security-policy')!;
    expect(ui).toContain('media-src https: data:'); // the preview (srcdoc) inherits this one
    expect(ui).toMatch(/img-src 'self' https: data:/);
    expect(ui).not.toContain('frame-src');
    expect(await saved.text()).toBe(done.html);
    expect((await fetch(`${base}/p/${conv}/9.html`)).status).toBe(404);
    expect((await fetch(`${base}/p/${conv}/..%2Fconv.json`)).status).toBe(404); // only n.html / n.hpx / n.plain.* by name

    FAKE_DELAY(0);
    const ev2 = await events(await turn({ conv, model: 'sonnet', message: 'make it blue' }));
    expect(ev2.find((e) => e.event === 'done')!.data.n).toBe(2);
    // each turn's own cost: the page call (running total minus the previous total) + the pick (its own call)
    expect(done.stats.costUsd).toBeCloseTo(0.0123 + 0.0123, 6);
    expect(ev2.find((e) => e.event === 'done')!.data.stats.costUsd).toBeCloseTo((0.0246 - 0.0123) + 0.0123, 6);
    const calls = readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const last = calls[calls.length - 1].args as string[];
    expect(last[last.indexOf('--resume') + 1]).toBe('fake-session-1');
    expect(last[last.indexOf('--model') + 1]).toBe('sonnet');
  });

  it('a follow-up edits lines of the page (like Claude Code\'s Edit), and the rest stays as it was', async () => {
    const first = await events(await turn({ kit: 'web', message: 'solar page' }));
    const conv = first[0].data.conv;
    const file = process.env.FAKE_REPLY_FILE!;
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, '@say Churn fixed, one more step.\n@edit\n-   | Churn|2.1%|−0.4 pt\n+   | Churn|1.9%|−0.6 pt\n@end\n@edit\n-   | Open the Leeds depot|December\n+   | Open the Leeds depot|December\n+   | Hire a sales lead|January\n@end\n');
    try {
      const ev = await events(await turn({ conv, message: 'churn is 1.9%, add a sales hire step' }));
      const done = ev.find((e) => e.event === 'done')!.data;
      expect(done.problems).toEqual([]);
      expect(done.html).toContain('1.9%');
      expect(done.html).toContain('Hire a sales lead');
      expect(done.html).not.toContain('2.1%');
      expect(done.html).toContain('Next quarter'); // untouched parts stay
      expect(done.stats.hpChars).toBeLessThan(250); // only the edits were typed
      expect(done.stats.keptChars).toBeGreaterThan(1000);
      const calls = readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(calls[calls.length - 1].input).not.toContain('@keep'); // the rules are in the instructions, no per-turn list
      expect(readFileSync(join(tmp, 'out', conv, '2.page.hpx'), 'utf8')).toContain('Hire a sales lead'); // the full page, saved
    } finally {
      writeFileSync(file, before);
    }
  });

  it('stop ends a running turn', async () => {
    FAKE_DELAY(200);
    const res = turn({ kit: 'web', message: 'slow page' });
    const r = await res;
    const reader = r.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    const conv = JSON.parse(first.match(/^data: (.*)$/m)![1]).conv;
    await fetch(`${base}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hpchat-token': token }, body: JSON.stringify({ conv }) });
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain('event: error');
    expect(rest).toContain('"message":"stopped"');
    FAKE_DELAY(0);
  });
});

function FAKE_DELAY(ms: number) {
  process.env.FAKE_DELAY_MS = String(ms);
}

describe('when the page first shows', () => {
  it('a reply that is only header (@title, @css, macros) has no body yet', async () => {
    const { hasBody } = await import('../src/chat/reply.js');
    expect(hasBody('@title T\n@css\nbody{x}\n.a{y}\n@end\n@macro m\n.card\n@end\n')).toBe(false);
    expect(hasBody('@title T\n@css\nbody{x}\n')).toBe(false);
    expect(hasBody('@title T\n@css\nbody{x}\n@end\nheader.hero\n')).toBe(true);
    expect(renderReply('@say hi\n@title T\n@css\n:root{--accent:red}', web, false).hasBody).toBe(false);
  });
});

describe('styles written next to their section', () => {
  it('several @css blocks add up, header and body alike', () => {
    const r = renderReply('@title T\n@css\n:root{--accent:#123456}\n@end\nheader.hero\n h1 Hi\n@css\n.quotes{color:#abcdef}\n@end\nsection.quotes\n p Q\n', web, true);
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('--accent:#123456');
    expect(r.html).toContain('.quotes{color:#abcdef}');
    expect(r.html).toContain('<section class="quotes">');
    expect(r.html).not.toMatch(/<body>[\s\S]*\.quotes\{/); // the CSS stays in <head>, not in the page text
  });
});

describe('edit mode: @keep', () => {
  const prev = WEB_EXAMPLE;
  it('names one block per top-level element, plus head', () => {
    expect(keepNames(prev)).toEqual(['head', '#top', '#intro', '#numbers', '#group', '#plan', '#end']);
  });

  it('fills in single blocks, runs and head, in the order written', () => {
    const r = expandKeeps('@keep head\n@keep #top..#numbers\nsection#quotes\n .wrap\n  h2 Quotes\n@keep #group #plan #end', prev);
    expect(r.problems).toEqual([]);
    const at = (t: string) => r.doc.indexOf(t);
    expect(at('@title Brightwave')).toBe(0);
    expect(at('nav.nav#top')).toBeLessThan(at('section#numbers'));
    expect(at('section#numbers')).toBeLessThan(at('section#quotes'));
    expect(at('section#quotes')).toBeLessThan(at('@macro feat'));
    expect(at('@macro feat')).toBeLessThan(at('section#plan'));
    // keeping everything gives back the page itself
    expect(expandKeeps('@keep head\n@keep #top..#end', prev).doc).toBe(prev.replace(/\n$/, ''));
  });

  it('reports refs that are not blocks of the previous page, and a @keep with no previous page', () => {
    expect(expandKeeps('@keep #nope', prev).problems[0]).toContain('#nope');
    expect(expandKeeps('@keep #plan..#top', prev).problems[0]).toContain('#plan..#top');
    expect(expandKeeps('@keep #top', undefined).problems[0]).toContain('needs a previous page');
  });

  it('brings macros a kept block calls, and keeps an element from inside a block at the new indent', () => {
    const p2 = '@title T\n@macro m\n.card\n p $1\n@end\n@css\n#c1{color:red}\n@end\nsection#a\n .wrap\n  .card#c1\n   h3 One\n   p text\n  +m x\nsection#b\n +m y';
    const r = expandKeeps('@title T2\n@keep #b', p2);
    expect(r.doc).toContain('@macro m');
    // a block's own @css (written right before it) comes with it, not with the block above
    const p3 = '@title T\nsection#a\n p A\n@css\n.q{color:red}\n@end\nsection#q\n p Q';
    expect(expandKeeps('@title T\n@keep #q', p3).doc).toBe('@title T\n@css\n.q{color:red}\n@end\nsection#q\n p Q');
    expect(expandKeeps('@title T\n@keep #a', p3).doc).not.toContain('.q{');
    const n = expandKeeps('section#n\n .grid\n  @keep #c1', p2);
    expect(n.problems).toEqual([]);
    expect(n.doc).toBe('section#n\n .grid\n  .card#c1\n   h3 One\n   p text');
  });

  it('renders kept blocks while the reply streams, ending on the final page', () => {
    const reply = '@say ok\n@keep head\n@keep #top..#numbers\nsection#quotes\n .wrap\n  h2 Quotes\n@keep #group..#end\n';
    for (let i = 1; i <= reply.length; i += 2) expect(() => renderReply(reply.slice(0, i), web, false, prev)).not.toThrow();
    expect(renderReply(reply.slice(0, reply.indexOf('section#quotes')), web, false, prev).html).toContain('Brightwave Solar</h1>');
    expect(renderReply(reply, web, false, prev).html).toBe(renderReply(reply, web, true, prev).html);
  });
});

describe('widgets that replace raw HTML', () => {
  const doc = (body: string) => renderReply(`@title T\nsection#s\n${body}`, web, true);
  it('Table: "= " rows are totals, heat shades number cells low to high', () => {
    const r = doc(' Table ["Exit","10.0x","12.0x"]|heat\n  | 11.0x|3.40x · 27.7%|4.23x\n  | 12.0x|2.79x|3.47x\n  | = Base|3.1x|3.8x');
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<table class="data heat">');
    expect(r.html).toContain('<tr class="tot"><th>Base</th>');
    expect(r.html).toContain('var(--accent) 6%'); // 2.79, the lowest
    expect(r.html).toContain('var(--accent) 46%'); // 4.23, the highest
  });

  it('Bars: a flag may be written as its own name', () => {
    const r = doc(' Bars Top accounts|$k||horizontal\n  | Acme|120\n  | Beta|80');
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('class="hbars"');
  });

  it('Diagram: boxes in ranks with arrows, both directions, cycles and unknown ids do not break it', () => {
    const r = doc(' Diagram Deal|down\n  | sp|Sponsor Fund IV|$300m|top|dark\n  | mg|Management|$45m|top\n  | top|TopCo LP||hold\n  | lend|Lenders|TLB $340m|hold\n  | hold|Holdings Inc.|Borrower|tgt nope\n  | tgt|Target Co|EV $744m||accent');
    expect(r.problems).toEqual([]);
    expect(r.html.match(/<g class="nd/g)!.length).toBe(6);
    expect(r.html.match(/<path class="e"/g)!.length).toBe(5);
    expect(r.html).not.toContain('NaN');
    const y = (label: string) => Number(r.html.match(new RegExp(`<rect x="[\\d.]+" y="([\\d.]+)"[^>]*/><text class="l"[^>]*>${label}<`))![1]);
    expect(y('Sponsor Fund IV')).toBeLessThan(y('TopCo LP'));
    expect(y('TopCo LP')).toBeLessThan(y('Holdings Inc.'));
    expect(y('Lenders')).toBeGreaterThan(y('Sponsor Fund IV')); // a source sits right above what it feeds
    expect(y('Lenders')).toBeLessThan(y('Holdings Inc.'));
    expect(y('Holdings Inc.')).toBeLessThan(y('Target Co'));
    const c = doc(' Diagram Loop|right\n  | a|A||b\n  | b|B||c\n  | c|C||a');
    expect(c.problems).toEqual([]);
    expect(c.html).not.toContain('NaN');
    // a cycle starts at the box written first, one row each
    const d = doc(' Diagram Loop\n  | a|Alpha||b\n  | b|Beta||c\n  | c|Gamma||a');
    const yd = (label: string) => Number(d.html.match(new RegExp(`<rect x="[\\d.]+" y="([\\d.]+)"[^>]*/><text class="l"[^>]*>${label}<`))![1]);
    expect(yd('Alpha')).toBeLessThan(yd('Beta'));
    expect(yd('Beta')).toBeLessThan(yd('Gamma'));
    expect(d.html).not.toContain('NaN');
  });

  it('Diagram labels are text: markup in a box label never becomes an element, quotes and & are escaped', () => {
    const r = doc(' Diagram Org\n  | a|Sales <img src=x onerror=alert(1)>|R&D "core"||');
    expect(r.html).not.toMatch(/<img|onerror/);
    expect(r.html).toMatch(/<text class="l"[^>]*>Sales<\/text>/);
    expect(r.html).toContain('R&amp;D &quot;core&quot;');
  });
});

describe('every tag and attribute a page needs, nothing silently lost', () => {
  const page = (body: string) => renderReply(`@title T\nsection#s\n${body.split('\n').map((l) => ` ${l}`).join('\n')}`, web, true);
  const bodyOf = (html: string) => html.slice(html.indexOf('<section id="s">'), html.indexOf('</section>'));

  it('classes, id and several [attribute] groups in any order', () => {
    expect(bodyOf(page('a.btn[href=#x][target=_blank] Click').html)).toContain('<a class="btn" href=#x target=_blank>Click</a>');
    expect(bodyOf(page('a[href=#x].btn#k Click').html)).toContain('<a id="k" class="btn" href=#x>Click</a>');
    const tabs = page('input#f1.tabr[type=radio][name=fin][checked]');
    expect(tabs.problems).toEqual([]);
    expect(tabs.html).toContain('<input id="f1" class="tabr" type=radio name=fin checked>');
    expect(page('p[style="content:\'[x]\'; color:red"] T').html).toContain(`<p style="content:'[x]'; color:red">T</p>`);
  });

  it('text glued to a selector is kept and reported, an unclosed [ too', () => {
    const g = page('h2: Title');
    expect(g.html).toContain('<h2>: Title</h2>');
    expect(g.problems.join()).toContain('put a space between "h2"');
    const u = page('a[href=x Click');
    expect(u.html).toContain('[href=x Click');
    expect(u.problems.join()).toContain('never closed');
  });

  it('accepts media, form controls, dialog and svg filters/animation; explains what cannot work', () => {
    const ok = page('video[src=https://e.com/a.mp4 controls]\naudio[src=https://e.com/a.mp3 controls]\nselect\n option One\ntextarea Hi\ndialog[open] Hi\nsvg[viewBox="0 0 10 10"]\n filter#f\n  feGaussianBlur[stdDeviation=2]\n circle[r=4 cx=5 cy=5]\n  animate[attributeName=r values="4;5;4" dur=2s repeatCount=indefinite]');
    expect(ok.problems).toEqual([]);
    const why = (t: string) => page(t).problems.join();
    expect(why('Video demos are here')).toContain('is not an HTML element');
    expect(why('script x()')).toContain('"script": scripts never run'); // the tag's own message, not only the stripper's
    expect(why('iframe[src=https://e.com]')).toContain('link to them instead');
    expect(why('canvas')).toContain('needs JavaScript');
    expect(why('my-card Hi')).toContain('custom elements need JavaScript');
  });

  it('stars, angle brackets and carets in text stay text unless they mean markup', () => {
    const t = page('p 5*3 = 15 *terms apply\np *a* and **b** and x**y**z\np if x<y then <b>bold</b><!-- c -->\np E = mc^2');
    expect(t.problems).toEqual([]);
    const b = bodyOf(t.html);
    expect(b).toContain('5*3 = 15 *terms apply');
    expect(b).toContain('<em>a</em> and <b>b</b> and x<b>y</b>z');
    expect(b).toContain('if x&lt;y then <b>bold</b>');
    expect(b).not.toContain('<!--'); // comments are dropped by stripScripts (see test/lib-fixes.test.ts)
    expect(b).toContain('E = mc^2');
    expect(b).not.toContain('<sup'); // a caret is never a chip
    expect(page('p **open').problems.join()).toContain('** opened and not closed');
  });

  it('scripts, handlers and javascript: links never reach the page; JSON data blocks stay', () => {
    const s = stripScripts('<p onclick="x()" title=a>t</p><script>alert(1)</script><script type="application/json" id="d">{"a":1}</script><a href="javascript:alert(1)">l</a><img src=x onerror=alert(1)>');
    expect(s.html).toBe('<p title=a>t</p><script type="application/json" id="d">{"a":1}</script><a href="#">l</a><img src=x>');
    expect(s.removed).toEqual(['onclick', '<script>', 'javascript: link', 'onerror']); // page order
    const r = page('< <script>alert(1)</script>\nbutton[onclick=go()] Go');
    expect(r.html).not.toMatch(/<script>alert|onclick/);
    expect(r.problems.join()).toContain('removed <script>, onclick');
  });

  it('@css and @macro blocks written inside an element work like top-level ones', () => {
    const r = renderReply('@title T\nsection#s\n .wrap\n  @css\n  .q{color:red}\n  @end\n  @macro q\n  blockquote\n   p $1\n  @end\n  +q Hello', web, true);
    expect(r.problems).toEqual([]);
    expect(r.html).toMatch(/<style>[\s\S]*\.q\{color:red\}[\s\S]*<\/style>/);
    expect(r.html).toContain('<blockquote>\n<p>Hello</p>\n</blockquote>');
    expect(r.written.split('\n').length).toBe(11); // same lines, so line numbers hold
  });

  it('charts without a title, one series name as text, table rows outside a table', () => {
    const r = page('Bars ~|$m|Revenue\n | A|1\n | B|2\nLine ~|x|["A","B"]\n | Q1|1|2\n | Q2|2|3\nDiagram ~\n | a|A||b\n | b|B');
    expect(r.problems).toEqual([]);
    for (const c of ['class="vb"', 'class="lc"', 'class="dg"']) expect(r.html).toContain(c);
    const t = page('div.hours\n | Mon | Closed |\n | Tue | 9–5 |');
    expect(t.html).toContain('<table>\n<tbody>\n<tr><td>Mon</td><td>Closed</td></tr>');
  });
});

describe('problem lines are lines of the reply as the model wrote it', () => {
  const reply = `@say Built it.\n${WEB_EXAMPLE}`;
  const lines = reply.split('\n');
  const reported = (r: ReturnType<typeof renderReply>) => [...new Set(r.problems.map((p) => Number(p.match(/line (\d+)/)?.[1])))];

  it('a broken text line anywhere on the page (after @css, widgets, macros) is reported at its own line', () => {
    let checked = 0;
    let inMacro = false;
    lines.forEach((l, k) => {
      if (l.startsWith('@macro ')) inMacro = true;
      if (l === '@end') inMacro = false;
      if (inMacro) return; // a macro's own lines are reported where it is called
      const m = l.match(/^( +)(h[1-3]|p\.lead|span\.kicker|a\.brand\[href=#top\]) (.+)$/);
      if (!m) return;
      const broken = [...lines];
      broken[k] = `${m[1]}${m[2]} **${m[3]}`;
      expect(reported(renderReply(broken.join('\n'), web, true)), l).toEqual([k + 1]);
      checked++;
    });
    expect(checked).toBeGreaterThan(6);
  });

  it('widget errors, macro calls and blocks after @keep lines too', () => {
    const w = [...lines];
    const at = w.findIndex((l) => l.startsWith('  Table ['));
    w[at] = '  Table'; // no columns
    expect(reported(renderReply(w.join('\n'), web, true))).toEqual([at + 1]);
    const c = [...lines];
    const call = c.findIndex((l) => l.includes('+feat Price'));
    c[call] = c[call].replace('+feat Price', '+feat **Price');
    expect(reported(renderReply(c.join('\n'), web, true))).toEqual([call + 1]);
    const edit = '@say ok\n@keep head\n@keep #top..#numbers\nsection#new\n .wrap\n  h2 **Broken\n@keep #group..#end';
    expect(reported(renderReply(edit, web, true, WEB_EXAMPLE))).toEqual([6]);
  });
});

describe('the audit finds what a reader would not notice', () => {
  it('lost words, repaired HTML, scripts, duplicate ids, broken links/labels and unnamed radios', async () => {
    const { pageFacts, writtenWords } = await import('../src/chat/audit.js');
    const f = pageFacts('<style>.a{}</style><div><p>Kept words</p><span>open<b>bold</span></div></i><svg><path d="M0 0"/></svg><input type=radio id=r><label for=nope>L</label><a href="#gone">x</a><p id=d></p><p id=d onclick="x()"></p><script>a()</script>');
    expect(f.text).toContain('Kept words');
    expect(f.text).not.toContain('.a{}');
    expect(f.faults).toEqual(expect.arrayContaining(['<b> never closed', 'stray </i>']));
    expect(f.faults.join()).not.toContain('path'); // <path/> closes itself
    expect(f.js).toEqual(['p[onclick]', '<script>']);
    expect(f.ids).toEqual(['#d']);
    expect(f.links).toEqual(['radio#r without name', 'label[for=nope] → no such id', 'a[href=#gone] → no such id']);
    expect(writtenWords('@css\n.x{color:red}\n@end\nsection#s\n h2.title[data-x=hidden] Visible heading &amp; more\n Bars Sales|$m||horizontal\n  | North|3\n Diagram Org\n  | ceo|Chief executive|Founder|cto|dark')).toEqual(['Visible', 'heading', 'more', 'Sales', 'North', 'Org', 'Chief', 'executive', 'Founder']);
  });

  it('a saved reply with nothing wrong audits clean', async () => {
    const { auditReply } = await import('../src/chat/audit.js');
    const a = auditReply('1.hpx', `@say Built it.\n${WEB_EXAMPLE}`, 'web');
    expect(a).toMatchObject({ problems: 0, lost: [], html: [], js: [], ids: [], links: [] });
  });
});
