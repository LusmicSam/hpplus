// hp+ for component trees. One line per component: its value props positional, separated by |,
// children indented below (no statement names), table data as "| " row lines. The library's JSON
// schema gives the prop order and which props hold components. Lossless against the parsed tree.
//
//   Stack column|xl                 Stack(children, "column", "xl")
//    CardHeader Basic|For teams     its children, in order
//    Table                          Table(columns, rows)
//     Col Feature|string
//     -                             next component slot (only when a component has several)
//     | Price|$12|"29"              a data row: cells quoted only when they could be misread

import { KNOWN_TAGS } from './dom.js';

export interface El {
  typeName: string;
  props: Record<string, unknown>;
}
type Kind = 'one' | 'many' | 'rows' | 'value';
/** For value props: what the schema says the value is. A string prop is read as plain text. */
type VType = 'string' | 'other';
/** of: for component props, the components the slot takes (from the schema's $refs), when it names them. */
export type Schema = Record<string, Array<{ name: string; kind: Kind; type?: VType; of?: string[] }>>;

type J = Record<string, unknown>;
const isRefs = (p: J | undefined): boolean =>
  !!p && (typeof p.$ref === 'string' || (Array.isArray(p.anyOf) && (p.anyOf as J[]).every((x) => typeof x.$ref === 'string')));
/** The component names a $ref / anyOf-of-$refs points at. */
const refNames = (p: J | undefined): string[] =>
  !p ? [] : typeof p.$ref === 'string' ? [String(p.$ref).split('/').pop()!] : Array.isArray(p.anyOf) ? (p.anyOf as J[]).flatMap(refNames) : [];

/** Prop order and kinds from a library's JSON schema (library.toJSONSchema()). */
export function schemaFrom(json: J): Schema {
  const defs = (json.$defs ?? {}) as Record<string, J>;
  const out: Schema = {};
  for (const [name, def] of Object.entries(defs)) {
    const props = (def.properties ?? {}) as Record<string, J>;
    out[name] = Object.entries(props).map(([k, p]) => {
      const items = p.items as J | undefined;
      let kind: Kind = 'value';
      if (isRefs(p)) kind = 'one';
      else if (p.type === 'array' && (isRefs(items) || !items || Object.keys(items).length === 0)) kind = 'many';
      else if (p.type === 'array' && items?.type === 'array') kind = 'rows';
      const isString = p.type === 'string' || (Array.isArray(p.enum) && (p.enum as unknown[]).every((x) => typeof x === 'string'));
      if (kind === 'value') return { name: k, kind, type: (isString ? 'string' : 'other') as VType };
      const of = kind === 'one' ? refNames(p) : kind === 'many' ? refNames(items) : [];
      return of.length ? { name: k, kind, of } : { name: k, kind };
    });
  }
  return out;
}

const LITERAL = /^(-?\d+(\.\d+)?([eE][-+]?\d+)?|true|false|null)$/;
/** A value as written in an arg or cell: raw when it cannot be misread, JSON otherwise. */
function enc(v: unknown, type: VType = 'other'): string {
  if (v === undefined) return '~';
  // A string prop is read as text, so "2014" or "[[1]]" need no quotes there.
  if (type === 'string' && typeof v === 'string') {
    const raw = v !== '' && v !== '~' && !v.startsWith('"') && !/^\s|\s$/.test(v) && !/[|\n\\]/.test(v);
    return raw ? v : JSON.stringify(v);
  }
  if (typeof v === 'string') {
    const raw = v !== '' && !/^[\s"[{~]/.test(v) && !/\s$/.test(v) && !/[|\n\\]/.test(v) && !LITERAL.test(v);
    return raw ? v : JSON.stringify(v);
  }
  return JSON.stringify(v);
}
function dec(t: string, type: VType = 'other'): unknown {
  // ~ or nothing between two | both mean "skipped"; the encoder writes an empty string as ""
  if (t === '~' || t === '') return undefined;
  if (type === 'string' && !t.startsWith('"')) return t;
  if (t.startsWith('"') || t.startsWith('[') || t.startsWith('{') || LITERAL.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      return t; // not valid JSON: the model meant text; the schema check reports it if text is wrong here
    }
  }
  return t;
}
/**
 * Splits on | outside JSON values. Only a token's first char can open JSON, and in a text position
 * (isText) only ". A JSON-looking value not followed by | is plain text up to the next |, so text
 * such as "[[6]] [[7]]" survives.
 */
function splitArgs(s: string, isText: (i: number) => boolean = () => false): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= s.length) {
    let j = i;
    if (s[i] === '"' || ((s[i] === '[' || s[i] === '{') && !isText(out.length))) {
      let depth = 0;
      let str = false;
      for (; j < s.length; j++) {
        const c = s[j];
        if (str) {
          if (c === '\\') j++;
          else if (c === '"') {
            str = false;
            if (depth === 0) {
              j++;
              break;
            }
          }
        } else if (c === '"') str = true;
        else if (c === '[' || c === '{') depth++;
        else if (c === ']' || c === '}') {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
      }
      if (j < s.length && s[j] !== '|') while (j < s.length && s[j] !== '|') j++; // not JSON after all: text
    } else while (j < s.length && s[j] !== '|') j++;
    out.push(s.slice(i, j));
    if (j >= s.length) break;
    i = j + 1;
  }
  return out;
}

const isEl = (v: unknown): v is El => !!v && typeof v === 'object' && typeof (v as El).typeName === 'string';

export function encode(root: El, schema: Schema): string {
  const lines: string[] = [];
  const walk = (el: El, depth: number) => {
    const spec = schema[el.typeName];
    if (!spec) throw new Error(`no schema for ${el.typeName}`);
    const ind = ' '.repeat(depth);
    const valSpec = spec.filter((p) => p.kind === 'value');
    const vals = valSpec.map((p) => el.props[p.name]);
    while (vals.length && vals[vals.length - 1] === undefined) vals.pop();
    lines.push(ind + el.typeName + (vals.length ? ' ' + vals.map((v, i) => enc(v, valSpec[i].type)).join('|') : ''));
    const slots = spec.filter((p) => p.kind === 'one' || p.kind === 'many');
    const groups = slots.map((p) => {
      const v = el.props[p.name];
      if (v === undefined) return [];
      const arr = p.kind === 'one' ? [v] : (v as unknown[]);
      if (!Array.isArray(arr) || !arr.every(isEl)) throw new Error(`${el.typeName}.${p.name} holds something other than components`);
      if (p.kind === 'many' && arr.length === 0) throw new Error(`${el.typeName}.${p.name} is an empty list`);
      return arr as El[];
    });
    while (groups.length > 1 && groups[groups.length - 1].length === 0) groups.pop();
    groups.forEach((g, i) => {
      if (i > 0) lines.push(`${ind} -`);
      for (const c of g) walk(c, depth + 1);
    });
    for (const p of spec.filter((x) => x.kind === 'rows')) {
      const rows = el.props[p.name] as unknown[][] | undefined;
      if (rows === undefined) continue;
      for (const r of rows) lines.push(`${ind} | ${r.map((v) => enc(v)).join('|')}`);
    }
  };
  walk(root, 0);
  return lines.join('\n') + '\n';
}

/** A row cell as written: "12.00" keeps its zeros, "[1]" stays text; only a plain number becomes a number. */
function rowCell(t: string): unknown {
  const s = t.trim();
  if (s === '' || s === '~') return undefined;
  if (s.startsWith('"')) return dec(s);
  if (/^-?\d+(\.\d+)?$/.test(s) && String(Number(s)) === s) return Number(s);
  if (s === 'true' || s === 'false' || s === 'null') return JSON.parse(s);
  return s;
}
/** [North, South] written without quotes, for a list argument. */
function looseList(t: string): unknown {
  const s = t.trim();
  if (!/^\[.*\]$/.test(s)) return undefined;
  return s.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter((x) => x !== '');
}

/** Problems found while decoding: at = the line inside the block (0 = the widget's own line). */
export type DecodeProblem = { at: number; msg: string };

/**
 * strays (optional): collects the block lines (at) of markup lines written under a widget that takes no such child;
 * the caller draws them after the widget instead of dropping them.
 */
export function decode(text: string, schema: Schema, problems: DecodeProblem[] = [], strays?: number[]): El {
  type Raw = { text: string; kids: Raw[]; at: number };
  const root: Raw[] = [];
  const stack: Array<{ depth: number; kids: Raw[] }> = [{ depth: -1, kids: root }];
  text.split('\n').forEach((l, at) => {
    if (!l.trim()) return;
    const depth = l.length - l.trimStart().length;
    const node: Raw = { text: l.slice(depth), kids: [], at };
    while (stack[stack.length - 1].depth >= depth) stack.pop();
    stack[stack.length - 1].kids.push(node);
    stack.push({ depth, kids: node.kids });
  });
  const build = (r: Raw): El => {
    // "Name args", or "Name|args": a leading | marks the component argument a signature lists first (Stack, Card).
    const m = r.text.match(/^([A-Za-z][A-Za-z0-9]*)(?:[ |](.*))?$/);
    if (!m) throw new Error(`not a component line: ${r.text.slice(0, 60)}`);
    const typeName = m[1];
    const spec = schema[typeName];
    if (!spec) throw new Error(`unknown component ${typeName}`);
    const valSpec = spec.filter((p) => p.kind === 'value');
    // the catalogue writes "Timeline from|to → leaders": a line that copies its " → leaders" adds nothing to the arguments
    const slotNames = new Set(spec.filter((p) => p.kind !== 'value').map((p) => p.name));
    const argText = m[2]?.replace(/\s*(?:→|->)\s*([A-Za-z]\w*)(?:\s*\(child lines\))?\s*$/, (all, s: string) => (slotNames.has(s) ? '' : all));
    const args = (argText === undefined ? [] : splitArgs(argText, (i) => valSpec[i]?.type === 'string')).map((a) => (a.startsWith('"') ? a : a.trim()));
    const props: Record<string, unknown> = {};
    // a flag written as its own name in another slot (Bars T|$k|horizontal) still switches the flag on
    const flagAt = new Map<number, string>();
    args.forEach((a, i) => {
      const f = valSpec.find((p) => p.type !== 'string' && p.name.toLowerCase() === a.toLowerCase());
      if (f && valSpec[i]?.name !== f.name) flagAt.set(i, f.name);
    });
    valSpec.forEach((p, i) => {
      if (i < args.length && !flagAt.has(i)) {
        let v = dec(args[i], p.type);
        if (typeof v === 'string' && p.type !== 'string') v = looseList(v) ?? v;
        if (v !== undefined) props[p.name] = v;
      }
    });
    for (const name of flagAt.values()) props[name] = true;
    if (args.length > valSpec.length && args.slice(valSpec.length).some((a) => a !== '' && a !== '~')) {
      problems.push({ at: r.at, msg: `${typeName} takes ${valSpec.length ? `${valSpec.length} argument(s): ${valSpec.map((p) => p.name).join('|')}` : 'no arguments'}; "${args.slice(valSpec.length).join('|').slice(0, 40)}" was left out (a | inside text needs the text in "quotes")` });
    }
    const slots = spec.filter((p) => p.kind === 'one' || p.kind === 'many');
    // a row written without its widget's name (Founders → "Asha Rao|CEO|1|…"): when the widget has one slot that takes
    // one kind of child, a line of 2 to that child's argument count |-fields (not markup: no HTML tag first) is that child
    const only = slots.length === 1 && slots[0].of?.length === 1 ? slots[0].of[0] : undefined;
    const onlyVals = only ? (schema[only] ?? []).filter((p) => p.kind === 'value') : [];
    const bareRow = (t: string): boolean => {
      if (!only || schema[t.split(/[ |]/)[0]] || KNOWN_TAGS.has(t.match(/^[a-z][a-z0-9]*(?=$|[\s.#[])/)?.[0] ?? '')) return false;
      const n = splitArgs(t, (i) => onlyVals[i]?.type === 'string').length;
      return n >= 2 && n <= onlyVals.length;
    };
    const groups: Raw[][] = [[]];
    const rows: unknown[][] = [];
    const rowProp = spec.find((p) => p.kind === 'rows');
    for (const k of r.kids) {
      if (k.text === '-') groups.push([]);
      else if (!k.text.startsWith('|') && bareRow(k.text)) groups[groups.length - 1].push({ ...k, text: `${only} ${k.text}` });
      else if (k.text.startsWith('|')) {
        const cells = splitArgs(k.text.replace(/^\| ?/, ''));
        if (cells.length > 1 && cells[cells.length - 1].trim() === '' && /\|\s*$/.test(k.text)) cells.pop(); // | a | b | style
        if (!rowProp) problems.push({ at: k.at, msg: `${typeName} takes no "| …" rows; this row was left out` });
        rows.push(cells.map(rowCell));
      } else if (strays && !/^[A-Z][A-Za-z0-9]*([ |]|$)/.test(k.text)) {
        strays.push(k.at); // markup under a widget: drawn after it
      } else if (!slots.length || !/^[A-Z][A-Za-z0-9]*([ |]|$)/.test(k.text) || !schema[k.text.split(/[ |]/)[0]]) {
        problems.push({ at: k.at, msg: `"${k.text.slice(0, 40)}" under ${typeName} is not ${rowProp ? 'a "| …" row' : slots.length ? 'one of its widgets' : 'allowed'}; it was left out (write it after the widget, at the widget's indent)` });
      } else groups[groups.length - 1].push(k);
    }
    slots.forEach((p, i) => {
      const g = groups[i] ?? [];
      if (!g.length) return;
      props[p.name] = p.kind === 'one' ? build(g[0]) : g.map(build);
    });
    if (rowProp && rows.length) props[rowProp.name] = rows;
    return { typeName, props };
  };
  if (root.length !== 1) throw new Error(`expected one root component, found ${root.length}`);
  return build(root[0]);
}

/** Plain { typeName, props } with undefined props dropped and keys sorted, for comparing trees. */
export function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (isEl(v)) {
    const props: Record<string, unknown> = {};
    for (const k of Object.keys(v.props).sort()) if (v.props[k] !== undefined) props[k] = plain(v.props[k]);
    return { typeName: v.typeName, props };
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain((v as Record<string, unknown>)[k])]));
  return v;
}

/** The tree as OpenUI Lang (one inline statement), so OpenUI's own parser can validate it. */
export function toOpenUI(root: El, schema: Schema): string {
  const expr = (el: El): string => {
    const spec = schema[el.typeName];
    if (!spec) throw new Error(`unknown component ${el.typeName}`);
    const args = spec.map((p) => {
      const v = el.props[p.name];
      if (v === undefined) return undefined;
      if (p.kind === 'one') return expr(v as El);
      if (p.kind === 'many') return `[${(v as El[]).map(expr).join(', ')}]`;
      return JSON.stringify(v);
    });
    while (args.length && args[args.length - 1] === undefined) args.pop();
    return `${el.typeName}(${args.map((a) => a ?? 'null').join(', ')})`;
  };
  return `root = ${expr(root)}\n`;
}
