// Automatic reuse for hp. Finds repeated structures (a line with its children, or an inline
// element) that differ only in attribute values and text, turns each into a macro whose slots hold
// what varies, and keeps what never varies inside the macro. Knows nothing about any page.
//
//   @macro sb                     line macro: hp lines, $1… are slots
//   .sb
//    span $1
//   @end
//   @inline tag <span class=tag>$1</span>
//    +sb Global, Fortune|3.37     a line call (at any indent)
//   text {{chip 4}} more          an inline call
//
// Lossless by construction: expandMacros(compressMacros(hp).text) === hp, checked before returning.

// | is also hp+'s argument separator and the cheapest separator in both tokenizers measured.
// Every slot value is split on |, so no value can contain it and splitting calls on | is exact.
export const SEP = '|';

interface Tpl {
  lits: string[]; // lits.length === vals.length + 1
  vals: string[];
}
type Inline =
  | { k: 'text'; v: string }
  | { k: 'el'; open: Tpl; name: string; kids: Inline[]; close: string }
  | { k: 'call'; name: string; args: string[] };
type Line = { k: 'line'; sel: Tpl; content: Inline[] | null; kids: Line[] } | { k: 'lcall'; name: string; args: string[] };

const VOID = new Set(['br', 'img', 'hr', 'input', 'wbr', 'meta', 'link', 'source', 'col', 'area', 'base', 'embed', 'track', 'param']);

/** Splits `s` into literal text and slot values, where `re` (with the d flag) marks values in group 1-3. */
function template(s: string, re: RegExp): Tpl {
  const lits: string[] = [];
  const vals: string[] = [];
  let at = 0;
  for (const m of s.matchAll(re)) {
    const g = [1, 2, 3].find((i) => m.indices![i]);
    if (!g) continue;
    const [a, b] = m.indices![g]!;
    lits.push(s.slice(at, a));
    vals.push(s.slice(a, b));
    at = b;
  }
  lits.push(s.slice(at));
  return { lits, vals };
}
const SEL_ATTR = /[\w:-]+=(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))/dg;
const TAG_ATTR = /\s[\w:-]+=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/dg;

/** First space outside [ ] and quotes: selector | content. */
function splitHead(s: string): [string, string | null] {
  let depth = 0;
  let q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = '';
    } else if (depth > 0 && (c === '"' || c === "'")) q = c;
    else if (c === '[') depth++;
    else if (c === ']') depth--;
    else if (c === ' ' && depth === 0) return [s.slice(0, i), s.slice(i + 1)];
  }
  return [s, null];
}

function parseInline(s: string): Inline[] {
  const root: Inline[] = [];
  const stack: Array<{ el: Extract<Inline, { k: 'el' }>; kids: Inline[] }> = [];
  const top = () => (stack.length ? stack[stack.length - 1].el.kids : root);
  for (const part of s.split(/(<\/?[A-Za-z][^<>]*>)/)) {
    if (!part) continue;
    const close = part.match(/^<\/([A-Za-z][\w-]*)\s*>$/);
    if (close) {
      const i = stack.map((x) => x.el.name).lastIndexOf(close[1].toLowerCase());
      if (i < 0) top().push({ k: 'text', v: part });
      else {
        stack.splice(i + 1); // unclosed inner elements keep close ''
        stack.pop()!.el.close = part;
      }
      continue;
    }
    const open = part.match(/^<([A-Za-z][\w-]*)/);
    if (open && part.startsWith('<') && part.endsWith('>')) {
      const name = open[1].toLowerCase();
      const el: Extract<Inline, { k: 'el' }> = { k: 'el', open: template(part, TAG_ATTR), name, kids: [], close: '' };
      top().push(el);
      if (!VOID.has(name) && !part.endsWith('/>')) stack.push({ el, kids: el.kids });
      continue;
    }
    top().push({ k: 'text', v: part });
  }
  return root;
}

function parseLines(lines: string[]): Line[] {
  const root: Line[] = [];
  const stack: Array<{ depth: number; kids: Line[] }> = [{ depth: -1, kids: root }];
  for (const l of lines) {
    const depth = l.length - l.trimStart().length;
    const [sel, content] = splitHead(l.slice(depth));
    const node: Line = { k: 'line', sel: template(sel, SEL_ATTR), content: content === null ? null : parseInline(content), kids: [] };
    while (stack[stack.length - 1].depth >= depth) stack.pop();
    if (depth !== stack[stack.length - 1].depth + 1) throw new Error(`indentation jumps at: ${l.slice(0, 60)}`);
    stack[stack.length - 1].kids.push(node);
    stack.push({ depth, kids: node.kids });
  }
  return root;
}

class Flat {
  lits = [''];
  vals: string[] = [];
  lit(s: string) {
    this.lits[this.lits.length - 1] += s;
  }
  val(v: string) {
    v.split(SEP).forEach((part, i) => {
      if (i) this.lit(SEP);
      this.vals.push(part);
      this.lits.push('');
    });
  }
  tpl(t: Tpl) {
    t.lits.forEach((l, i) => {
      this.lit(l);
      if (i < t.vals.length) this.val(t.vals[i]);
    });
  }
  text() {
    return this.lits.map((l, i) => l + (this.vals[i] ?? '')).join('');
  }
}

function flatInline(nodes: Inline[], f: Flat) {
  for (const n of nodes) {
    if (n.k === 'text') f.val(n.v);
    else if (n.k === 'call') {
      f.lit(`{{${n.name}${n.args.length ? ' ' : ''}`);
      n.args.forEach((a, i) => {
        if (i) f.lit(SEP);
        f.val(a);
      });
      f.lit('}}');
    } else {
      f.tpl(n.open);
      flatInline(n.kids, f);
      f.lit(n.close);
    }
  }
}

function flatLine(n: Line, depth: number, f: Flat) {
  const ind = ' '.repeat(depth);
  if (n.k === 'lcall') {
    f.lit(`${ind}+${n.name}${n.args.length ? ' ' : ''}`);
    n.args.forEach((a, i) => {
      if (i) f.lit(SEP);
      f.val(a);
    });
    f.lit('\n');
    return;
  }
  f.lit(ind);
  f.tpl(n.sel);
  if (n.content !== null) {
    f.lit(' ');
    flatInline(n.content, f);
  }
  f.lit('\n');
  for (const k of n.kids) flatLine(k, depth + 1, f);
}

interface Occ {
  arr: Array<Line | Inline>;
  idx: number;
  path: string;
  depth: number; // line depth (0 for inline: calls stay on their line)
  lines: number; // lines in the subtree (0 for inline)
  flat: Flat;
}

// Shared starts and ends become constant text in the macro, but only at a boundary: never inside a
// word or number (50, 51, 52 must not become "5" + $1), so the slots stay meaningful values.
const W = /[\p{L}\p{N}]/u;
function commonPrefix(vs: string[]): string {
  let p = vs[0];
  for (const v of vs) while (!v.startsWith(p)) p = p.slice(0, -1);
  while (p && vs.some((v) => W.test(p[p.length - 1]) && W.test(v[p.length] ?? ''))) p = p.slice(0, -1);
  return p;
}
function commonSuffix(vs: string[], max: number): string {
  let s = max > 0 ? vs[0].slice(vs[0].length - max) : '';
  for (const v of vs) while (!v.endsWith(s)) s = s.slice(1);
  while (s && vs.some((v) => W.test(s[0]) && W.test(v[v.length - s.length - 1] ?? ''))) s = s.slice(1);
  return s;
}
const esc$ = (s: string) => s.replace(/\$/g, '$$$$');

/** Builds the macro body and the call arguments for a group of same-shape occurrences. */
function design(occs: Occ[]): { body: string; args: string[][] } {
  const lits = occs[0].flat.lits;
  const nSlots = occs[0].flat.vals.length;
  const slotText: string[] = [];
  const argCols: string[][] = []; // one column per placeholder
  const bySig = new Map<string, number>();
  for (let i = 0; i < nSlots; i++) {
    const vs = occs.map((o) => o.flat.vals[i]);
    if (vs.every((v) => v === vs[0])) {
      slotText.push(esc$(vs[0]));
      continue;
    }
    const pre = commonPrefix(vs);
    const suf = commonSuffix(vs, Math.min(...vs.map((v) => v.length)) - pre.length);
    const col = vs.map((v) => v.slice(pre.length, v.length - suf.length));
    const sig = JSON.stringify(col);
    let k = bySig.get(sig);
    if (k === undefined) {
      argCols.push(col);
      k = argCols.length;
      bySig.set(sig, k);
    }
    slotText.push(`${esc$(pre)}$${k}\u0000${esc$(suf)}`);
  }
  let body = '';
  lits.forEach((l, i) => {
    body += esc$(l);
    if (i < nSlots) body += slotText[i];
  });
  // $1 followed by a digit would read as $10: brace those.
  body = body.replace(/\$(\d+)\u0000(?=\d)/g, '${$1}').replace(/\u0000/g, '');
  return { body, args: occs.map((_, j) => argCols.map((c) => c[j])) };
}

function baseName(body: string, kind: 'line' | 'inline', used: Set<string>): string {
  const sel = body.match(/^ *[a-z0-9]*\.([A-Za-z][\w-]*)/);
  const cls = body.match(/class="?([A-Za-z][\w-]*)/);
  const m = (kind === 'line' ? sel ?? cls : cls ?? sel) ?? body.match(/^ *<?([a-z][a-z0-9]*)/);
  const base = (m?.[1] ?? 'm').replace(/[^A-Za-z0-9]/g, '').slice(0, 5).toLowerCase() || 'm';
  let name = base;
  for (let i = 2; used.has(name); i++) name = `${base}${i}`;
  used.add(name);
  return name;
}

export interface MacroResult {
  text: string;
  /** Macro definitions only, to count separately. */
  defs: string;
  macros: Array<{ name: string; kind: 'line' | 'inline'; uses: number; saved: number }>;
}

/** Splits an hp page into what macros may touch (the body lines) and what they leave alone. */
function regions(hp: string): { head: string[]; body: string[]; tail: string[] } {
  const lines = hp.replace(/\n$/, '').split('\n');
  let i = 0;
  const head: string[] = [];
  while (i < lines.length && (lines[i].startsWith('@') || lines[i] === '')) {
    if (lines[i] === '@css') {
      while (i < lines.length && lines[i] !== '@end') head.push(lines[i++]);
    }
    head.push(lines[i++]);
  }
  const stop = lines.length;
  return { head, body: lines.slice(i, stop), tail: lines.slice(stop) };
}

export function compressMacros(hp: string, opts: { minSaving?: number; maxMacros?: number; cost?: (s: string) => number } = {}): MacroResult {
  const { head, body, tail } = regions(hp);
  const bodyText = body.join('\n');
  for (const bad of ['{{', '}}']) if (bodyText.includes(bad)) throw new Error(`page body already contains "${bad}"`);
  if (body.some((l) => /^ *\+/.test(l))) throw new Error('page body has a line starting with +');
  const tree = parseLines(body);
  const used = new Set<string>();
  const defs: string[] = [];
  const macros: MacroResult['macros'] = [];
  const minSaving = opts.minSaving ?? 8;
  // What a macro is worth is measured in `cost` units: characters by default, tokens when given a tokenizer.
  const cost = opts.cost ?? ((t: string) => t.length);

  for (let round = 0; round < (opts.maxMacros ?? 400); round++) {
    const groups = new Map<string, Occ[]>();
    const add = (kind: string, o: Occ) => {
      const key = kind + o.flat.lits.join('\u0001');
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(o);
    };
    const walkInline = (arr: Inline[], path: string) =>
      arr.forEach((n, idx) => {
        if (n.k !== 'el') return;
        const f = new Flat();
        flatInline([n], f);
        add('I', { arr, idx, path: `${path}/${idx}`, depth: 0, lines: 0, flat: f });
        walkInline(n.kids, `${path}/${idx}`);
      });
    const walkLines = (arr: Line[], depth: number, path: string) =>
      arr.forEach((n, idx) => {
        if (n.k !== 'line') return;
        const f = new Flat();
        flatLine(n, 0, f);
        const lines = f.text().split('\n').length - 1;
        add('L', { arr, idx, path: `${path}/${idx}`, depth, lines, flat: f });
        if (n.content) walkInline(n.content, `${path}/${idx}c`);
        walkLines(n.kids, depth + 1, `${path}/${idx}`);
      });
    walkLines(tree, 0, '');

    let best: { kind: 'line' | 'inline'; occs: Occ[]; body: string; args: string[][]; saving: number } | null = null;
    for (const [key, all] of groups) {
      // a shape nested inside another copy of itself counts once
      const occs: Occ[] = [];
      for (const o of all) if (!occs.some((p) => o.path.startsWith(`${p.path}/`) || o.path.startsWith(`${p.path}c`))) occs.push(o);
      if (occs.length < 2) continue;
      const kind = key[0] === 'L' ? 'line' : 'inline';
      const { body: mbody, args } = design(occs);
      const def = kind === 'line' ? `@macro xxxx\n${mbody}@end\n` : `@inline xxxx ${mbody}\n`;
      let saving = -cost(def);
      occs.forEach((o, j) => {
        const ind = ' '.repeat(o.depth);
        const original = o.flat.text().replace(/^(?=.)/gm, ind);
        const a = args[j].length ? ` ${args[j].join(SEP)}` : '';
        saving += cost(original) - cost(kind === 'line' ? `${ind}+xxxx${a}\n` : `{{xxxx${a}}}`);
      });
      if (!best || saving > best.saving) best = { kind, occs, body: mbody, args, saving };
    }
    if (!best || best.saving < minSaving) break;

    const name = baseName(best.body, best.kind, used);
    defs.push(best.kind === 'line' ? `@macro ${name}\n${best.body}@end` : `@inline ${name} ${best.body}`);
    best.occs.forEach((o, j) => {
      o.arr[o.idx] = best!.kind === 'line' ? { k: 'lcall', name, args: best!.args[j] } : { k: 'call', name, args: best!.args[j] };
    });
    macros.push({ name, kind: best.kind, uses: best.occs.length, saved: best.saving });
  }

  const f = new Flat();
  for (const n of tree) flatLine(n, 0, f);
  const out = [...head, ...defs, f.text().replace(/\n$/, ''), ...tail].join('\n') + (hp.endsWith('\n') ? '\n' : '');
  const back = expandMacros(out);
  if (back !== hp) {
    let i = 0;
    while (back[i] === hp[i]) i++;
    throw new Error(`macro round trip differs at char ${i}: ${JSON.stringify(hp.slice(i - 30, i + 30))} vs ${JSON.stringify(back.slice(i - 30, i + 30))}`);
  }
  return { text: out, defs: defs.join('\n'), macros };
}

/** Splits call arguments on SEP, but not inside a nested {{…}}. */
function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith('{{', i)) {
      depth++;
      cur += '{{';
      i++;
    } else if (s.startsWith('}}', i) && depth > 0) {
      depth--;
      cur += '}}';
      i++;
    } else if (s[i] === SEP && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += s[i];
  }
  out.push(cur);
  return out;
}

/**
 * Fills $1 $2 … (or ${1}) with the call's arguments. Only the macro's own slots count: $1..$k where all of them appear
 * in its body; any other $N stays as written ("From $9 per seat"). $$ is a literal $.
 */
const subst = (body: string, args: string[], slots = Infinity) =>
  body.replace(/\$(\$|\{\d+\}|\d+)/g, (all, g: string) => {
    if (g === '$') return '$';
    const n = Number(g.replace(/[{}]/g, ''));
    return n >= 1 && n <= slots ? (args[n - 1] ?? '') : all;
  });
/** k for $1..$k all present in a macro body (its slots). */
const slotCount = (body: string) => {
  let k = 0;
  while (new RegExp(`\\$(\\{${k + 1}\\}|${k + 1}(?!\\d))`).test(body)) k++;
  return k;
};

/** Macros → plain hp. Unknown macro names are left as they are, so render() reports them. */
export function expandMacros(z: string): string {
  return expandMacrosMapped(z).text;
}

/** expandMacros, plus for every output line the 1-based source line it came from (a macro call's line for its body). */
export function expandMacrosMapped(z: string): { text: string; origin: number[]; problems: string[] } {
  const problems: string[] = [];
  const lines = z.replace(/\n$/, '').split('\n');
  const lmac = new Map<string, string[]>();
  const imac = new Map<string, string>();
  const keep: Array<[string, number]> = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l === '@css') {
      while (i < lines.length && lines[i] !== '@end') keep.push([lines[i], ++i]);
      if (i < lines.length) keep.push([lines[i], ++i]);
    } else if (l.startsWith('@macro ')) {
      const name = l.slice(7).trim();
      const at = i + 1;
      let e = i + 1;
      while (e < lines.length && lines[e] !== '@end') e++;
      if (e >= lines.length) {
        // no @end: the rest of the page would become the macro; keep it as page content and say so
        problems.push(`line ${at}: @macro ${name} has no @end`);
        i++;
        continue;
      }
      lmac.set(name, lines.slice(i + 1, e));
      i = e + 1;
    } else if (l.startsWith('@inline ')) {
      const sp = l.indexOf(' ', 8);
      imac.set(sp < 0 ? l.slice(8) : l.slice(8, sp), sp < 0 ? '' : l.slice(sp + 1));
      i++;
    } else keep.push([lines[i], ++i]);
  }
  const out: string[] = [];
  const origin: number[] = [];
  const inlineExpand = (l: string) => {
    const re = /\{\{([A-Za-z0-9_-]+)(?: ((?:(?!\{\{|\}\}).)*))?\}\}/;
    for (let guard = 0; guard < 10000; guard++) {
      const m = l.match(re);
      if (!m || !imac.has(m[1])) break;
      const body = imac.get(m[1])!;
      l = l.slice(0, m.index) + subst(body, m[2] === undefined ? [] : splitArgs(m[2]), slotCount(body)) + l.slice(m.index! + m[0].length);
    }
    return l;
  };
  const lineExpand = (l: string, at: number, depth = 0) => {
    const m = l.match(/^( *)\+([A-Za-z0-9_-]+)(?: (.*))?$/);
    if (!m || !lmac.has(m[2]) || depth > 50) {
      out.push(inlineExpand(l));
      origin.push(at);
      return;
    }
    const args = m[3] === undefined ? [] : splitArgs(m[3]);
    const body = lmac.get(m[2])!;
    const slots = slotCount(body.join('\n'));
    for (const b of body) lineExpand(m[1] + subst(b, args, slots), at, depth + 1);
  };
  let region: 'head' | 'body' | 'tail' = 'head';
  let inCss = false;
  for (const [l, at] of keep) {
    if (l === '@css') inCss = true;
    if (region === 'head' && !inCss && !l.startsWith('@') && l !== '') region = 'body';
    if (region === 'body') lineExpand(l, at);
    else {
      out.push(l);
      origin.push(at);
    }
    if (l === '@end') inCss = false;
  }
  return { text: out.join('\n') + (z.endsWith('\n') ? '\n' : ''), origin, problems };
}
