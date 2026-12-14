import { KNOWN_TAGS, TABLE_SECTIONS, VIEWPORT, VOID, escapeText } from './dom.js';

interface Node {
  line: number;
  depth: number;
  text: string;
  children: Node[];
}

export interface RenderResult {
  html: string;
  /** `line N: …` for everything the page gets wrong. Empty means the page is fine to ship. */
  problems: string[];
}

export interface RenderOptions {
  /** A template stylesheet that goes first in the page's <style> (no lines in the source, so line numbers stay the writer's). */
  baseCss?: string;
}

/** Renders an hp page (markup lines, no widgets) to one static HTML page, and checks it on the way. */
export function render(src: string, opts: RenderOptions = {}): RenderResult {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const problems: string[] = [];
  let layout = '';
  let lang = 'en';
  let title = '';
  let css = opts.baseCss ?? '';
  let bodyAttrs = '';
  const headRaw: string[] = [];
  const bodyLines: Array<[number, string]> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const at = i + 1;
    if (line.startsWith('@page')) layout = line.slice(5).trim();
    else if (line.startsWith('@lang ')) lang = line.slice(6).trim();
    else if (line.startsWith('@title')) title = line.slice(7);
    else if (line.startsWith('@body')) bodyAttrs = line.slice(5);
    else if (line.startsWith('@head ')) headRaw.push(line.slice(6));
    else if (line === '@css') {
      const block: string[] = [];
      for (i++; i < lines.length && lines[i] !== '@end'; i++) block.push(lines[i]);
      if (i >= lines.length) problems.push(`line ${at}: @css has no @end`);
      css = css ? `${css}\n${block.join('\n')}` : block.join('\n'); // several @css blocks add up
    } else if (line.startsWith('@')) problems.push(`line ${at}: unknown directive ${line.split(' ')[0]}`);
    else bodyLines.push([at, line]);
  }
  if (layout !== 'portrait' && layout !== 'landscape') {
    problems.push(`${layout ? 'the @page line' : 'no @page line'}: write "@page portrait" or "@page landscape", the run's layout`);
    layout = layout === 'landscape' ? 'landscape' : 'portrait';
  }

  const ctx: Ctx = { problems, line: 0 };
  const body = renderChildren(parseTree(bodyLines, problems), null, ctx);

  const head = [
    '<meta charset="utf-8">',
    `<meta name="viewport" content="${VIEWPORT}">`,
    `<title>${title}</title>`,
    `<style>\n@page { size: A4 ${layout}; }\n${css}\n</style>`,
    ...headRaw,
  ];
  const html =
    `<!DOCTYPE html>\n<html lang="${lang}" data-layout="${layout}">\n<head>\n${head.join('\n')}\n</head>\n` +
    `<body${bodyAttrs ? ` ${parseSelector(bodyAttrs.trim()).attrs}` : ''}>\n${body}\n</body>\n</html>\n`;
  return { html, problems };
}

export interface Ctx {
  problems: string[];
  line: number;
}

function parseTree(lines: Array<[number, string]>, problems: string[]): Node[] {
  const root: Node = { line: 0, depth: -1, text: '', children: [] };
  const stack: Node[] = [root];
  for (const [line, raw] of lines) {
    if (!raw.trim()) continue;
    if (/^\t/.test(raw)) problems.push(`line ${line}: indent with spaces, one per level, not tabs`);
    const depth = raw.length - raw.trimStart().length;
    const node: Node = { line, depth, text: raw.slice(depth), children: [] };
    while (stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (depth > parent.depth + 1) {
      problems.push(`line ${line}: indented ${depth - parent.depth - 1} more than one level under line ${parent.line || 'the page'}`);
    }
    parent.children.push(node);
    stack.push(node);
  }
  return root.children;
}

function renderChildren(nodes: Node[], parentTag: string | null, ctx: Ctx): string {
  if (parentTag && TABLE_SECTIONS.has(parentTag)) return nodes.map((n) => renderNode(n, parentTag, ctx)).join('\n');
  // "| a | b |" rows anywhere else: the writer meant a table, so each run of rows becomes one
  const out: string[] = [];
  for (let k = 0; k < nodes.length; k++) {
    if (!nodes[k].text.startsWith('|')) {
      out.push(renderNode(nodes[k], parentTag, ctx));
      continue;
    }
    let j = k;
    while (j < nodes.length && nodes[j].text.startsWith('|')) j++;
    ctx.problems.push(`line ${nodes[k].line}: a "| … |" row belongs under table, thead, tbody or tfoot (shown wrapped in a table)`);
    out.push(`<table>\n<tbody>\n${nodes.slice(k, j).map((n) => renderNode(n, 'tbody', ctx)).join('\n')}\n</tbody>\n</table>`);
    k = j - 1;
  }
  return out.join('\n');
}

function renderNode(n: Node, parentTag: string | null, ctx: Ctx): string {
  const t = n.text;
  ctx.line = n.line;
  if (t.startsWith('~ ')) return inline(t.slice(2), ctx);
  if (t.startsWith('< ')) return n.children.length ? `${t.slice(2)}\n${renderChildren(n.children, parentTag, ctx)}` : t.slice(2);
  // a line of HTML written without the "< " prefix (<li>…</li>) means the same: raw HTML, not a problem — for real
  // tags only; <invoke>, <parameter> … (a tool call typed as text) are reported and shown as text, not run as markup
  const rawTag = /^<\/?([a-zA-Z][\w-]*)/.exec(t)?.[1];
  if (/^<!--/.test(t) || (rawTag && KNOWN_TAGS.has(rawTag.toLowerCase()))) return n.children.length ? `${t}\n${renderChildren(n.children, parentTag, ctx)}` : t;
  if (rawTag) {
    ctx.problems.push(`line ${n.line}: <${rawTag}> is not an HTML element (a tool call written as text?); it is shown as text`);
    return `<p>${escapeText(t)}</p>`;
  }
  // lines that look like another format: say what to write instead (the text stays on the page)
  const other = /^[-*] \S/.test(t)
    ? 'is not a list item here: write ul, then li lines under it'
    : /^#{1,6} \S/.test(t)
      ? 'is not a heading here: write h1, h2 or h3 then the text'
      : /^\+[A-Za-z0-9_-]+/.test(t)
          ? `calls a macro that is not defined: define it with @macro ${t.slice(1).split(/[ |]/)[0]} … @end, or fix the name`
          : '';
  if (other) {
    ctx.problems.push(`line ${n.line}: "${t.slice(0, 30)}" ${other}`);
    return `<p>${inline(t, ctx)}</p>${n.children.length ? `\n${renderChildren(n.children, parentTag, ctx)}` : ''}`;
  }
  if (t.startsWith('|')) {
    if (!parentTag || !TABLE_SECTIONS.has(parentTag)) {
      ctx.problems.push(`line ${n.line}: a "| … |" row belongs under table, thead, tbody or tfoot`);
    }
    const cell = parentTag === 'thead' ? 'th' : 'td';
    return `<tr>${splitRow(t).map((c) => `<${cell}>${inline(c, ctx)}</${cell}>`).join('')}</tr>`;
  }
  const { tag, attrs, rest, end } = parseSelector(t);
  const why = tagProblem(tag) ?? (tag.toLowerCase() === 'title' && !(parentTag && SVG_TAGS.has(parentTag.toLowerCase())) ? '"title" belongs to the page head: write @title …' : null);
  if (why) ctx.problems.push(`line ${n.line}: ${why}`);
  // text glued to the selector ("h2: Title", an unclosed "[") is kept and reported, never dropped
  const glued = rest === null && end < t.length ? t.slice(end) : null;
  if (glued !== null) {
    ctx.problems.push(
      t[end] === '['
        ? `line ${n.line}: "[" after "${t.slice(0, end)}" is never closed with "]"`
        : `line ${n.line}: put a space between "${t.slice(0, end) || 'the element'}" and its text ("${glued.slice(0, 24)}")`,
    );
  }
  const open = `<${tag}${attrs ? ` ${attrs}` : ''}>`;
  const content = rest === null ? (glued === null ? '' : inline(glued, ctx)) : inline(rest, ctx);
  // an input/img holds no text: the text goes right after it (input#r[type=checkbox] Remember me)
  if (VOID.has(tag.toLowerCase())) return content ? `${open}${content}` : open;
  if (!n.children.length) return `${open}${content}</${tag}>`;
  return `${open}${content}\n${renderChildren(n.children, tag, ctx)}\n</${tag}>`;
}

/** `| a | b |` → ['a', 'b']; `\|` stays a literal pipe for `inline` to unescape. */
function splitRow(t: string): string[] {
  const cells: string[] = [];
  let cur = '';
  const body = t.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && i + 1 < body.length) {
      cur += body[i] + body[i + 1];
      i++;
    } else if (body[i] === '|') {
      cells.push(cur);
      cur = '';
    } else cur += body[i];
  }
  cells.push(cur);
  return cells.map((c) => c.replace(/^ /, '').replace(/ $/, ''));
}

const SVG_TAGS = new Set('svg g path rect circle ellipse line polyline polygon text tspan defs lineargradient radialgradient clippath mask pattern marker use symbol foreignobject switch a'.split(' '));

/** Why a tag cannot be used, or null. A capitalised first word is text, not an element. */
/** An @page line outside @css blocks (an @page rule inside CSS does not count). */
export function hasPageLine(doc: string): boolean {
  let css = false;
  for (const l of doc.split('\n')) {
    if (l === '@css') css = true;
    else if (l === '@end') css = false;
    else if (!css && l.startsWith('@page ')) return true;
  }
  return false;
}

export function tagProblem(tag: string): string | null {
  const t = tag.toLowerCase();
  const text = `"${tag}" is not an HTML element — text goes after an element (p …) or on a "~ " line`;
  if (/^[A-Z]/.test(tag)) return text;
  if (KNOWN_TAGS.has(t)) return null;
  if (t === 'script' || t === 'noscript') return `"${tag}": scripts never run on these pages; for interaction use CSS (:hover, :checked radio tabs, details/summary)`;
  if (['iframe', 'object', 'embed', 'frame', 'frameset', 'portal'].includes(t)) return `"${tag}": embedded pages and plugins are blocked here; link to them instead (a[href=…])`;
  if (t === 'canvas') return '"canvas" needs JavaScript, which never runs here; use svg or a chart widget';
  if (['style', 'link', 'meta', 'base', 'head', 'body', 'html', 'title'].includes(t)) return `"${tag}" belongs to the page head: styles go in @css, the title in @title`;
  if (t.includes('-')) return `"${tag}": custom elements need JavaScript; use a div or span with a class`;
  return text;
}

/** `[style=margin:0 0 10px]` / `[data-l=Net leverage]`: one name=value whose value has spaces → quoted, or the browser splits it. */
function quoteLone(g: string): string {
  const m = /^([^\s"'=]+)=([^"'].*)$/.exec(g);
  if (!m || !/\s/.test(m[2]) || m[2].includes('=')) return g;
  return `${m[1]}="${m[2].replace(/"/g, '&quot;')}"`;
}

/**
 * `tag.a#id[attrs].b[more] rest` → parts. Classes, id and [attribute] groups may come in any order
 * and repeat. `rest` is null when the line has no content; `end` = where the selector stops.
 */
export function parseSelector(t: string): { tag: string; attrs: string; rest: string | null; end: number } {
  const m = /^[a-zA-Z][\w-]*/.exec(t);
  const tag = m ? m[0] : 'div';
  let i = m ? m[0].length : 0;
  const classes: string[] = [];
  let id = '';
  const extra: string[] = [];
  for (;;) {
    const c = t[i];
    if (c === '.' || c === '#') {
      const w = /^[\w-]+/.exec(t.slice(i + 1));
      if (!w) break;
      if (c === '.') classes.push(w[0]);
      else id = w[0];
      i += 1 + w[0].length;
    } else if (c === '[') {
      let j = i + 1;
      let quote = '';
      while (j < t.length && (quote || t[j] !== ']')) {
        if (quote && t[j] === quote) quote = '';
        else if (!quote && (t[j] === '"' || t[j] === "'")) quote = t[j];
        j++;
      }
      if (j >= t.length) break; // never closed: the caller reports it
      const inner = t.slice(i + 1, j).trim();
      if (inner) extra.push(quoteLone(inner));
      i = j + 1;
    } else break;
  }
  const parts = [
    ...(id ? [`id="${id}"`] : []),
    ...(classes.length ? [`class="${classes.join(' ')}"`] : []),
    ...extra,
  ];
  const rest = t[i] === ' ' ? t.slice(i + 1) : null;
  return { tag, attrs: parts.join(' '), rest, end: i };
}

/** Is there a closing run of `n` stars after `from` (preceded by a non-space, not followed by a letter or digit)? */
function closerAfter(s: string, from: number, n: number): boolean {
  for (let k = from + 1; k < s.length; k++) {
    if (s[k] === '\\') {
      k++;
      continue;
    }
    if (s[k] !== '*') continue;
    let run = 1;
    while (s[k + run] === '*') run++;
    if (run === n && !/\s/.test(s[k - 1])) return true;
    k += run - 1;
  }
  return false;
}

/** Inline content: text and raw inline HTML, plus `**b**`, `*em*`, `\x`. */
export function inline(s: string, ctx: Ctx): string {
  const undef = /\{\{([A-Za-z0-9_-]+)/.exec(s);
  if (undef) ctx.problems.push(`line ${ctx.line}: {{${undef[1]} …}} is not a defined inline macro (@inline ${undef[1]} …)`);
  let out = '';
  const open: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      out += escapeText(s[i + 1]);
      i++;
    } else if (c === '<' && /[A-Za-z/!]/.test(s[i + 1] ?? '')) {
      let j = i + 1;
      let quote = '';
      while (j < s.length && (quote || s[j] !== '>')) {
        if (quote && s[j] === quote) quote = '';
        else if (!quote && (s[j] === '"' || s[j] === "'")) quote = s[j];
        j++;
      }
      // only a real tag or comment passes as HTML; "x<y then" stays text
      const name = /^<\/?([A-Za-z][\w-]*)/.exec(s.slice(i))?.[1];
      if (j < s.length && (s[i + 1] === '!' || (name && (KNOWN_TAGS.has(name.toLowerCase()) || name.includes('-'))))) {
        out += s.slice(i, j + 1);
        i = j;
      } else out += '&lt;';
    } else if (c === '*') {
      // markdown-style: **b** / *em* open before a non-space when a closer follows, and close after a
      // non-space; anything else (5 * 3, a lone * footnote mark) is a plain star
      const n = s[i + 1] === '*' ? 2 : 1;
      const tag = n === 2 ? 'b' : 'em';
      const before = s[i - 1];
      const after = s[i + n];
      const canClose = open[open.length - 1] === tag && before !== undefined && !/\s/.test(before);
      const canOpen = after !== undefined && !/\s/.test(after) && closerAfter(s, i + n, n);
      if (canClose) {
        open.pop();
        out += `</${tag}>`;
      } else if (canOpen) {
        open.push(tag);
        out += `<${tag}>`;
      } else {
        if (n === 2 && after !== undefined && !/\s/.test(after)) ctx.problems.push(`line ${ctx.line}: ** opened and not closed (shown as stars)`);
        out += '*'.repeat(n);
      }
      i += n - 1;
    } else out += c;
  }
  if (open.length) ctx.problems.push(`line ${ctx.line}: ${open.map((t) => (t === 'b' ? '**' : '*')).join(', ')} opened and not closed`);
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

/** Decodes the entities a URL can hide behind (&#106;avascript:, &colon;) and drops control characters and spaces. */
function plainUrl(v: string): string {
  return v
    .replace(/&#(\d+);?/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);?/gi, (_, n: string) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&colon;/gi, ':')
    .replace(/&(tab|newline);/gi, '')
    .replace(/[\u0000- ]/g, '')
    .toLowerCase();
}
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'background', 'poster', 'data', 'cite', 'to', 'from', 'values', 'by']);
const DROP_ELEMENTS = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'portal']);

/**
 * What must never reach a page, even one opened outside the preview: <script> (JSON data blocks with a real
 * type="application/json" excepted), on…= handlers, javascript:/vbscript:/data:text/html URLs (also hidden behind
 * entities), srcdoc, iframes/objects/embeds, <meta http-equiv=refresh>. Reads tags the way a browser does (quotes,
 * a > inside a quoted value, <svg/onload=…>, attributes with no space between them). Not called by render(): the
 * chat and the CLI apply it. Returns the cleaned HTML and what went, in page order.
 */
export function stripScripts(html: string): { html: string; removed: string[] } {
  const removed: string[] = [];
  let out = '';
  let i = 0;
  const lower = html.toLowerCase();
  const skipTo = (from: number, close: string) => {
    const e = lower.indexOf(close, from);
    return e < 0 ? html.length : e + close.length;
  };
  /** Where `</name` starts after `from` (or the end), and the index after that end tag's `>`. */
  const endTag = (from: number, name: string) => {
    const c = lower.indexOf(`</${name}`, from);
    return c < 0 ? { c: html.length, end: html.length } : { c, end: html.indexOf('>', c) + 1 || html.length };
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) {
      // dropped, not kept: text kept unscanned is only safe if the browser reads it the same way, and inside
      // <title>, <textarea> or <noscript> it does not read a comment at all. Its end is the browser's earliest one.
      const ends = [html.startsWith('>', lt + 4) ? lt + 5 : -1, html.startsWith('->', lt + 4) ? lt + 6 : -1, skipTo(lt + 4, '-->'), skipTo(lt + 4, '--!>')];
      i = Math.min(...ends.filter((e) => e > 0));
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][\w:-]*)/.exec(html.slice(lt, lt + 80));
    if (!m) {
      out += '<';
      i = lt + 1;
      continue;
    }
    // the tag's attributes, read up to the > that is outside quotes
    const attrs: Array<{ s: number; e: number; name: string; value: string; vs: number; ve: number }> = [];
    let j = lt + m[0].length;
    while (j < html.length && html[j] !== '>') {
      if (/[\s/]/.test(html[j])) {
        j++;
        continue;
      }
      const ns = j;
      while (j < html.length && !/[\s/>=]/.test(html[j])) j++;
      if (j === ns) j++;
      const name = html.slice(ns, j).toLowerCase();
      let k = j;
      while (/\s/.test(html[k] ?? '')) k++;
      let value = '', vs = -1, ve = -1;
      if (html[k] === '=') {
        k++;
        while (/\s/.test(html[k] ?? '')) k++;
        vs = k;
        if (html[k] === '"' || html[k] === "'") {
          const e = html.indexOf(html[k], k + 1);
          ve = e < 0 ? html.length : e + 1;
          value = html.slice(k + 1, ve - 1);
        } else {
          ve = k;
          while (ve < html.length && !/[\s>]/.test(html[ve])) ve++;
          value = html.slice(vs, ve);
        }
        j = ve;
      }
      attrs.push({ s: ns, e: j, name, value, vs, ve });
    }
    const tagEnd = Math.min(j + 1, html.length);
    const name = m[2].toLowerCase();
    if (m[1]) {
      out += html.slice(lt, tagEnd); // a closing tag
      i = tagEnd;
      continue;
    }
    const type = attrs.find((a) => a.name === 'type')?.value.trim().toLowerCase() ?? '';
    if (name === 'script' || name === 'style') {
      // the text of a kept JSON block or <style> keeps no "<": inside <svg>/<math> a browser reads it as markup
      // (an <img> there breaks out and runs), in HTML as raw text; \u003c / \3c mean the same to JSON / CSS
      const { c, end } = endTag(tagEnd, name);
      if (name === 'script' && !/^application\/(ld\+)?json$/.test(type)) removed.push('<script>');
      else out += html.slice(lt, tagEnd) + html.slice(tagEnd, c).replace(/</g, name === 'style' ? '\\3c ' : '\\u003c') + html.slice(c, end);
      i = end;
      continue;
    }
    if (DROP_ELEMENTS.has(name) || (name === 'meta' && attrs.some((a) => a.name === 'http-equiv' && /refresh/i.test(plainUrl(a.value))))) {
      removed.push(`<${name}>`);
      i = ['iframe', 'object', 'applet', 'frameset'].includes(name) ? (() => { const stop = skipTo(tagEnd, `</${name}`); return stop >= html.length ? tagEnd : html.indexOf('>', stop) + 1 || html.length; })() : tagEnd;
      continue;
    }
    // keep the tag as written, minus what must go
    let tag = html.slice(lt, tagEnd);
    const went: string[] = [];
    for (const a of [...attrs].reverse()) {
      const from = a.s - lt, to = a.e - lt;
      let cut = from;
      while (cut > 0 && /\s/.test(tag[cut - 1])) cut--;
      const bad = /^on/.test(a.name) ? a.name : a.name === 'srcdoc' ? 'srcdoc' : URL_ATTRS.has(a.name) && /^(javascript|vbscript|livescript):|^data:text\/html/.test(plainUrl(a.value)) ? 'javascript: link' : '';
      if (!bad) continue;
      if (bad === 'javascript: link' && ['href', 'xlink:href'].includes(a.name)) tag = tag.slice(0, a.vs - lt) + '"#"' + tag.slice(a.ve - lt);
      else tag = tag.slice(0, cut) + tag.slice(to);
      went.unshift(bad); // walked backwards, reported in page order
    }
    removed.push(...went);
    out += tag;
    i = tagEnd;
  }
  return { html: out, removed };
}
