// Compare mode (hp+ and plain HTML side by side), chats saved to disk and reopened after a restart (real server
// processes, the fake claude), older chat folders without conv.json, and the library viewer's list / render / watch.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { getKit } from '../src/chat/kits.js';
import { plainSystem, renderPlain } from '../src/chat/plain.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'hpchat-cmp-'));
const OUT = join(tmp, 'out');
const COMPS = join(tmp, 'components');
const CFG = join(tmp, 'claude-config');
const ARGS = join(tmp, 'args.jsonl');
const HP_REPLY = join(tmp, 'hp.txt');
const PLAIN_REPLY = join(tmp, 'plain.txt');
cpSync(join(ROOT, 'src', 'components'), COMPS, { recursive: true });
writeFileSync(HP_REPLY, '@say Built it.\n@title Solar\nh1 Solar update\np Installs grew 41%.\n');
writeFileSync(PLAIN_REPLY, '@say Built it plain.\n<!doctype html><html><head><title>Solar</title><style>h1{color:navy}</style></head><body><h1>Solar update</h1><p>Installs grew 41%.</p><script>document.title="ran"</script></body></html>\n');

/** A port nobody listens on right now (the server moves to the next one if it is taken meanwhile). */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

interface Server { base: string; port: string; token: string; child: ChildProcess }
const servers: ChildProcess[] = [];
async function start(port?: string): Promise<Server> {
  const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/chat/server.ts'], {
    cwd: ROOT,
    env: { ...process.env, HPCHAT_PORT: port ?? String(await freePort()), HPCHAT_NO_OPEN: '1', HPCHAT_OUT: OUT, HPCHAT_CLAUDE_BIN: join(ROOT, 'test', 'fake-claude.mjs'), FAKE_REPLY_FILE: HP_REPLY, FAKE_PLAIN_REPLY_FILE: PLAIN_REPLY, FAKE_ARGS_FILE: ARGS, FAKE_DELAY_MS: '1', CLAUDE_CONFIG_DIR: CFG, HPPLUS_COMPONENTS_DIR: COMPS },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  servers.push(child);
  const printed = await new Promise<string>((resolve, reject) => {
    child.stdout!.on('data', (d) => {
      const m = String(d).match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) resolve(m[1]);
    });
    child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const base = `http://127.0.0.1:${printed}`;
  if (printed === '0') return { base, port: printed, token: '', child };
  const token = (await (await fetch(`${base}/`)).text()).match(/"token":"([^"]+)"/)![1];
  return { base, port: printed, token, child };
}
const stop = (s: Server) => new Promise((r) => { s.child.on('exit', r); s.child.kill(); });
afterAll(() => { for (const c of servers) c.kill(); });

const post = (s: Server, path: string, body: object) => fetch(`${s.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hpchat-token': s.token }, body: JSON.stringify(body) });
const events = async (res: Response) => (await res.text()).split('\n\n').filter(Boolean).map((f) => ({ event: f.match(/^event: (.*)$/m)![1], data: JSON.parse(f.match(/^data: (.*)$/m)![1]) }));
const done = async (res: Response) => {
  const ev = await events(res);
  const d = ev.find((e) => e.event === 'done');
  if (!d) throw new Error(`no done event: ${JSON.stringify(ev.filter((e) => e.event === 'error'))}`);
  return d.data;
};
const calls = () => (existsSync(ARGS) ? readFileSync(ARGS, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[] }) : []);
const systemOf = (c: { args: string[] }) => c.args[c.args.indexOf('--system-prompt') + 1];

describe('the plain-HTML side', () => {
  const web = getKit('web');

  it('gets the same design guide and base classes as hp+, and types one HTML document', () => {
    const plain = plainSystem('web');
    expect(plain).toContain('you reply with the page as one HTML document');
    expect(plain).toContain('Every reply is the complete page');
    expect(plain).not.toContain('@macro');
    const guide = (s: string) => s.slice(s.indexOf('Design guidance:'), s.indexOf('How that skill applies'));
    expect(guide(plain).length).toBeGreaterThan(1000);
    expect(guide(plain)).toBe(guide(web.system));
    expect(() => plainSystem('print')).toThrow(/no plain-HTML instructions for kit print/);
  });

  it('scripts are removed and HTML the browser repairs is reported; @say lines go to the chat', () => {
    const r = renderPlain('@say hi\n<section class="intro"><h2>Intro</h2><p>Fact one</p><div><span>open</section>\n<script>alert(1)</script>', web, true);
    expect(r.say).toEqual(['hi']);
    expect(r.html).toContain('<h2>Intro</h2>');
    expect(r.html).not.toContain('alert(1)');
    expect(r.problems.join('\n')).toMatch(/removed <script>/);
    expect(r.problems.join('\n')).toMatch(/HTML the browser repairs: <span>/);
  });

  it('the base stylesheet goes before the model\'s own styles; code fences are dropped', () => {
    const r = renderPlain('```html\n<!doctype html><html><head><title>T</title><style>h1{color:navy}</style></head><body><h1>Hi</h1></body></html>\n```', web, true);
    expect(r.problems).toEqual([]);
    expect(r.doc.startsWith('<!doctype html>')).toBe(true);
    expect(r.html.indexOf('--c6')).toBeGreaterThan(0);
    expect(r.html.indexOf('--c6')).toBeLessThan(r.html.indexOf('h1{color:navy}'));
    expect(r.hasBody).toBe(true);
  });

  it('a half-written tag is left out while streaming', () => {
    const r = renderPlain('<!doctype html><html><head><title>T</title></head><body><h2 class="at">Hello</h2><div cla', web, false);
    expect(r.html).toMatch(/<h2 class="at">Hello<\/h2>$/); // the half tag after it is not shown
    expect(r.hasBody).toBe(true);
  });
});

describe('compare mode and saved chats (real server processes)', () => {
  let conv = '';

  it('runs both sides side by side and saves every file', async () => {
    const s = await start();
    conv = (await (await post(s, '/api/new', { kit: 'web', compare: true })).json()).conv;
    const message = 'A solar update page';
    const [hp, plain] = await Promise.all([
      done(await post(s, '/api/turn', { conv, side: 'hp', model: 'sonnet', effort: 'low', message })),
      done(await post(s, '/api/turn', { conv, side: 'plain', model: 'sonnet', effort: 'low', message })),
    ]);
    expect(hp.problems).toEqual([]);
    expect(hp.html).toContain('<h1>Solar update</h1>');
    expect(plain.say).toEqual(['Built it plain.']);
    expect(plain.html).toContain('<h1>Solar update</h1>');
    expect(plain.html).toContain('--c6'); // the base stylesheet the hp+ side has, before the model's own styles
    expect(plain.html.indexOf('--c6')).toBeLessThan(plain.html.indexOf('h1{color:navy}'));
    expect(plain.html).not.toContain('document.title');
    expect(plain.problems.join(' ')).toMatch(/removed <script>/);
    expect(plain.stats).toMatchObject({ side: 'plain', costUsd: 0.0123 });
    // the plain side gets the plain prompt and no search tool; the hp side gets its kit prompt and the tool
    const turns = calls().filter((c) => !c.args.includes('haiku'));
    const plainCall = turns.find((c) => /as one HTML document/.test(systemOf(c)))!;
    const hpCall = turns.find((c) => systemOf(c) === getKit('web').system)!;
    expect(plainCall.args).not.toContain('--mcp-config');
    expect(hpCall.args).toContain('--mcp-config');
    const dir = join(OUT, conv);
    for (const f of ['1.hpx', '1.page.hpx', '1.html', '1.json', '1.plain.txt', '1.plain.html', '1.plain.json', 'conv.json']) expect(existsSync(join(dir, f)), f).toBe(true);
    const saved = JSON.parse(readFileSync(join(dir, 'conv.json'), 'utf8'));
    expect(saved).toMatchObject({ id: conv, kit: 'web', compare: true, messages: [message], sides: { hp: { sessionId: 'fake-session-1', turns: 1 }, plain: { sessionId: 'fake-session-1', turns: 1, costSoFar: 0.0123 } } });
    const page = await fetch(`${s.base}/p/${conv}/1.plain.html`);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await page.text()).toBe(plain.html);
    // a chat that is not in compare mode has no plain side
    const solo = (await (await post(s, '/api/new', { kit: 'web' })).json()).conv;
    expect((await post(s, '/api/turn', { conv: solo, side: 'plain', message: 'x' })).status).toBe(400);
    await stop(s);
  });

  it('reopens after a restart: listed, shown, and follow-ups resume both sessions from the saved page', async () => {
    const s = await start();
    const { chats } = await (await post(s, '/api/chats', {})).json();
    const c = chats.find((x: { id: string }) => x.id === conv);
    expect(c).toMatchObject({ kit: 'web', compare: true, turns: 1, title: 'A solar update page' });
    expect(c.costPlain).toBeCloseTo(0.0123);
    const data = await (await post(s, '/api/chat', { id: conv })).json();
    expect(data.readOnly).toBeNull();
    expect(data.turns[0].hp.html).toContain('<h1>Solar update</h1>');
    expect(data.turns[0].plain.say).toEqual(['Built it plain.']);
    expect(data.turns[0].hp.src).toContain('@title Solar');
    expect((await post(s, '/api/chat', { id: '../../etc' })).status).toBe(404); // only ids of 8 hex characters

    // an @edit on the hp side applies to the page saved before the restart
    writeFileSync(HP_REPLY, '@say Done.\n@edit\n-h1 Solar update\n+h1 Solar update, in blue\n@end\n');
    const before = calls().length;
    const [hp, plain] = await Promise.all([
      done(await post(s, '/api/turn', { conv, side: 'hp', model: 'sonnet', message: 'make it blue' })),
      done(await post(s, '/api/turn', { conv, side: 'plain', model: 'sonnet', message: 'make it blue' })),
    ]);
    expect(hp.html).toContain('<h1>Solar update, in blue</h1>');
    expect(hp.html).toContain('Installs grew 41%.');
    expect(hp.problems).toEqual([]);
    const resumed = calls().slice(before).filter((c) => !c.args.includes('haiku'));
    expect(resumed.length).toBe(2);
    for (const r of resumed) expect(r.args[r.args.indexOf('--resume') + 1]).toBe('fake-session-1');
    // this turn's cost = the session total now − the total saved before the restart
    expect(plain.stats.costUsd).toBeCloseTo(0.0123);
    expect(JSON.parse(readFileSync(join(OUT, conv, 'conv.json'), 'utf8')).messages).toEqual(['A solar update page', 'make it blue']);

    // a reply with no page lines (hp+: only @css; plain: only a question) keeps each side's page
    const plainBefore = readFileSync(PLAIN_REPLY, 'utf8');
    writeFileSync(HP_REPLY, '@say More character.\n@css\nh1{color:#00f}\n@end\n');
    writeFileSync(PLAIN_REPLY, '@say Which blue do you want?\n');
    const [hp3, plain3] = await Promise.all([
      done(await post(s, '/api/turn', { conv, side: 'hp', model: 'sonnet', message: 'why so plain?' })),
      done(await post(s, '/api/turn', { conv, side: 'plain', model: 'sonnet', message: 'why so plain?' })),
    ]);
    writeFileSync(PLAIN_REPLY, plainBefore);
    expect(hp3.html).toContain('<h1>Solar update, in blue</h1>');
    expect(hp3.html).toContain('h1{color:#00f}');
    expect(readFileSync(join(OUT, conv, '3.page.hpx'), 'utf8')).toContain('Installs grew 41%.');
    expect(plain3.say).toEqual(['Which blue do you want?']);
    expect(plain3.html).toBe(readFileSync(join(OUT, conv, '2.plain.html'), 'utf8'));
    expect(readFileSync(join(OUT, conv, '3.plain.html'), 'utf8')).toBe(plain3.html);
    await stop(s);
  });

  it('opens an older chat folder: finds its Claude session in the transcripts, or opens it to view only', async () => {
    const legacy = (id: string, message: string) => {
      const d = join(OUT, id);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, '1.hpx'), '@title Old\np an old page\n');
      writeFileSync(join(d, '1.html'), '<!doctype html><p>an old page</p>');
      writeFileSync(join(d, '1.json'), JSON.stringify({ kit: 'web', message, stats: { costUsd: 0.5 }, problems: [], say: [] }));
    };
    writeFileSync(HP_REPLY, '@say Built it.\n@title Solar\nh1 Solar update\np Installs grew 41%.\n');
    legacy('aaaa0001', 'an old landing page');
    legacy('aaaa0002', 'nobody kept this session');
    const proj = join(CFG, 'projects', '-private-tmp-x-hp-chat-cwd');
    mkdirSync(proj, { recursive: true });
    const at = (ms: number) => new Date(Date.now() - ms).toISOString();
    writeFileSync(join(proj, 'sess-old.jsonl'), [{ type: 'queue-operation' }, { type: 'user', timestamp: at(60_000), message: { content: 'an old landing page\n\n(Library entries picked…)' } }].map((x) => JSON.stringify(x)).join('\n'));
    writeFileSync(join(proj, 'sess-later.jsonl'), JSON.stringify({ type: 'user', timestamp: at(-3_600_000), message: { content: 'an old landing page' } })); // started after the chat was saved: not it
    utimesSync(join(OUT, 'aaaa0001', '1.json'), new Date(), new Date());

    const s = await start();
    const ok = await (await post(s, '/api/chat', { id: 'aaaa0001' })).json();
    expect(ok.readOnly).toBeNull();
    expect(ok.turns[0].hp.html).toContain('an old page');
    expect(JSON.parse(readFileSync(join(OUT, 'aaaa0001', 'conv.json'), 'utf8')).sides.hp).toMatchObject({ sessionId: 'sess-old', turns: 1, costSoFar: 0.5 });
    writeFileSync(HP_REPLY, '@edit\n-p an old page\n+p an old page, updated\n@end\n');
    const d = await done(await post(s, '/api/turn', { conv: 'aaaa0001', message: 'update it' }));
    expect(d.html).toContain('an old page, updated');
    const last = calls().filter((c) => !c.args.includes('haiku')).pop()!;
    expect(last.args[last.args.indexOf('--resume') + 1]).toBe('sess-old');

    const ro = await (await post(s, '/api/chat', { id: 'aaaa0002' })).json();
    expect(ro.readOnly).toMatch(/view it, not continue it/);
    expect((await post(s, '/api/turn', { conv: 'aaaa0002', message: 'x' })).status).toBe(409);
    await stop(s);
  });
});

describe('library viewer (real server process)', () => {
  it('lists widgets and components with their files, renders an example, and reports a changed component file', async () => {
    const s = await start();
    const { entries } = await (await post(s, '/api/lib', { kit: 'web' })).json();
    const hero = entries.find((e: { name: string }) => e.name === 'hero');
    expect(hero.kind).toBe('component');
    expect(hero.file).toMatch(/web\/hero\.hpx$/);
    expect(hero.source).toContain('@component hero');
    expect(entries.find((e: { name: string }) => e.name === 'Bars')).toMatchObject({ kind: 'widget', file: 'src/widgets/web.hpx' });
    const r = await (await post(s, '/api/lib/render', { kit: 'web', hp: `@title t\n${hero.example}` })).json();
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<h1');

    // watch: a new component file shows up in the list and renders, without a restart
    const ac = new AbortController();
    const res = await fetch(`${s.base}/api/lib/watch`, { method: 'POST', headers: { 'x-hpchat-token': s.token }, body: '{}', signal: ac.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let seen = '';
    const until = async (re: RegExp) => {
      const t0 = Date.now();
      while (!re.test(seen)) {
        if (Date.now() - t0 > 5000) throw new Error(`timed out waiting for ${re}: ${seen}`);
        const { value } = await reader.read();
        seen += dec.decode(value, { stream: true });
      }
    };
    await until(/event: ready/);
    writeFileSync(join(COMPS, 'web', 'zz-badge.hpx'), '@component zz-badge\n@about A test badge.\n@args text\n@use +zz-badge New\n@css\n.zzb{color:teal}\n@end\n@macro zz-badge\nspan.zzb $1\n@end\n');
    await until(/event: changed[\s\S]*zz-badge\.hpx/);
    ac.abort();
    const after = (await (await post(s, '/api/lib', { kit: 'web' })).json()).entries;
    expect(after.find((e: { name: string }) => e.name === 'zz-badge')).toMatchObject({ kind: 'component', about: 'A test badge.' });
    const r2 = await (await post(s, '/api/lib/render', { kit: 'web', hp: '@title t\n+zz-badge Fresh' })).json();
    expect(r2.html).toContain('<span class="zzb">Fresh</span>');
    expect(r2.html).toContain('.zzb{color:teal}');
    await stop(s);
  });
});

describe('HPCHAT_PORT', () => {
  // was a bug: listen() resolved with the port it was asked for, so HPCHAT_PORT=0 printed http://127.0.0.1:0/
  it('0 means any free port, and the printed address is the one it listens on', async () => {
    const s = await start('0');
    try {
      expect(s.port).not.toBe('0');
    } finally {
      await stop(s);
    }
  });
});
