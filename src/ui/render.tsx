// Draws a parsed hp+ widget tree to static HTML with React. The drawing step is adapted from OpenUI
// (@openuidev/react-lang 1.2.0, src/Renderer.tsx: renderDeep / RenderNode): MIT, Copyright (c) 2011-2024 Thesys Inc.,
// see LICENSE-OpenUI.txt. Changed: no streaming, state, queries, tool calls, error boundaries or hooks; a tree is
// checked (validate.ts), then drawn once on the server. React escapes every text value it draws.
import { Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { El } from '../core/hpplus.js';
import type { Library } from './library.js';
import { checkTree, isElementNode, paramsFrom, type ElementNode } from './validate.js';

const params = new WeakMap<Library, ReturnType<typeof paramsFrom>>();
const paramsOf = (library: Library) => {
  let p = params.get(library);
  if (!p) params.set(library, (p = paramsFrom(library.toJSONSchema())));
  return p;
};

/**
 * hp+ tree → the element nodes OpenUI's components expect. Arguments are positional up to the last one given; a
 * skipped one before it arrives as null (hp+ was sent to OpenUI as `Name("a", null, "c")`, so widgets saw null).
 */
function toNode(el: El, cat: ReturnType<typeof paramsFrom>, statementId?: string): ElementNode {
  const order = cat.get(el.typeName)?.map((p) => p.name) ?? Object.keys(el.props);
  let last = -1;
  order.forEach((k, i) => {
    if (el.props[k] !== undefined) last = i;
  });
  const conv = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as El).typeName === 'string' ? toNode(v as El, cat) : Array.isArray(v) ? v.map(conv) : v);
  const props: Record<string, unknown> = {};
  for (let i = 0; i <= last; i++) props[order[i]] = el.props[order[i]] === undefined ? null : conv(el.props[order[i]]);
  return { type: 'element', typeName: el.typeName, props, partial: false, ...(statementId ? { statementId } : {}) };
}

/** Element nodes → React: each widget's component, its children through renderNode. */
export function drawNode(library: Library, node: ElementNode): string {
  const renderDeep = (value: unknown): ReactNode => {
    if (value == null) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.map((v, i) => <Fragment key={i}>{renderDeep(v)}</Fragment>);
    if (isElementNode(value)) {
      const Comp = library.components[value.typeName]?.component;
      return Comp ? <Comp props={value.props} renderNode={renderDeep} statementId={value.statementId} /> : null;
    }
    return null;
  };
  return renderToStaticMarkup(<>{renderDeep(node)}</>);
}

/** The same clean-up the OpenUI path did, so a page is byte-identical either way. */
export function finish(raw: string, root: string, problems: string[]): { body: string; problems: string[] } {
  // React escapes ' in text as &#x27;; a model writing HTML would not, so don't count it against HTML.
  // React also writes dateTime=; HTML (and a model) writes datetime=.
  let body = raw.replace(/&#x27;/g, "'").replace(/ dateTime=/g, ' datetime=');
  // Unwrapped Freeform blocks: keep exactly the markup hp produced.
  // a function, never a string: model text with $' or $& must stay as written
  for (const el of outerElements(body, ['<div data-hp=""', '<span data-hp=""'])) body = body.replace(el, () => el.slice(el.indexOf('>') + 1, el.lastIndexOf('</')));
  for (const m of body.matchAll(/<pre class="hp-problems">([\s\S]*?)<\/pre>/g)) problems.push(`Freeform: ${m[1]}`);
  if (!body.trim() && !problems.length) problems.push(`nothing rendered: the program needs root = ${root}(...)`);
  return { body, problems };
}

/** One hp+ widget block (a parsed tree) → HTML and its problems, in OpenUI's wording. */
export function renderTree(library: Library, el: El): { body: string; problems: string[] } {
  const cat = paramsOf(library);
  const problems: string[] = [];
  const node = checkTree(toNode(el, cat, 'root'), cat, problems);
  let drawn = '';
  try {
    drawn = node ? drawNode(library, node) : '';
  } catch (e) {
    // keep what the checker found: it usually explains the crash
    problems.push(`${el.typeName} could not be drawn (${(e as Error).message})${problems.length ? '; fix the problems above first' : ''}`);
  }
  return finish(drawn, el.typeName, problems);
}

/** Outer HTML of every element opened by `open` (e.g. '<div class="blk"'), balanced on its tag. */
export function outerElements(html: string, opens: string[]): string[] {
  const found: Array<[number, string]> = [];
  for (const open of opens) {
    const tag = open.match(/^<(\w+)/)![1];
    let from = 0;
    for (;;) {
      const start = html.indexOf(open, from);
      if (start < 0) break;
      const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
      re.lastIndex = start;
      let depth = 0;
      let end = -1;
      for (let m = re.exec(html); m; m = re.exec(html)) {
        depth += m[1] ? -1 : 1;
        if (depth === 0) {
          end = m.index + m[0].length;
          break;
        }
      }
      if (end < 0) break;
      found.push([start, html.slice(start, end)]);
      from = end;
    }
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, s]) => s);
}
