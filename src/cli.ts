// hpplus: one hp+ page → one HTML page. The command an agent (or you) runs after writing page.hpx.
//   hpplus page.hpx [--out page.html] [--assets assets.json] [--refs]
//   hpplus reply.hpx --prev page.hpx --save page.hpx      a follow-up: its @edit blocks are applied to the page
//   hpplus --find "what you need" | --show <name> | --list   search the widget and component library
//   hpplus --pick "<request>" | --picked "<picker reply>"    the component picker (see src/pick.ts); - reads stdin
// Prints every problem with the line it is on and exits 1 while there is one, so the writer fixes and reruns;
// exit 2 = could not run. Nothing the page says is run: the text is parsed as data, widgets are drawn by React (which
// escapes text), and scripts, on…= handlers and javascript: links in the page are removed and reported.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { BASE_CSS, webLibrary } from './kits/web.js';
import { renderDoc } from './core/hpdoc.js';
import { hasPageLine, stripScripts } from './core/render.js';
import { components, find, line, names, show, withComponents } from './catalog.js';
import { PICK_SYSTEM, pickedDocs, pickedNames, pickPrompt } from './pick.js';
import { applyEdits, hasBody, isEditReply } from './core/edit.js';

const KIT = 'web';
const USAGE = `usage: hpplus page.hpx [--out page.html] [--assets assets.json] [--refs]
       hpplus reply.hpx --prev page.hpx --save page.hpx   (a follow-up: @edit blocks applied to the page)
       hpplus --find "what you need"  |  --show <name>[,<name>…]  |  --list
       hpplus --pick "<request>"  |  --picked "<the picker's reply>"   (- reads stdin)`;
const args = process.argv.slice(2);
const WITH_VALUE = new Set(['--kit', '--assets', '--out', '--find', '--show', '--pick', '--picked', '--prev', '--save']);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (opt('kit') !== undefined && opt('kit') !== KIT) fail(`unknown kit "${opt('kit')}": the only kit is web`);

// the component picker: --pick prints the call to send to a small model (e.g. Claude Haiku),
// --picked turns that model's reply into the block to append to the page request
if (opt('pick') !== undefined || opt('picked') !== undefined) {
  const arg = (v: string) => (v === '-' ? readFileSync(0, 'utf8') : v);
  if (opt('pick') !== undefined) console.log(JSON.stringify({ system: PICK_SYSTEM, user: pickPrompt(arg(opt('pick')!), KIT) }, null, 1));
  else {
    const picked = pickedNames(arg(opt('picked')!), KIT);
    if (picked.length) console.log(`(Library entries picked for this request:\n${pickedDocs(picked, KIT)})`);
  }
  process.exit(0);
}
// the library, searched instead of read whole: --find words, --show name, --list
if (opt('find') !== undefined || opt('show') !== undefined || args.includes('--list')) {
  if (opt('show') !== undefined) console.log(opt('show')!.split(',').map((n) => n.trim()).filter(Boolean).map((n) => show(n, KIT)).join('\n\n'));
  else if (opt('find') !== undefined) {
    const hits = find(opt('find')!, KIT);
    console.log(hits.length ? hits.map((e) => `${e.kind === 'component' ? 'component' : 'widget'}: ${line(e)}`).join('\n') : 'nothing found: try other words, or --list');
  } else {
    const n = names(KIT);
    const inline = new Set(components().filter((c) => c.inline).map((c) => c.name));
    console.log(`widgets: ${n.widgets.join(' ')}\ncomponents: ${n.components.map((c) => (inline.has(c) ? `{{${c}}}` : `+${c}`)).join(' ')}`);
  }
  process.exit(0);
}
const input = args.find((a, i) => !a.startsWith('--') && !WITH_VALUE.has(args[i - 1])) ?? fail(USAGE);
const read = (f: string, what: string) => (existsSync(f) ? readFileSync(f, 'utf8') : fail(`cannot read ${what}: ${f}`));
const parseJson = (text: string, what: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (e) {
    return fail(`${what} is not valid JSON: ${(e as Error).message}`);
  }
};

const problems: string[] = [];
// a model's reply may carry chat lines ("@say …"): blanked, so problem line numbers still name the reply's lines
const reply = read(input, 'the page').replace(/^@say\b.*$/gm, '');
// a follow-up (src/core/edit.ts): --prev is the page as it stands; a reply of @edit blocks (or only @css) changes it,
// a whole new page replaces it; --save writes the resulting page, the next follow-up's --prev
let written = reply;
let edited = false;
if (opt('prev') !== undefined) {
  const prev = read(opt('prev')!, 'the previous page');
  if (isEditReply(reply) || !hasBody(reply)) {
    const e = applyEdits(prev, reply, true);
    problems.push(...e.problems); // these name lines of the reply
    written = e.doc;
    edited = true;
  }
}
if (opt('save') !== undefined) writeFileSync(opt('save')!, written);
// after an edit, render problems name lines of the resulting page (the one --save writes)
const pageLines = (ps: string[]) => (edited ? ps.map((p) => p.replace(/\bline (\d+)/g, 'page line $1')) : ps);
// @page is optional, and problem lines still name the lines as written
const addPage = !hasPageLine(written);
// components the page calls (+name) come from the library, added after the page's last line
const comp = withComponents(addPage ? `@page portrait\n${written}` : written, KIT);
const asWritten = (ps: string[]) => pageLines(addPage ? ps.map((p) => p.replace(/\bline (\d+)/g, (_, n) => `line ${Math.max(1, Number(n) - 1)}`)) : ps);
const assets = opt('assets') ? (parseJson(read(opt('assets')!, 'the assets'), 'the assets') as Record<string, string>) : {};
const r = renderDoc(comp.doc, { library: webLibrary }, { css: comp.css ? `${BASE_CSS}\n${comp.css}` : BASE_CSS, assets });
problems.push(...asWritten(r.problems));
const clean = stripScripts(args.includes('--refs') ? r.withRefs : r.html);
if (clean.removed.length) problems.push(`removed ${[...new Set(clean.removed)].join(', ')}: scripts never run on these pages; use CSS for interaction`);
const out = opt('out') ?? input.replace(/\.hpx$/, '') + '.html';
writeFileSync(out, clean.html);
if (problems.length) {
  console.log(`${problems.length} problem(s) in ${input}: fix the lines and run again`);
  for (const p of problems.slice(0, 80)) console.log(`  ${p}`);
  process.exit(1);
}
console.log(`ok: ${out} (${Math.round(clean.html.length / 1024)} KB)`);
