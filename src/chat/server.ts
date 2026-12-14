// hp+ chat: a local chat UI that builds HTML pages. Each turn runs the user's own `claude` login
// (see claude.ts), the reply streams in as hp+ and is re-rendered to HTML several times a second
// (reply.ts), so the page builds up live in the browser. Run: npm run chat
//
// Compare mode runs every message twice, side by side: hp+ (side "hp") and plain HTML (side "plain", plain.ts) with
// the same model, effort and instructions. Chats are saved in out/chat/<conv>/ (conv.json + every turn's files) and
// reopen after a restart: follow-ups resume the same Claude sessions. The library viewer (/api/lib*) lists and renders
// every widget and component and tells the page when a component file changes.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog, componentsDir, componentSources, reloadComponents } from '../catalog.js';
import { CHAT_CWD, runTurn, type TurnResult } from './claude.js';
import { rebuildSearchTool, searchTool } from './search-tool.js';
import { pickEntries, withPicked, type Picked } from './router.js';
import { getKit, KIT_IDS, type ChatKit } from './kits.js';
import { plainSystem, renderPlain } from './plain.js';
import { renderReply } from './reply.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.HPCHAT_OUT || join(HERE, '..', '..', 'out', 'chat');
const SRC = join(HERE, '..');
const TOKEN = randomBytes(18).toString('base64url');
const MODELS = [
  { id: 'opus', label: 'Opus 5.5' },
  { id: 'sonnet', label: 'Sonnet 5.5' },
  { id: 'haiku', label: 'Haiku 5.5' },
];
const EFFORTS = ['low', 'medium', 'high'];
const PAINT_MS = 140;

type SideId = 'hp' | 'plain';
const SIDES: SideId[] = ['hp', 'plain'];
interface Side {
  sessionId?: string;
  turns: number;
  /** Claude Code reports a resumed session's cost as the running total; this turn's cost = total − this. */
  costSoFar?: number;
  /** hp side: the last finished page's full hp+, for the next reply's @edit / @keep lines. */
  lastDoc?: string;
  busy?: AbortController;
}
interface Conv {
  id: string;
  kit: string;
  compare: boolean;
  title: string;
  created: string;
  updated: string;
  /** The user's messages, by turn (turn n = messages[n - 1]). */
  messages: string[];
  sides: Partial<Record<SideId, Side>>;
  /** Why follow-ups cannot continue (a chat saved before chats were saved and whose Claude session was not found). */
  readOnly?: string;
}
const convs = new Map<string, Conv>();
const now = () => new Date().toISOString();

const account = () => {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir ? dir.replace(homedir(), '~') : '~/.claude (default account)';
};
function uiHtml(): string {
  const config = {
    token: TOKEN,
    account: account(),
    models: MODELS,
    efforts: EFFORTS,
    kits: KIT_IDS.map((id) => {
      const k = getKit(id);
      return { id: k.id, label: k.label, examples: k.examples, pageWidth: k.pageWidth ?? null };
    }),
  };
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  return readFileSync(join(HERE, 'ui.html'), 'utf8').replace('/*__CONFIG__*/null', json);
}
// The preview iframe (srcdoc) inherits UI_CSP, so both allow the same things on a page: https/data
// images, fonts and video/audio; frames only from this server (default-src 'self'), no plugins, no form posts; scripts are blocked on saved
// pages by CSP and in the preview by the iframe sandbox (no allow-scripts).
export const UI_CSP = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; img-src 'self' https: data: blob:; media-src https: data:; font-src https: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline' https:; img-src https: data:; media-src https: data:; font-src https: data:; base-uri 'none'; form-action 'none'";

function readBody(req: IncomingMessage, max = 256_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', (d) => {
      s += d;
      if (s.length > max) reject(new Error('request too large'));
    });
    req.on('end', () => resolve(s));
    req.on('error', reject);
  });
}
const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const sse = (res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
  return (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
};

// ---------- saved chats ----------
const ID = /^[0-9a-f]{8}$/;
const dirOf = (id: string) => join(OUT, id);
const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : undefined);
const readJson = <T>(f: string): T | undefined => {
  const t = read(f);
  if (t === undefined) return undefined;
  try {
    return JSON.parse(t) as T;
  } catch {
    return undefined;
  }
};
/** Turn files of a side: hp = n.hpx / n.page.hpx / n.html / n.json, plain = n.plain.txt / n.plain.html / n.plain.json. */
const fileOf = (side: SideId, n: number, ext: 'reply' | 'page' | 'html' | 'json') =>
  side === 'hp' ? `${n}.${{ reply: 'hpx', page: 'page.hpx', html: 'html', json: 'json' }[ext]}` : `${n}.plain.${{ reply: 'txt', page: 'txt', html: 'html', json: 'json' }[ext]}`;

function saveConv(c: Conv) {
  mkdirSync(dirOf(c.id), { recursive: true });
  const sides = Object.fromEntries(Object.entries(c.sides).map(([k, s]) => [k, { sessionId: s.sessionId, turns: s.turns, costSoFar: s.costSoFar }]));
  const { id, kit, compare, title, created, updated, messages, readOnly } = c;
  writeFileSync(join(dirOf(c.id), 'conv.json'), JSON.stringify({ id, kit, compare, title, created, updated, messages, sides, ...(readOnly ? { readOnly } : {}) }, null, 2));
}

/** Turn numbers saved for a side (gaps = a turn that was stopped or failed). */
function savedTurns(id: string, side: SideId): number[] {
  const re = side === 'hp' ? /^(\d+)\.json$/ : /^(\d+)\.plain\.json$/;
  if (!existsSync(dirOf(id))) return [];
  return readdirSync(dirOf(id))
    .map((f) => f.match(re)?.[1])
    .filter((x): x is string => !!x)
    .map(Number)
    .sort((a, b) => a - b);
}

/** The hp side's current page: the last turn's full hp+ (rebuilt from the replies when an older chat did not save it). */
function lastDocOf(id: string, kit: ChatKit): string | undefined {
  let doc: string | undefined;
  for (const n of savedTurns(id, 'hp')) {
    const page = read(join(dirOf(id), fileOf('hp', n, 'page')));
    const reply = read(join(dirOf(id), fileOf('hp', n, 'reply')));
    if (page !== undefined) doc = page;
    else if (reply !== undefined) doc = renderReply(reply, kit, true, doc).doc;
  }
  return doc;
}

/**
 * A chat saved before chats were saved has no session id: find its Claude session among the transcripts of the
 * chat's working folder (first user message = the chat's first message, started before its first turn was saved).
 */
function findSession(first: string, savedAt: number): string | undefined {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  const cwdKey = CHAT_CWD.replace(/[^A-Za-z0-9]/g, '-');
  if (!existsSync(projects)) return undefined;
  let best: { id: string; at: number } | undefined;
  for (const d of readdirSync(projects).filter((d) => d.endsWith(cwdKey.slice(-40)) || d.endsWith('-hp-chat-cwd'))) {
    for (const f of readdirSync(join(projects, d)).filter((f) => f.endsWith('.jsonl'))) {
      const text = readFileSync(join(projects, d, f), 'utf8').slice(0, 400_000);
      for (const line of text.split('\n')) {
        let e: { type?: string; timestamp?: string; message?: { content?: unknown } };
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (e.type !== 'user') continue;
        const c = e.message?.content;
        const said = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: { text?: string }) => b.text ?? '').join('') : '';
        const at = Date.parse(e.timestamp ?? '');
        if (said.startsWith(first) && at <= savedAt && (!best || at > best.at)) best = { id: f.replace(/\.jsonl$/, ''), at };
        break;
      }
    }
  }
  return best?.id;
}

/** A chat from disk (or memory): conv.json, or an older folder of turn files without one. */
function loadConv(id: string): Conv | undefined {
  if (!ID.test(id)) return undefined;
  const live = convs.get(id);
  if (live) return live;
  const dir = dirOf(id);
  const saved = readJson<Omit<Conv, 'sides'> & { sides: Partial<Record<SideId, Side>> }>(join(dir, 'conv.json'));
  let c: Conv;
  if (saved) c = { ...saved, sides: Object.fromEntries(Object.entries(saved.sides).map(([k, s]) => [k, { ...s }])) };
  else {
    const turns = savedTurns(id, 'hp');
    if (!turns.length) return undefined;
    const metas = turns.map((n) => readJson<{ kit: string; message: string; stats?: { costUsd?: number } }>(join(dir, fileOf('hp', n, 'json'))));
    const kit = metas[0]?.kit ?? 'web';
    const messages: string[] = [];
    turns.forEach((n, i) => (messages[n - 1] = metas[i]?.message ?? ''));
    const savedAt = statSync(join(dir, fileOf('hp', turns[0], 'json'))).mtimeMs;
    const sessionId = findSession(messages[turns[0] - 1], savedAt);
    const costSoFar = metas.reduce((s, m) => s + (m?.stats?.costUsd ?? 0), 0);
    const created = new Date(savedAt).toISOString();
    const updated = new Date(statSync(join(dir, fileOf('hp', turns[turns.length - 1], 'json'))).mtimeMs).toISOString();
    c = { id, kit, compare: false, title: titleOf(messages[turns[0] - 1]), created, updated, messages, sides: { hp: { sessionId, turns: turns[turns.length - 1], costSoFar } } };
    if (!sessionId) c.readOnly = 'This chat was made before chats were saved and its Claude session was not found: you can view it, not continue it.';
    saveConv(c);
  }
  if (!KIT_IDS.includes(c.kit as never)) return undefined;
  if (c.sides.hp) c.sides.hp.lastDoc = lastDocOf(id, getKit(c.kit));
  convs.set(id, c);
  return c;
}

const titleOf = (message: string) => message.replace(/^#+\s*/, '').split('\n').find((l) => l.trim())?.trim().slice(0, 90) ?? 'chat';

function listChats() {
  if (!existsSync(OUT)) return [];
  return readdirSync(OUT)
    .filter((id) => ID.test(id))
    .flatMap((id) => {
      const saved = convs.get(id) ?? readJson<Conv>(join(dirOf(id), 'conv.json'));
      const hp = savedTurns(id, 'hp');
      if (!saved && !hp.length) return [];
      const meta = (side: SideId, n: number) => readJson<{ kit?: string; message?: string; stats?: { costUsd?: number | null } }>(join(dirOf(id), fileOf(side, n, 'json')));
      const cost = (side: SideId) => savedTurns(id, side).reduce((s, n) => s + (meta(side, n)?.stats?.costUsd ?? 0), 0);
      const first = hp.length ? meta('hp', hp[0]) : undefined;
      const updated = saved?.updated ?? (hp.length ? new Date(statSync(join(dirOf(id), fileOf('hp', hp[hp.length - 1], 'json'))).mtimeMs).toISOString() : '');
      return [{ id, kit: saved?.kit ?? first?.kit ?? 'web', compare: !!saved?.compare, title: saved?.title ?? titleOf(first?.message ?? ''), updated, turns: Math.max(saved?.messages.length ?? 0, hp.length ? hp[hp.length - 1] : 0), costHp: cost('hp'), costPlain: saved?.compare ? cost('plain') : null }];
    })
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Everything the UI needs to show a saved chat again. */
function chatData(c: Conv) {
  const dir = dirOf(c.id);
  const sideTurn = (side: SideId, n: number) => {
    const meta = readJson<{ stats: unknown; problems: string[]; say: string[] }>(join(dir, fileOf(side, n, 'json')));
    const html = read(join(dir, fileOf(side, n, 'html')));
    if (!meta || html === undefined) return undefined;
    return { html, src: read(join(dir, fileOf(side, n, 'reply'))) ?? '', stats: meta.stats, problems: meta.problems ?? [], say: meta.say ?? [] };
  };
  const turns = c.messages.map((message, i) => ({ n: i + 1, message, hp: sideTurn('hp', i + 1), plain: c.compare ? sideTurn('plain', i + 1) : undefined }));
  return { id: c.id, kit: c.kit, compare: c.compare, title: c.title, readOnly: c.readOnly ?? null, turns };
}

// ---------- one turn of one side ----------
async function turn(req: IncomingMessage, res: ServerResponse) {
  const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
  const message = String(body.message ?? '').trim();
  const model = MODELS.some((m) => m.id === body.model) ? String(body.model) : 'opus';
  const effort = EFFORTS.includes(String(body.effort)) ? String(body.effort) : undefined;
  const sideId: SideId = body.side === 'plain' ? 'plain' : 'hp';
  if (!message) return json(res, 400, { error: 'empty message' });
  let conv = typeof body.conv === 'string' ? loadConv(body.conv) : undefined;
  if (!conv) conv = newConv(String(body.kit), !!body.compare);
  if (conv.readOnly) return json(res, 409, { error: conv.readOnly });
  if (sideId === 'plain' && !conv.compare) return json(res, 400, { error: 'this chat is not in compare mode' });
  const c = conv;
  const side = (c.sides[sideId] ??= { turns: 0 });
  if (side.busy) return json(res, 409, { error: 'this chat is still answering' });
  const kit = getKit(c.kit);
  const n = ++side.turns;
  c.messages[n - 1] ??= message;
  if (n === 1 && !c.title) c.title = titleOf(message);
  const ac = new AbortController();
  side.busy = ac;

  const send = sse(res);
  let finished = false;
  res.on('close', () => {
    if (!finished) ac.abort();
  });
  send('start', { conv: c.id, n, kit: kit.id, model, side: sideId });

  const t0 = Date.now();
  let text = '';
  let firstText = 0;
  let firstPaint = 0;
  let thinking = 0;
  let lastThinkSent = 0;
  let lastPaint = 0;
  let lastHtml = '';
  let lastSay = '';
  let timer: NodeJS.Timeout | null = null;
  const paint = () => {
    timer = null;
    lastPaint = Date.now();
    try {
      const r = sideId === 'hp' ? renderReply(text, kit, false, side.lastDoc) : renderPlain(text, kit, false);
      const say = r.say.join('\n');
      if (say !== lastSay) send('say', { say: r.say });
      lastSay = say;
      // nothing to show until the body starts: an edit keeps the previous page on screen meanwhile
      if (r.html !== lastHtml && r.hasBody) {
        if (!firstPaint) firstPaint = Date.now() - t0;
        send('page', { html: r.html });
        lastHtml = r.html;
      }
    } catch {
      // a half-written document that cannot render yet: keep the last good page
    }
  };

  try {
    let picked: Picked | undefined;
    let r: TurnResult;
    const events = {
      onInit: (e: { model: string; apiKeySource: string }) => send('init', { model: e.model, auth: e.apiKeySource }),
      onRestart: () => {
        text = '';
        firstText = 0;
        send('restart', {});
      },
      onThinking: (d: string) => {
        thinking += d.length;
        if (Date.now() - lastThinkSent > 300) {
          lastThinkSent = Date.now();
          send('thinking', { chars: thinking });
        }
      },
      onText: (d: string) => {
        if (!firstText) firstText = Date.now() - t0;
        text += d;
        send('delta', { d });
        if (!timer) timer = setTimeout(paint, Math.max(0, PAINT_MS - (Date.now() - lastPaint)));
      },
    };
    if (sideId === 'hp') {
      const mcp = kit.search ? await searchTool(kit.id) : undefined;
      // the few library entries this request needs, picked before the page turn (no lookups mid-page, so it streams)
      if (kit.route) {
        send('status', { text: 'picking components…' });
        picked = await pickEntries(message, kit.id, undefined, ac.signal).catch(() => undefined);
        if (ac.signal.aborted) throw new Error('stopped');
        if (picked) send('status', { text: picked.names.length ? `using ${picked.names.join(', ')}` : 'no components needed' });
      }
      const asked = picked ? withPicked(message, picked) : message;
      r = await runTurn({ mcp, prompt: asked, system: kit.system, model, effort, resume: side.sessionId, signal: ac.signal }, events);
    } else {
      r = await runTurn({ prompt: message, system: plainSystem(kit.id), model, effort, resume: side.sessionId, signal: ac.signal }, events);
    }
    if (timer) clearTimeout(timer);
    if (r.isError) throw new Error(r.text || 'Claude returned an error');
    side.sessionId = r.sessionId;
    const costBefore = side.costSoFar ?? 0; // the CLI's cost is the session's running total
    if (r.costUsd !== null) side.costSoFar = r.costUsd;
    const reply = r.text || text;
    const common = {
      side: sideId,
      model: r.model,
      auth: r.apiKeySource,
      wallMs: Date.now() - t0,
      apiMs: r.durationMs,
      firstTextMs: firstText,
      firstPaintMs: firstPaint,
      outputTokens: r.usage.output,
      modelTurns: r.turns,
      toolCalls: r.toolCalls,
      thinkingTokens: r.usage.thinking,
      inputTokens: r.usage.input + r.usage.cacheWrite + r.usage.cacheRead,
      cacheReadTokens: r.usage.cacheRead,
      // the CLI's total_cost_usd is the session's running total: report this turn's part (+ the pick)
      costUsd: r.costUsd === null ? null : r.costUsd - costBefore + (picked?.costUsd ?? 0),
    };
    const dir = dirOf(c.id);
    mkdirSync(dir, { recursive: true });
    let done: { html: string; say: string[]; problems: string[]; stats: Record<string, unknown> };
    if (sideId === 'hp') {
      const final = renderReply(reply, kit, true, side.lastDoc);
      side.lastDoc = final.doc;
      const stats = { ...common, picked: picked?.names, pickMs: picked?.ms, hpChars: final.written.length, keptChars: final.doc.length - final.written.length, htmlChars: final.typed.length };
      writeFileSync(join(dir, fileOf('hp', n, 'reply')), reply);
      writeFileSync(join(dir, fileOf('hp', n, 'page')), final.doc);
      writeFileSync(join(dir, fileOf('hp', n, 'html')), final.html);
      done = { html: final.html, say: final.say, problems: final.problems, stats };
    } else {
      const final = renderPlain(reply, kit, true);
      // a reply with no page (a question back) keeps the page as it was, like the hp+ side
      const html = (!final.hasBody && n > 1 && read(join(dir, fileOf('plain', n - 1, 'html')))) || final.html;
      const stats = { ...common, typedChars: final.doc.length, htmlChars: final.html.length };
      writeFileSync(join(dir, fileOf('plain', n, 'reply')), reply);
      writeFileSync(join(dir, fileOf('plain', n, 'html')), html);
      done = { html, say: final.say, problems: final.problems, stats };
    }
    writeFileSync(join(dir, fileOf(sideId, n, 'json')), JSON.stringify({ kit: kit.id, side: sideId, message, stats: done.stats, problems: done.problems, say: done.say }, null, 2));
    send('done', { n, ...done });
  } catch (e) {
    if (timer) clearTimeout(timer);
    send('error', { message: ac.signal.aborted ? 'stopped' : (e as Error).message, partial: !!text });
  } finally {
    finished = true;
    side.busy = undefined;
    c.updated = now();
    saveConv(c);
    res.end();
  }
}

function newConv(kitId: string, compare: boolean): Conv {
  const kit = KIT_IDS.includes(kitId as never) ? kitId : 'web';
  let id = randomBytes(4).toString('hex');
  while (convs.has(id) || existsSync(dirOf(id))) id = randomBytes(4).toString('hex');
  const c: Conv = { id, kit, compare, title: '', created: now(), updated: now(), messages: [], sides: compare ? { hp: { turns: 0 }, plain: { turns: 0 } } : { hp: { turns: 0 } } };
  convs.set(id, c);
  return c;
}

// ---------- the library viewer ----------
function libEntries(kit: string) {
  const files = new Map(componentSources().map((s) => [s.text.match(/^@component (\S+)/m)?.[1] ?? '', s]));
  return catalog(kit).map((e) => {
    const f = e.kind === 'component' ? files.get(e.name) : undefined;
    return { ...e, file: f ? relative(join(HERE, '..', '..'), join(componentsDir(), f.file)) : `src/widgets/${e.kit}.hpx`, source: f?.text ?? null };
  });
}

/** Tells the page when a component or widget catalogue file changes (the viewer re-renders; the next turn sees it). */
function libWatch(res: ServerResponse) {
  const send = sse(res);
  send('ready', {});
  let t: NodeJS.Timeout | null = null;
  const changed = new Set<string>();
  const fire = (dir: string) => (_: string, f: string | null) => {
    if (f && !f.endsWith('.hpx')) return;
    changed.add(f ? join(dir, f) : dir);
    t ??= setTimeout(() => {
      t = null;
      reloadComponents();
      rebuildSearchTool();
      send('changed', { files: [...changed] });
      changed.clear();
    }, 150);
  };
  const watchers: FSWatcher[] = [];
  for (const [name, dir] of [['components', componentsDir()], ['widgets', join(SRC, 'widgets')]]) {
    try {
      watchers.push(watch(dir, { recursive: true }, fire(name)));
    } catch {
      // no such folder (a bundle): nothing to watch
    }
  }
  const ping = setInterval(() => send('ping', {}), 25_000);
  res.on('close', () => {
    clearInterval(ping);
    if (t) clearTimeout(t);
    for (const w of watchers) w.close();
  });
}

export function createChatServer() {
  const server = createServer(async (req, res) => {
    try {
      // DNS rebinding: only answer to our own host names
      const port = (server.address() as AddressInfo).port;
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(String(req.headers.host))) return json(res, 421, { error: 'wrong host' });
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': UI_CSP, 'cache-control': 'no-store' });
        return res.end(uiHtml());
      }
      const page = url.pathname.match(/^\/p\/([0-9a-f]{8})\/(\d{1,4})\.((?:plain\.)?html|hpx|plain\.txt)$/);
      if (req.method === 'GET' && page) {
        const f = join(OUT, page[1], `${page[2]}.${page[3]}`);
        if (!existsSync(f)) return json(res, 404, { error: 'not found' });
        const type = page[3].endsWith('html') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8';
        res.writeHead(200, { 'content-type': type, 'content-security-policy': PAGE_CSP, 'x-content-type-options': 'nosniff' });
        return res.end(readFileSync(f));
      }
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'POST' || req.headers['x-hpchat-token'] !== TOKEN) return json(res, 403, { error: 'forbidden' });
        if (url.pathname === '/api/turn') return await turn(req, res);
        const b = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
        if (url.pathname === '/api/new') {
          const c = newConv(String(b.kit), !!b.compare);
          return json(res, 200, { conv: c.id, kit: c.kit, compare: c.compare });
        }
        if (url.pathname === '/api/stop') {
          const c = convs.get(String(b.conv));
          for (const s of SIDES) if (!b.side || b.side === s) c?.sides[s]?.busy?.abort();
          return json(res, 200, { ok: true });
        }
        if (url.pathname === '/api/chats') return json(res, 200, { chats: listChats() });
        if (url.pathname === '/api/chat') {
          const c = loadConv(String(b.id));
          return c ? json(res, 200, chatData(c)) : json(res, 404, { error: 'no such chat' });
        }
        if (url.pathname === '/api/lib') return json(res, 200, { entries: libEntries(KIT_IDS.includes(b.kit as never) ? String(b.kit) : 'web') });
        if (url.pathname === '/api/lib/render') {
          const kit = getKit(KIT_IDS.includes(b.kit as never) ? String(b.kit) : 'web');
          const r = renderReply(String(b.hp ?? ''), kit, true);
          return json(res, 200, { html: r.html, problems: r.problems });
        }
        if (url.pathname === '/api/lib/watch') return libWatch(res);
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: (e as Error).message });
      else res.end();
    }
  });
  return server;
}

function listen(port: number, tries = 20): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createChatServer();
    server.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE' && tries > 0) resolve(listen(port + 1, tries - 1));
      else reject(e);
    });
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = await listen(Number(process.env.HPCHAT_PORT || 8791));
  const url = `http://127.0.0.1:${port}/`;
  console.log(`hp+ chat on ${url}  (Claude account: ${account()}; Ctrl+C to stop)`);
  if (!process.env.HPCHAT_NO_OPEN && process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
}
