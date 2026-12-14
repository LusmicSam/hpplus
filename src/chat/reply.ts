// A model reply = optional "@say" lines for the chat + one hp+ document. While it streams, the
// document is cut to what can already be shown (open @css/@macro blocks closed, a half-written
// last line kept only when it is plain text) and rendered with renderDoc, many times a second.
// On a follow-up the model may write "@keep #id" for a block of its previous page it leaves as is;
// those lines are swapped for the previous page's block before rendering (expandKeeps).
import { dedentBlocks, renderDoc } from '../core/hpdoc.js';
import { KNOWN_TAGS } from '../core/dom.js';
import { hasPageLine, stripScripts } from '../core/render.js';
import { withComponents } from '../catalog.js';
import type { ChatKit } from './kits.js';
// follow-up edits are library code (the chat and the CLI's --prev share them); re-exported for older imports
import { applyEdits, hasBody, isEditReply } from '../core/edit.js';
export { applyEdits, hasBody, isEditReply };

export interface Rendered {
  html: string;
  /** Page HTML with the template CSS left out: what the model would have typed as HTML. */
  typed: string;
  say: string[];
  /** The full hp+ page (no @say lines, no fences, @keep lines filled in). */
  doc: string;
  /** What the model typed for the page: `doc` before @keep lines were filled in. */
  written: string;
  /** The plain hp the page was rendered from (macros and widgets expanded), for audits. */
  expanded: string;
  problems: string[];
  /** The body has begun (not just @title/@css/macros): only then is there something to show. */
  hasBody: boolean;
}

/** A top-level block of a page: "head" (all before the body) or one element with its children and the @css/@macro lines right before it. */
export interface PageBlock {
  keys: string[];
  lines: string[];
}

const SELECTOR = /^[A-Za-z0-9-]*(?:[.#][\w-]+|\[[^\]]*\])*/;
const keysOf = (line: string): string[] => {
  const sel = line.match(SELECTOR)![0];
  if (!sel) return [];
  const id = sel.match(/#([\w-]+)/);
  return id ? [`#${id[1]}`, sel] : [sel];
};

/** Splits a finished page into the blocks @keep can name. */
export function pageBlocks(doc: string): PageBlock[] {
  const lines = doc.replace(/\n+$/, '').split('\n');
  const out: PageBlock[] = [];
  let pending: string[] = [];
  let cur: PageBlock | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l === '@css' || l.startsWith('@macro ')) {
      for (; i < lines.length && lines[i] !== '@end'; i++) pending.push(lines[i]);
      if (i < lines.length) pending.push('@end');
    } else if (l.startsWith('@') || !l.trim()) pending.push(l);
    else if (l.startsWith(' ') && cur) cur.lines.push(...pending.splice(0), l);
    else {
      if (!out.length) out.push({ keys: ['head'], lines: pending.splice(0) });
      cur = { keys: keysOf(l), lines: [...pending.splice(0), l] };
      out.push(cur);
    }
  }
  if (pending.length) (out.length ? out[out.length - 1] : (out[0] = { keys: ['head'], lines: [] })).lines.push(...pending);
  return out;
}

/** The names the model can @keep, one per block, for the follow-up hint. */
export function keepNames(doc: string): string[] {
  return pageBlocks(doc).map((b) => b.keys[0] ?? '').filter(Boolean);
}

const macroDefs = (lines: string[]): Map<string, string[]> => {
  const m = new Map<string, string[]>();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('@macro ')) {
      const name = lines[i].slice(7).trim();
      const def: string[] = [];
      for (; i < lines.length && lines[i] !== '@end'; i++) def.push(lines[i]);
      m.set(name, [...def, '@end']);
    } else if (lines[i].startsWith('@inline ')) m.set(lines[i].slice(8).split(' ')[0], [lines[i]]);
  }
  return m;
};
const macroUses = (lines: string[]): string[] => [
  ...new Set(lines.flatMap((l) => [...(l.match(/^ *\+([A-Za-z0-9-]+)/)?.slice(1) ?? []), ...[...l.matchAll(/\{\{([A-Za-z0-9-]+)/g)].map((m) => m[1])])),
];

/**
 * Fills in "@keep ref" lines from the previous page. ref = head, #id, a selector as written
 * (footer, header.hero) or a range a..b of top-level blocks; several refs may share a line.
 * An indented "@keep #id" brings back that element (from any depth) at the line's indent.
 * Macros a kept block calls come along when the new page does not define them.
 */
export function expandKeeps(doc: string, prev: string | undefined): { doc: string; problems: string[]; origin: number[] } {
  if (!/^ *@keep\b/m.test(doc)) return { doc, problems: [], origin: doc.split('\n').map((_, k) => k + 1) };
  const problems: string[] = [];
  const blocks = prev ? pageBlocks(prev) : [];
  const prevLines = prev ? prev.split('\n') : [];
  const defs = macroDefs(prevLines);
  // lines inside @css / @macro blocks are not elements (a CSS rule "#plan{…}" must not match)
  const inBlock: boolean[] = [];
  let open = false;
  for (const x of prevLines) {
    if (x === '@css' || x.startsWith('@macro ')) open = true;
    inBlock.push(open || x.startsWith('@'));
    if (x === '@end') open = false;
  }
  const out: string[] = [];
  const origin: number[] = []; // written line of each output line
  const lines = doc.split('\n');
  let cur = 0;
  const push = (...ls: string[]) => {
    out.push(...ls);
    for (const _ of ls) origin.push(cur);
  };
  const find = (ref: string): number => {
    const hits = blocks.flatMap((b, i) => (b.keys.includes(ref) ? [i] : []));
    if (hits.length > 1) problems.push(`@keep ${ref}: ${hits.length} blocks match; give them ids`);
    return hits.length ? hits[0] : -1;
  };
  const bring = (block: string[]) => {
    const have = macroDefs(out.concat(lines, block));
    for (const name of macroUses(block)) if (!have.has(name) && defs.has(name)) push(...defs.get(name)!);
    push(...block);
  };
  lines.forEach((l, at) => {
    cur = at + 1;
    const m = l.match(/^( *)@keep\s+(.*)$/);
    if (!m) return void push(l);
    if (!prev) return void problems.push(`line ${at + 1}: @keep needs a previous page`);
    const ind = m[1];
    for (const ref of m[2].trim().split(/\s+/)) {
      const [a, b] = ref.split('..');
      if (ind) {
        // an element inside a block: its line and the deeper lines under it
        const id = a.startsWith('#') ? a.slice(1) : '';
        const i = id ? prevLines.findIndex((x, k) => !inBlock[k] && (x.trimStart().match(SELECTOR)?.[0] ?? '').split(/(?=[.#[])/).includes(`#${id}`)) : -1;
        if (i < 0) {
          problems.push(`line ${at + 1}: @keep ${ref}: no element with that id on the previous page`);
          continue;
        }
        const d = prevLines[i].length - prevLines[i].trimStart().length;
        let j = i + 1;
        while (j < prevLines.length && (!prevLines[j].trim() || prevLines[j].length - prevLines[j].trimStart().length > d)) j++;
        bring(prevLines.slice(i, j).map((x) => (x.trim() ? ind + x.slice(d) : x)));
        continue;
      }
      const i = find(a);
      const j = b === undefined ? i : find(b);
      if (i < 0 || j < 0 || j < i) {
        problems.push(`line ${at + 1}: @keep ${ref}: ${i < 0 ? a : j < 0 ? b : ref} is not a block of the previous page`);
        continue;
      }
      for (let k = i; k <= j; k++) bring(blocks[k].lines);
    }
  });
  return { doc: out.join('\n'), problems, origin };
}


/** Splits the chat lines from the document and drops code fences the model may add anyway. */
/** Could this line be hp+ (a directive, a selector with a real tag, a widget, a macro call, raw HTML, a row)? */
export function looksLikeHp(line: string, widgets?: Set<string>): boolean {
  const t = line.trimStart();
  if (!t) return false;
  // "< raw" or a real HTML/SVG tag; <invoke>/<parameter> (a tool call typed as text) is not a page
  if (t.startsWith('<')) {
    const tag = /^<\/?([a-zA-Z][\w-]*)/.exec(t)?.[1];
    return t.startsWith('< ') || t.startsWith('<!--') || (!!tag && KNOWN_TAGS.has(tag.toLowerCase()));
  }
  if (/^[@+|~]/.test(t)) return true;
  if (/^[.#][\w-]/.test(t) || t.startsWith('[')) return true;
  const w = t.split(/[ |.#[]/)[0];
  if (widgets?.has(w)) return true;
  return /^[a-z]/.test(w) && KNOWN_TAGS.has(w) && (t.length === w.length || /[ .#[]/.test(t[w.length]));
}

/**
 * Splits the chat lines from the document and drops code fences the model may add anyway. Words before the page
 * starts ("I'll start by…", commands it cannot run) are chat, not page: they go with the @say lines.
 */
export function splitReply(text: string, widgets?: Set<string>): { say: string[]; doc: string; offset: number } {
  const say: string[] = [];
  const keep: string[] = [];
  let offset = 0; // lines before the document starts (@say lines, a fence, blank lines, chat words)
  let started = false;
  for (const l of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^@say\b/.test(l)) {
      say.push(l.slice(4).trim());
      if (!keep.length) offset++;
    } else if (/^\s*```/.test(l)) {
      if (!keep.length) offset++;
    } else if (!started && l.trim() && !looksLikeHp(l, widgets)) {
      say.push(l.trim());
      offset++;
    } else {
      if (l.trim()) started = true;
      keep.push(l);
    }
  }
  while (keep.length && !keep[0].trim()) {
    keep.shift();
    offset++;
  }
  return { say, doc: keep.join('\n'), offset };
}

const SELECTOR_DONE = /^[A-Za-z0-9-]*(?:[.#][\w-]+|\[[^\]]*\])*[ ]/;

/** The part of a half-written document that can be rendered now. */
export function streamable(doc: string, widgets: Set<string>): string {
  const nl = doc.lastIndexOf('\n');
  let done = doc.slice(0, nl + 1);
  let tail = doc.slice(nl + 1);
  let open = '';
  for (const l of done.split('\n')) {
    if (l === '@css' || l.startsWith('@macro ')) open = l;
    else if (l === '@end') open = '';
  }
  if (open) return `${done}@end\n`; // styles apply as they arrive; a macro waits for its @end
  const t = tail.trimStart();
  const first = t.split(/[ |]/)[0];
  const isText = t.startsWith('| ') || t.startsWith('~ ') || SELECTOR_DONE.test(t);
  if (!t || t.startsWith('@') || t.startsWith('<') || t.startsWith('+') || widgets.has(first) || !isText) return done;
  // an inline tag still being typed would swallow the rest of the line
  const lt = tail.lastIndexOf('<');
  if (lt > tail.lastIndexOf('>')) tail = tail.slice(0, lt);
  return `${done}${tail}\n`;
}

const widgetNames = new WeakMap<ChatKit, Set<string>>();

/** Renders a reply; `final` = the whole reply has arrived (problems are then meaningful). `prev` = the previous page's full hp+ (for @keep). */
export function renderReply(text: string, kit: ChatKit, final: boolean, prev?: string): Rendered {
  let names = widgetNames.get(kit);
  if (!names) widgetNames.set(kit, (names = new Set(Object.keys(kit.library.components))));
  const split = splitReply(text, names);
  const say = split.say;
  // @css/@macro blocks written inside an element (indented) count as written at the left edge
  const written = dedentBlocks(split.doc);
  // a follow-up may be @edit blocks (exact old lines → new lines) applied to the current page, or a page with @keep
  // a finished follow-up with no page lines (only @css, or only a question back) changes the current page, never blanks it
  const editing = !!prev && (isEditReply(written) || (final && !hasBody(written)));
  const full = editing ? applyEdits(prev!, written, true) : expandKeeps(written, prev);
  const kept = editing ? applyEdits(prev!, written, final) : expandKeeps(final ? written : streamable(written, names), prev);
  let src = kept.doc;
  // hp wants a layout line; the chat does not make the model write it
  const pageLine = !hasPageLine(src);
  if (pageLine) src = `@page ${kit.pageWidth ? 'landscape' : 'portrait'}\n${src}`;
  // components the page calls (+name) come from the library: definitions after the last line, their CSS before the page's
  const comp = withComponents(src, kit.id);
  const css = comp.css ? `${kit.css}\n${comp.css}` : kit.css;
  const r = renderDoc(comp.doc, { library: kit.library, post: kit.post }, { css });
  // problems name lines of what the model wrote: past the added @page line, kept blocks at their @keep line
  // (an edit reply: lines an edit wrote → that reply line; lines it left alone → "page line N")
  const said = (n: number): string => {
    const k = n - 1 - (pageLine ? 1 : 0);
    const o = kept.origin[k];
    if (editing && !o) return `page line ${k + 1}`;
    return `line ${(o ?? n) + split.offset}`;
  };
  const problems = final ? [...full.problems.map((p) => p.replace(/\bline (\d+)/g, (_, n) => `line ${Number(n) + split.offset}`)), ...r.problems.map((p) => p.replace(/\bline (\d+)/g, (_, n) => said(Number(n))))] : [];
  if (final && kit.check) problems.push(...kit.check(written).map((p) => p.replace(/\bline (\d+)/g, (_, n) => `line ${Number(n) + split.offset}`)));
  const clean = stripScripts(r.html);
  if (final && clean.removed.length) problems.push(`removed ${[...new Set(clean.removed)].join(', ')}: scripts never run on these pages; use CSS for interaction`);
  const typed = r.withRefs.replace(css, '');
  return { html: clean.html, typed, say, doc: full.doc, written, expanded: r.hp, problems, hasBody: hasBody(src) };
}
