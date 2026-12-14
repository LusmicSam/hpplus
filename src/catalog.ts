// The hp+ library's catalogue: every widget (code, in src/kits) and every component (hp+, in
// src/components/<kit>/<name>.hpx) of a kit, searchable, so a model looks up what it needs instead of
// being handed the whole list. Components are used as macros (+name a|b) and never typed by the model:
// withComponents() adds the definitions (at the end, so line numbers stay the model's) and their CSS.
//
// A component file:
//   @component pricing-tier          name (letters, digits, -)
//   @about One line: what it is and where it goes.
//   @args plan|for whom|price|…      the arguments, in order
//   @use +pricing-tier Pro|…         an example call (rendered clean by the tests)
//   @css … @end                      optional styles (go before the page's own @css)
//   @macro pricing-tier … @end       the definition, $1 $2 … for the arguments
//   or, for a piece used inside text: @inline icon-check <svg …>…</svg>   (written {{icon-check}})
// To add a component: drop a file in src/components/<kit>/ (web, or shared for every kit); subfolders
// (icons/, shapes/) are only for order.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schemaFrom } from './core/hpplus.js';
import { webLibrary } from './kits/web.js';
import type { Library } from './ui/index.js';

/** Kits: a widget library each. Add one by writing src/kits/<id>.tsx and registering it here. */
export const KITS = ['web'] as const;
export type KitId = (typeof KITS)[number];
const LIBRARIES: Record<KitId, Library> = { web: webLibrary };

export interface Component {
  name: string;
  kit: KitId | 'shared';
  about: string;
  args: string[];
  use: string;
  css: string;
  /** The definition: "@macro name", the body lines, "@end" (or one "@inline name body" line). */
  macro: string[];
  /** Used inside text as {{name}} (an @inline component) rather than on its own line as +name. */
  inline: boolean;
}

export interface Entry {
  name: string;
  kind: 'widget' | 'component';
  kit: KitId | 'shared';
  /** How a line starts: "Bars title|unit|keys|horizontal → | rows" or "+pricing-tier plan|for whom|…". */
  signature: string;
  about: string;
  example: string;
}

/** Parses one component file; throws with the reason when it is not one. */
export function parseComponent(text: string, kit: Component['kit'], file = 'component'): Component {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const field = (k: string) => lines.find((l) => l.startsWith(`@${k} `))?.slice(k.length + 2).trim() ?? '';
  const name = field('component');
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) throw new Error(`${file}: "@component <name>" missing or not letters/digits/-`);
  const inlineAt = lines.findIndex((l) => l.startsWith(`@inline ${name} `));
  const at = lines.indexOf(`@macro ${name}`);
  const end = lines.indexOf('@end', at);
  if (inlineAt < 0 && (at < 0 || end < 0)) throw new Error(`${file}: needs "@macro ${name}" … "@end" or "@inline ${name} …"`);
  const cssAt = lines.indexOf('@css');
  const css = cssAt >= 0 && (inlineAt >= 0 ? cssAt < inlineAt : cssAt < at) ? lines.slice(cssAt + 1, lines.indexOf('@end', cssAt)).join('\n') : '';
  const macro = inlineAt >= 0 ? [lines[inlineAt]] : lines.slice(at, end + 1);
  return { name, kit, about: field('about'), args: field('args') ? field('args').split('|') : [], use: field('use'), css, macro, inline: inlineAt >= 0 };
}

// built into the CLI bundle (scripts/build.ts); read from the repo when run from source
declare const __HPPLUS_COMPONENTS__: Array<{ kit: Component['kit']; file: string; text: string }>;
declare const __HPPLUS_WIDGET_EXAMPLES__: Record<string, string>;
const HERE = (() => {
  try {
    return fileURLToPath(new URL('.', import.meta.url));
  } catch {
    return undefined;
  }
})();

/** Where component files are read from when run from source: HPPLUS_COMPONENTS_DIR (tests, another library) or src/components. */
export function componentsDir(): string {
  return process.env.HPPLUS_COMPONENTS_DIR || (HERE ? join(HERE, 'components') : '');
}

/** The component files as text (what the bundle carries). */
export function componentSources(): Array<{ kit: Component['kit']; file: string; text: string }> {
  if (typeof __HPPLUS_COMPONENTS__ !== 'undefined') return __HPPLUS_COMPONENTS__;
  const root = componentsDir();
  if (!root || !existsSync(root)) return [];
  const files = (dir: string, rel: string): string[] =>
    readdirSync(join(root, dir)).sort().flatMap((f) => (f.endsWith('.hpx') ? [`${rel}${f}`] : statSync(join(root, dir, f)).isDirectory() ? files(join(dir, f), `${rel}${f}/`) : []));
  return readdirSync(root)
    .filter((k) => (KITS as readonly string[]).includes(k) || k === 'shared')
    .flatMap((k) => files(k, '').map((f) => ({ kit: k as Component['kit'], file: `${k}/${f}`, text: readFileSync(join(root, k, f), 'utf8') })));
}
/** The widget catalogues (src/widgets/<kit>.hpx): where each widget's example comes from. */
export function widgetExamples(): Record<string, string> {
  if (typeof __HPPLUS_WIDGET_EXAMPLES__ !== 'undefined') return __HPPLUS_WIDGET_EXAMPLES__;
  return Object.fromEntries(KITS.map((k) => [k, HERE && existsSync(join(HERE, 'widgets', `${k}.hpx`)) ? readFileSync(join(HERE, 'widgets', `${k}.hpx`), 'utf8') : '']));
}

let cache: Component[] | undefined;
/** Drops the parsed components, so the next use reads the files again (a component file changed). */
export function reloadComponents(): void {
  cache = undefined;
}
export function components(): Component[] {
  cache ??= componentSources().map((s) => parseComponent(s.text, s.kit, s.file));
  return cache;
}
const forKit = (kit: string) => components().filter((c) => c.kit === kit || c.kit === 'shared');

/**
 * Adds the library's definition for every +name / {{name}} the page calls but does not define, after the page's last
 * line (line numbers stay the model's), and returns the CSS of those components (to go before the page's own).
 */
export function withComponents(doc: string, kit: string): { doc: string; css: string; used: string[] } {
  const defined = new Set([...doc.matchAll(/^@(?:macro|inline) ([A-Za-z0-9_-]+)/gm)].map((m) => m[1]));
  const calls = (text: string) => [...text.matchAll(/^ *\+([A-Za-z0-9_-]+)/gm), ...text.matchAll(/\{\{([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
  const available = new Map(forKit(kit).map((c) => [c.name, c]));
  // the page's calls, then the calls inside what those components contain (a check-item uses icon-check)
  const used: Component[] = [];
  const queue = calls(doc);
  while (queue.length) {
    const name = queue.shift()!;
    const c = available.get(name);
    if (!c || defined.has(name) || used.includes(c)) continue;
    used.push(c);
    queue.push(...calls(c.macro.join('\n')));
  }
  if (!used.length) return { doc, css: '', used: [] };
  return {
    doc: `${doc.replace(/\n*$/, '')}\n${used.flatMap((c) => c.macro).join('\n')}\n`,
    css: used.map((c) => c.css).filter(Boolean).join('\n'),
    used: used.map((c) => c.name),
  };
}

/** The lines that show a widget in its catalogue: its own line and everything indented under it. */
function exampleOf(name: string, catalogue: string): string {
  const lines = catalogue.split('\n');
  const i = lines.findIndex((l) => new RegExp(`^ *${name}(\\s|$)`).test(l));
  if (i < 0) return '';
  const d = lines[i].length - lines[i].trimStart().length;
  let j = i + 1;
  while (j < lines.length && lines[j].trim() && lines[j].length - lines[j].trimStart().length > d) j++;
  return lines.slice(i, j).map((l) => l.slice(d)).join('\n');
}

/** Every widget and component of a kit (all kits when none is given). */
export function catalog(kit?: string): Entry[] {
  const kits = kit ? [kit] : [...KITS];
  const examples = widgetExamples();
  const out: Entry[] = [];
  for (const k of kits) {
    const lib = LIBRARIES[k as KitId];
    if (!lib) continue;
    const schema = schemaFrom(lib.toJSONSchema() as never);
    for (const [name, def] of Object.entries(lib.components) as Array<[string, { description?: string }]>) {
      const spec = schema[name];
      const vals = spec.filter((p) => p.kind === 'value').map((p) => p.name).join('|');
      const kids = spec.filter((p) => p.kind !== 'value').map((p) => (p.kind === 'rows' ? '"| a|b" rows' : `${p.name} (widget lines)`)).join(', ');
      out.push({ name, kind: 'widget', kit: k as KitId, signature: `${name}${vals ? ` ${vals}` : ''}${kids ? ` → ${kids}` : ''}`, about: def.description ?? '', example: exampleOf(name, examples[k] ?? '') });
    }
    for (const c of forKit(k)) out.push({ name: c.name, kind: 'component', kit: c.kit, signature: c.inline ? `{{${c.name}${c.args.length ? ` ${c.args.join('|')}` : ''}}} inside text` : `+${c.name}${c.args.length ? ` ${c.args.join('|')}` : ''}`, about: c.about, example: c.use });
  }
  return out;
}

/** Ranked by words of the query found in the name (most), the description and the arguments. */
export function find(query: string, kit?: string, n = 8): Entry[] {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  const score = (e: Entry) =>
    words.reduce((s, w) => {
      const name = e.name.toLowerCase();
      return s + (name === w ? 6 : name.includes(w) ? 4 : 0) + (e.about.toLowerCase().includes(w) ? 2 : 0) + (e.signature.toLowerCase().includes(w) ? 1 : 0);
    }, 0);
  return catalog(kit)
    .map((e) => [score(e), e] as const)
    .filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0])
    .slice(0, n)
    .map(([, e]) => e);
}

/** One entry in full, for the model: how to write it, what it is, an example. */
export function show(name: string, kit?: string): string {
  const e = catalog(kit).find((x) => x.name.toLowerCase() === name.replace(/^\+/, '').toLowerCase());
  if (!e) {
    const near = find(name, kit, 4).map((x) => x.name);
    return `No widget or component named "${name}"${kit ? ` in ${kit}` : ''}.${near.length ? ` Close: ${near.join(', ')}.` : ''}`;
  }
  return [
    `${e.kind === 'widget' ? 'Widget' : 'Component'} ${e.name} (${e.kit})`,
    `Write: ${e.signature}`,
    e.about,
    ...(e.kind === 'component' ? ['Built in: call it, never define it.'] : []),
    ...(e.example ? ['Example:', e.example] : []),
  ].join('\n');
}

/** The names only, for the model's instructions: it looks the rest up. */
export function names(kit: string): { widgets: string[]; components: string[] } {
  const all = catalog(kit);
  return { widgets: all.filter((e) => e.kind === 'widget').map((e) => e.name), components: all.filter((e) => e.kind === 'component').map((e) => e.name) };
}

/** One line per entry, for search results. */
export const line = (e: Entry) => `${e.signature} — ${e.about.slice(0, 140)}`;
