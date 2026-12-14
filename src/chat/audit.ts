// Audits saved chat replies for what a reader would never notice from the problem list:
//   lost  — words the model wrote that are not in the rendered page (silently dropped text)
//   html  — elements the browser has to repair (stray end tags, unclosed elements)
//   js    — <script> / on…= / javascript: left in the page
//   ids   — the same id twice
//   links — label[for], a[href=#…] pointing at no id; radio buttons without a group name
//   npx tsx src/chat/audit.ts [folders… default out/chat out/ab/*]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Parser } from 'htmlparser2';
import { getKit } from './kits.js';
import { renderReply, splitReply } from './reply.js';

export interface Audit {
  file: string;
  problems: number;
  lost: string[];
  html: string[];
  js: string[];
  ids: string[];
  links: string[];
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param']);
// elements whose end tag the HTML parser may leave out on purpose
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'option', 'optgroup', 'rt', 'rp', 'colgroup', 'caption']);

/** Visible text of a page (no style/script, entities decoded) and its structure faults. */
export function pageFacts(html: string): { text: string; faults: string[]; ids: string[]; js: string[]; links: string[] } {
  const faults: string[] = [];
  const refs: string[] = [];
  const links: string[] = [];
  const js: string[] = [];
  const seen = new Map<string, number>();
  const stack: string[] = [];
  const selfClosed: boolean[] = [];
  let text = '';
  let skip = 0;
  // eslint-disable-next-line prefer-const
  let p: Parser;
  p = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'style' || (name === 'script' && !/json/.test(attrs.type ?? ''))) skip++;
        if (name === 'script' && !/json/.test(attrs.type ?? '')) js.push('<script>');
        for (const [k, v] of Object.entries(attrs)) {
          if (/^on/i.test(k)) js.push(`${name}[${k}]`);
          if ((k === 'href' || k === 'src') && /^\s*javascript:/i.test(v)) js.push(`${name}[${k}=javascript:]`);
          if (k === 'id') seen.set(v, (seen.get(v) ?? 0) + 1);
        }
        if (name === 'label' && attrs.for) refs.push(`label[for=${attrs.for}]`);
        if (name === 'a' && /^#[\w-]+$/.test(attrs.href ?? '')) refs.push(`a[href=${attrs.href}]`);
        if (name === 'input' && attrs.type === 'radio' && !attrs.name) links.push(`radio${attrs.id ? `#${attrs.id}` : ''} without name`);
        if (!VOID.has(name)) {
          stack.push(name);
          selfClosed.push(html[p.endIndex - 1] === '/'); // <path … /> in svg
        }
      },
      ontext(t) {
        if (!skip) text += `${t} `;
      },
      onclosetag(name, implied) {
        if (name === 'style' || name === 'script') skip = Math.max(0, skip - 1);
        if (VOID.has(name)) return;
        const at = stack.lastIndexOf(name);
        if (at < 0) {
          faults.push(`stray </${name}>`);
          return;
        }
        const flags = selfClosed.splice(at);
        stack.splice(at).forEach((open, k) => {
          if (open !== name && !OPTIONAL_END.has(open) && !flags[k]) faults.push(`<${open}> closed by </${name}>`);
        });
        if (implied && !OPTIONAL_END.has(name) && !flags[0]) faults.push(`<${name}> never closed`);
      },
    },
    { decodeEntities: true, recognizeSelfClosing: true },
  );
  p.write(html);
  p.end();
  // htmlparser2 drops an end tag with no open element without telling us: count tags as written
  const raw = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const count = new Map<string, number>();
  for (const m of raw.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g)) {
    const name = m[2].toLowerCase();
    if (VOID.has(name) || m[3]) continue;
    count.set(name, (count.get(name) ?? 0) + (m[1] ? -1 : 1));
  }
  for (const [name, n] of count) {
    if (n < 0) faults.push(`stray </${name}>`);
    else if (n > 0 && !OPTIONAL_END.has(name)) faults.push(`<${name}> never closed`);
  }
  for (const r of refs) {
    const id = r.match(/(?:for=|#)([\w-]+)\]$/)![1];
    if (!seen.has(id)) links.push(`${r} → no such id`);
  }
  return { text: text.replace(/\s+/g, ' '), faults, ids: [...seen].filter(([, n]) => n > 1).map(([id]) => `#${id}`), js, links };
}

/** Words of three or more letters the model wrote as text (not tags, attributes, CSS or widget settings). */
export function writtenWords(doc: string): string[] {
  const words: string[] = [];
  let open = false;
  let widget = '';
  for (const raw of doc.split('\n')) {
    const l = raw.trimStart();
    if (raw === '@css' || raw.startsWith('@macro ')) open = true;
    if (open) {
      if (raw === '@end') open = false;
      continue;
    }
    if (!l || l.startsWith('@') || l.startsWith('+')) continue; // macro calls: their args are checked after expansion
    let t = l;
    const name = l.split(/[ |]/)[0];
    if (/^[A-Z][A-Za-z]+$/.test(name) && l !== name && !l.startsWith('| ')) {
      widget = name;
      // widget line: its arguments are text, except flags/kinds/directions
      t = l.slice(name.length).split('|').filter((a) => !/^(true|false|null|horizontal|heat|down|right|info|tip|success|warn|danger|note)$/.test(a.trim())).join(' ');
    } else if (l.startsWith('| ')) {
      const cells = l.slice(2).split('|');
      // Diagram rows: id, to and style are not shown
      // Diagram rows: id, to and style are not shown; a Line chart shows only every n-th x label
      t = (widget === 'Diagram' ? [cells[1], cells[2]] : widget === 'Line' ? cells.slice(1) : cells).join(' ').replace(/^=\s/, '');
    } else if (l.startsWith('< ')) t = l.slice(2).replace(/<[^>]*>/g, ' ');
    else if (l.startsWith('~ ')) t = l.slice(2);
    else {
      widget = '';
      const m = l.match(/^[A-Za-z0-9-]*(?:[.#][\w-]+|\[(?:"[^"]*"|'[^']*'|[^\]])*\])*/);
      t = l.slice(m ? m[0].length : 0);
    }
    t = t.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, ' ').replace(/\bnull\b/g, ' ').replace(/<[^>]*>/g, ' ').replace(/\[\[[^\]]*\]\]/g, ' ').replace(/\{\{[^}]*\}\}/g, ' ').replace(/[*`\\]/g, '');
    for (const w of t.match(/[A-Za-z]{3,}/g) ?? []) words.push(w);
  }
  return words;
}

export function auditReply(file: string, text: string, kitId: string, prev?: string): Audit & { doc: string } {
  const kit = getKit(kitId);
  const r = renderReply(text, kit, true, prev);
  const f = pageFacts(r.html);
  const hay = f.text.toLowerCase();
  // words of the full page (kept blocks included) and of macro expansions
  const words = new Set([...writtenWords(r.doc), ...writtenWords(r.expanded)]);
  const lost = [...words].filter((w) => !hay.includes(w.toLowerCase()));
  return { file, problems: r.problems.length, lost, html: f.faults, js: f.js, ids: f.ids, links: [...new Set(f.links)], doc: r.doc };
}

/** Every reply under a chat folder (<conv>/<n>.hpx + json) or an A/B run (<arm>/<ask>-<n>.txt, hp+ arms only). */
export function auditFolder(dir: string): Audit[] {
  const out: Audit[] = [];
  const kids = readdirSync(dir).filter((d) => statSync(join(dir, d)).isDirectory());
  for (const d of kids) {
    const sub = join(dir, d);
    const chat = readdirSync(sub).filter((f) => /^\d+\.hpx$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b));
    if (chat.length) {
      let prev: string | undefined;
      for (const f of chat) {
        const meta = JSON.parse(readFileSync(join(sub, f.replace('.hpx', '.json')), 'utf8'));
        const a = auditReply(join(sub, f), readFileSync(join(sub, f), 'utf8'), meta.kit, prev);
        prev = a.doc;
        out.push(a);
      }
      continue;
    }
    if (d === 'html' || !/^v\d/.test(d)) continue;
    const asks = readdirSync(sub).filter((f) => /-\d+\.txt$/.test(f)).sort();
    const prevOf = new Map<string, string>();
    for (const f of asks) {
      const [ask] = f.split('-');
      const a = auditReply(join(sub, f), readFileSync(join(sub, f), 'utf8'), 'web', prevOf.get(ask));
      prevOf.set(ask, a.doc);
      out.push(a);
    }
  }
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const root = join(import.meta.dirname, '..', '..', 'out');
  const dirs = process.argv.slice(2).length
    ? process.argv.slice(2)
    : [join(root, 'chat'), ...(existsSync(join(root, 'ab')) ? readdirSync(join(root, 'ab')).map((d) => join(root, 'ab', d)).filter((d) => statSync(d).isDirectory() && d !== join(root, 'ab', 'v1')) : [])];
  const all = dirs.flatMap(auditFolder);
  let bad = 0;
  for (const a of all) {
    const issues = [a.lost.length && `lost ${a.lost.slice(0, 8).join(' ')}${a.lost.length > 8 ? ` +${a.lost.length - 8}` : ''}`, a.html.length && `html ${[...new Set(a.html)].slice(0, 4).join('; ')}`, a.js.length && `js ${a.js.join(' ')}`, a.ids.length && `dup ids ${a.ids.join(' ')}`, a.links.length && `links ${a.links.slice(0, 4).join('; ')}`].filter(Boolean);
    if (issues.length || a.problems) bad++;
    if (issues.length || a.problems) console.log(`${a.file.replace(root + '/', '')}  problems ${a.problems}  ${issues.join(' | ')}`);
  }
  const sum = (k: (a: Audit) => number) => all.reduce((x, a) => x + k(a), 0);
  console.log(`\n${all.length} replies, ${bad} with something: problems ${sum((a) => a.problems)}, lost words ${sum((a) => a.lost.length)}, html faults ${sum((a) => a.html.length)}, js ${sum((a) => a.js.length)}, dup ids ${sum((a) => a.ids.length)}, broken links/labels/radios ${sum((a) => a.links.length)}`);
}
