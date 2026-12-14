// hp+ documents: one source, one function. A document mixes
//   - macros (@macro / @inline, expanded first),
//   - widget lines: a line whose first word is a component of the kit (Kpis, Chart, …) and its
//     indented children, rendered by the kit's widgets (formulas included),
//   - plain hp lines for anything custom (a Freeform-style component takes its hp as child lines),
//   - assets by reference (hp-asset:aN, svg[data-asset=sN]), inserted only for display/sharing,
// and renders to one HTML page. The kit's CSS (a template) is injected, not written by the model.
import { decode, schemaFrom, type DecodeProblem, type Schema } from './hpplus.js';
import { insertAssets } from './assets.js';
import { expandMacrosMapped } from './macro.js';
import { renderTree, type Library } from '../ui/index.js';
import { render } from './render.js';

export interface DocKit {
  library: Library;
  /** Runs on the finished HTML (a kit's own last step). */
  post?: (html: string) => string;
}

export interface DocOptions {
  /** The kit's stylesheet (a template the model does not write). */
  css?: string;
  /** id → data: URI or SVG, inserted for display and sharing. */
  assets?: Record<string, string>;
}

export interface DocResult {
  html: string;
  /** The same page with assets still as references (what counts as typed). */
  withRefs: string;
  /** The plain hp after macros and widgets, for inspection. */
  hp: string;
  problems: string[];
}

const indent = (l: string) => l.length - l.trimStart().length;

/**
 * Moves @css / @macro / @inline blocks written with an indent (inside an element) to the left
 * edge, in place: the same number of lines, so line numbers do not move. Block content keeps its
 * indent relative to the block's own line (macro bodies stay nested the same way).
 */
export function dedentBlocks(doc: string): string {
  if (!/^ +@(css|macro |inline |end)/m.test(doc)) return doc;
  const lines = doc.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^( +)(@css|@macro |@inline )/.exec(lines[i]);
    if (lines[i] === '@css' || lines[i].startsWith('@macro ')) {
      // a block at the left edge: skip to its end
      while (i < lines.length && lines[i].trim() !== '@end') i++;
      continue;
    }
    if (!m) continue;
    const d = m[1].length;
    lines[i] = lines[i].slice(d);
    if (m[2] === '@inline ') continue;
    for (i++; i < lines.length; i++) {
      const t = lines[i];
      const ind = t.length - t.trimStart().length;
      lines[i] = ind >= d ? t.slice(d) : t.trimStart();
      if (lines[i] === '@end') break;
    }
  }
  return lines.join('\n');
}
const schemas = new WeakMap<Library, Schema>();

/** Components with a single text prop and nothing else (Freeform): their child lines are that text. */
function inlineTextBodies(block: string[], schema: Schema, base = 1): string[] {
  const out: string[] = [];
  for (let i = 0; i < block.length; i++) {
    const l = block[i];
    const d = indent(l);
    const [name, ...rest] = l.slice(d).split(' ');
    const spec = schema[name];
    const textOnly = spec && spec.length === 1 && spec[0].kind === 'value';
    let j = i + 1;
    while (j < block.length && (!block[j].trim() || indent(block[j]) > d)) j++;
    if (textOnly && !rest.length && j > i + 1) {
      // a Freeform's hp is numbered from the top of the document (blank lines render nothing), so its problems name document lines
      const pad = name === 'Freeform' ? '\n'.repeat(base + i) : '';
      const body = pad + block.slice(i + 1, j).map((x) => x.slice(d + 1)).join('\n');
      out.push(`${' '.repeat(d)}${name} ${JSON.stringify(body)}`);
      i = j - 1;
    } else out.push(l);
  }
  return out;
}

export function renderDoc(doc: string, kit: DocKit, opts: DocOptions = {}): DocResult {
  let schema = schemas.get(kit.library);
  if (!schema) {
    schema = schemaFrom(kit.library.toJSONSchema() as never);
    schemas.set(kit.library, schema);
  }
  const problems: string[] = [];
  const mapped = expandMacrosMapped(dedentBlocks(doc));
  const lines = mapped.text.replace(/\n$/, '').split('\n');
  // source line of each line here (macro calls own their bodies' lines)
  const srcOf = (k: number) => mapped.origin[k - 1] ?? k;
  problems.push(...mapped.problems);

  // header: directives and the @css block; body: the rest
  let start = 0;
  while (start < lines.length && (lines[start].startsWith('@') || !lines[start].trim())) {
    if (lines[start] === '@css') while (start < lines.length && lines[start] !== '@end') start++;
    start++;
  }
  const end = lines.length;

  const body: string[] = [];
  const bodyAt: number[] = []; // 1-based line in `lines` for each body line
  for (let i = start; i < end; ) {
    const l = lines[i];
    const d = indent(l);
    const name = l.slice(d).split(' ')[0];
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || !schema[name]) {
      body.push(l);
      bodyAt.push(i + 1);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < end && (!lines[j].trim() || indent(lines[j]) > d)) j++;
    try {
      const block = inlineTextBodies(lines.slice(i, j).map((x) => x.slice(d)), schema, i + 1);
      const found: DecodeProblem[] = [];
      const strays: number[] = [];
      const el = decode(block.join('\n') + '\n', schema, found, strays);
      problems.push(...found.map((f) => `${name} at line ${srcOf(i + 1 + f.at)}: ${f.msg}`));
      const r = renderTree(kit.library, el);
      problems.push(...r.problems.map((p) => `${name} at line ${srcOf(i + 1)}: ${p}`));
      for (const h of r.body.split('\n')) if (h.trim()) {
        body.push(`${' '.repeat(d)}< ${h}`);
        bodyAt.push(i + 1);
      }
      // markup the model wrote under the widget (a note, a gap box): right after the widget, at its indent
      for (const at of strays) {
        const sd = indent(block[at]);
        let e = at + 1;
        while (e < block.length && (!block[e].trim() || indent(block[e]) > sd)) e++;
        for (const l of block.slice(at, e)) {
          body.push(l.trim() ? ' '.repeat(d) + l.slice(Math.min(sd, indent(l))) : l);
          bodyAt.push(i + 1);
        }
      }
    } catch (e) {
      problems.push(`${name} at line ${srcOf(i + 1)}: ${(e as Error).message}`);
    }
    i = j;
  }

  const head = lines.slice(0, start);
  const hp = [...head, ...body, ...lines.slice(end)].join('\n') + '\n';
  // line k of `hp` → line of the document as written
  const hpAt = [...head.map((_, k) => k + 1), ...bodyAt, ...lines.slice(end).map((_, k) => end + k + 1)];
  const r = render(hp, opts.css ? { baseCss: opts.css } : {});
  problems.push(...r.problems.filter((p) => !p.startsWith('warning')).map((p) => p.replace(/\bline (\d+)/g, (_, n) => `line ${srcOf(hpAt[Number(n) - 1] ?? Number(n))}`)));
  const withRefs = kit.post ? kit.post(r.html) : r.html;
  return { html: insertAssets(withRefs, opts.assets ?? {}), withRefs, hp, problems };
}
