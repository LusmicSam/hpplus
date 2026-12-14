// Security and parser fixes of the hp+ library: each case was reproduced as a failure before its fix.
// Script removal, text that must stay as written ($' $& $9), attributes, rows, macros, problems that say what to
// write, rows written without their widget name, "→ slot" copied from the catalogue, widgets that keep what they can.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { describe, expect, it } from 'vitest';
import { getKit } from '../src/chat/kits.js';
import { renderReply } from '../src/chat/reply.js';
import { renderDoc } from '../src/core/hpdoc.js';
import { decode, schemaFrom, type DecodeProblem, type Schema } from '../src/core/hpplus.js';
import { makeFreeform } from '../src/core/kit-helpers.js';
import { stripScripts } from '../src/core/render.js';
import { createLibrary, defineComponent, z } from '../src/ui/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = getKit('web');
const page = (body: string) => renderReply(`@title T\nsection#s\n${body.split('\n').map((l) => ` ${l}`).join('\n')}`, web, true);
const dir = mkdtempSync(join(tmpdir(), 'hp-fixes-'));

// A made-up widget library with child widgets (the web kit's widgets take data rows only): a timeline of year
// spans, questions under an intro, and the Freeform escape hatch (a block written in hp).
const Seg = defineComponent({
  name: 'Seg',
  description: 'One span of years on a timeline.',
  props: z.object({ from: z.number(), to: z.number(), label: z.string() }),
  component: ({ props }) => h('li', null, `${props.from}–${props.to} ${props.label}`),
});
const Timeline = defineComponent({
  name: 'Timeline',
  description: 'A timeline of year spans.',
  props: z.object({ from: z.number(), to: z.string(), segs: z.array(Seg.ref) }),
  component: ({ props, renderNode }) => h('ol', { className: 'tl', 'data-to': props.to }, renderNode(props.segs)),
});
const Q = defineComponent({ name: 'Q', description: 'One open question.', props: z.object({ text: z.string() }), component: ({ props }) => h('li', null, props.text) });
const Questions = defineComponent({
  name: 'Questions',
  description: 'Open questions under a short intro.',
  props: z.object({ intro: z.string(), qs: z.array(Q.ref) }),
  component: ({ props, renderNode }) => h('section', { className: 'qs' }, props.intro ? h('p', { className: 'intro' }, props.intro) : null, h('ul', null, renderNode(props.qs))),
});
const lib = createLibrary({ root: 'Timeline', components: [Timeline, Seg, Questions, Q, makeFreeform()] });
const doc = (body: string) => renderDoc(`@page portrait\n${body}`, { library: lib });

describe('scripts cannot get through', () => {
  it('blocks the five reproduced bypasses, entity-hidden javascript: and srcdoc; keeps a quoted "=" in a title', () => {
    for (const [input, gone] of [
      ['<svg/onload=alert(1)>', /onload/],
      ['<img src="x"onerror=alert(1)>', /onerror/],
      ['<img alt=">" onerror=alert(1) src=x>', /onerror/],
      ['<script data-type="application/json">alert(1)</script>', /alert/],
      ['<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>', /iframe|srcdoc/],
      ['<a href="java&#115;cript:alert(1)">x</a>', /java/],
      ['<a href=" &#x6A;avascript&colon;alert(1)">x</a>', /avascript/],
      ['<svg><set attributeName="href" to="javascript:alert(1)"/></svg>', /javascript/],
      ['<meta http-equiv="refresh" content="0;url=https://e.com">', /refresh/],
    ] as const) {
      const r = stripScripts(input);
      expect(r.html, input).not.toMatch(gone);
      expect(r.removed.length, input).toBeGreaterThan(0);
    }
    expect(stripScripts('<a title="click once=never" href="#">x</a>').html).toBe('<a title="click once=never" href="#">x</a>');
    expect(stripScripts('<script type="application/json" id="d">{"a":"</b>"}</script>').html).toContain('id="d"');
  });

  it('also: vbscript: and data:text/html links, an object, upper-case tags, a handler after a slash or a tab', () => {
    for (const [input, gone] of [
      ['<a href="vbscript:msgbox(1)">x</a>', /vbscript/],
      ['<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>', /data:text/],
      ['<a href="jav&#x09;ascript:alert(1)">x</a>', /ascript/],
      ['<object data="x.swf"></object>', /object/],
      ['<SCRIPT>alert(1)</SCRIPT>', /alert/],
      ['<IMG SRC=x ONERROR=alert(1)>', /ONERROR/],
      ['<img/onerror=alert(1) src=x>', /onerror/],
      ['<img src=x\tonerror=alert(1)>', /onerror/],
    ] as const) {
      const r = stripScripts(input);
      expect(r.html, input).not.toMatch(gone);
      expect(r.removed.length, input).toBeGreaterThan(0);
    }
    // a browser reads "x/onerror=alert(1)" as the unquoted src value, not as a handler: nothing to remove
    expect(stripScripts('<img/src=x/onerror=alert(1)>').removed).toEqual([]);
    // what is not a script stays byte for byte; comments are dropped (never kept unscanned)
    const safe = '<p class="a">x &lt; y</p><style>a{color:red}</style><a href="https://e.com/?a=1&b=2">ok</a>';
    expect(stripScripts(safe)).toEqual({ html: safe, removed: [] });
    expect(stripScripts('<p>a</p><!-- note --><p>b</p>')).toEqual({ html: '<p>a</p><p>b</p>', removed: [] });
  });
});

// Text stripScripts keeps without scanning is only safe if a browser reads it the same way. Each input below ran its
// script in headless Chrome as written (before the fix stripScripts returned it unchanged); the cleaned page did not.
describe('stripScripts: where a browser reads text differently', () => {
  const comments: Array<[string, string]> = [
    ['"<!-->" closes a comment at once, so the script after it would run', '<!--><script>alert(1)</script>-->'],
    ['"<!--->" likewise', '<!---><script>alert(1)</script>-->'],
    ['"--!>" also closes a comment', '<!-- a --!><script>alert(1)</script>-->'],
    ['inside <title> a browser reads no comment at all', '<title><!--</title><script>alert(1)</script>-->'],
    ['inside <textarea> likewise', '<textarea><!--</textarea><img src=x onerror=alert(1)>-->'],
    ['inside <noscript> likewise (scripting on)', '<noscript><!--</noscript><img src=x onerror=alert(1)>-->'],
  ];
  for (const [what, input] of comments) {
    it(what, () => {
      expect(stripScripts(input).html).not.toMatch(/<script|onerror/i);
    });
  }
  const markupInside: Array<[string, string, RegExp]> = [
    ['<style> inside <svg> is markup to a browser: an <img onerror> in it would run', '<svg><style><img src=x onerror=alert(1)></style></svg>', /<style>([^]*)<\/style>/],
    ['<style> inside <math> likewise', '<math><style><img src=x onerror=alert(1)></style></math>', /<style>([^]*)<\/style>/],
    ['a JSON block inside <svg> likewise', '<svg><script type="application/json"><img src=x onerror=alert(1)></script></svg>', /<script type="application\/json">([^]*)<\/script>/],
  ];
  for (const [what, input, inner] of markupInside) {
    it(what, () => {
      const text = inner.exec(stripScripts(input).html)?.[1];
      expect(text).toBeDefined();
      expect(text).not.toContain('<'); // escaped as \3c (CSS) or \u003c (JSON): text, never a tag
    });
  }
  it('a < in CSS or JSON keeps its meaning (CSS and JSON escapes)', () => {
    expect(stripScripts('<style>a::after{content:"<"}</style>').html).toBe('<style>a::after{content:"\\3c "}</style>');
    expect(stripScripts('<script type="application/json">{"a":"<b>"}</script>').html).toBe('<script type="application/json">{"a":"\\u003cb>"}</script>');
  });

  it('a refresh hidden behind an entity (http-equiv="&#114;efresh") is still a refresh', () => {
    const r = stripScripts('<meta http-equiv="&#114;efresh" content="0;url=https://e.com">');
    expect(r.removed).toEqual(['<meta>']);
  });

  it('the CLI writes no such script into its output, and reports it', () => {
    writeFileSync(join(dir, 'cmt.hpx'), 'section\n < <!--><script>alert(1)</script>-->\n p after\n');
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', join(dir, 'cmt.hpx'), '--out', join(dir, 'cmt.html')], { cwd: ROOT, encoding: 'utf8' });
    expect(readFileSync(join(dir, 'cmt.html'), 'utf8')).not.toContain('<script>alert(1)');
    expect(r.status).toBe(1);
  });
});

describe('text the model wrote stays as written', () => {
  it("$' $& $$ in widget text, in markup lines and in an unwrapped Freeform block", () => {
    expect(page("Callout info|Tip|Raised US$'000 5,000 and $& more, $$ too").html).toContain("Raised US$'000 5,000 and $&amp; more, $$ too");
    expect(page("p Costs US$'000 and $& more").html).toContain("<p>Costs US$'000 and $& more</p>"); // markup passes & through (entities are allowed)
    const f = doc("section\n Freeform\n  p Raised US$'000 and $& more\n");
    expect(f.problems).toEqual([]);
    // exactly once, unwrapped: a string replacement would turn $' and $& into page text around a second copy
    expect(f.html).toContain("<section>\n<p>Raised US$'000 and $& more</p>\n</section>");
    expect(f.html).not.toContain('data-hp');
    expect(f.html.match(/<\/html>/g)!.length).toBe(1);
  });

  it('attribute values with spaces are quoted; several attributes in one group are not', () => {
    const r = page('span.c[data-l=Net leverage] 3.1x\np[style=margin:0 0 10px] x\na[href=#x target=_blank] go');
    expect(r.html).toContain('<span class="c" data-l="Net leverage">3.1x</span>');
    expect(r.html).toContain('<p style="margin:0 0 10px">x</p>');
    expect(r.html).toContain('<a href=#x target=_blank>go</a>');
  });

  it('row cells keep their form (12.00, [1]); an empty cell is empty, not "undefined"', () => {
    const r = page('Table ["Plan","Price","Note"]\n | Pro|12.00|[1]');
    expect(r.html).toMatch(/12\.00<\/td>/);
    expect(r.html).toMatch(/>\[1\]<\/td>/);
    const t = page('Table ["Name","Price","Gap","Multiple"]\n | Alpha|12.50||3.1x');
    expect(t.problems).toEqual([]);
    expect(t.html).not.toContain('undefined');
    expect(t.html).toContain('12.50');
  });

  it('$9 in a macro body is text; $$ is a literal $; the macro\'s own slots still fill', () => {
    const r = page('@macro tier\n.t\n h3 $1\n p From $9 per seat, $$2 off, $2\n@end\n+tier Pro|today');
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<h3>Pro</h3>');
    expect(r.html).toContain('From $9 per seat, $2 off, today');
  });

  it('text after an input stays; lines under a raw "< " line are drawn', () => {
    expect(page('label\n input#r[type=checkbox] Remember me').html).toContain('<input id="r" type=checkbox>Remember me');
    expect(page('< <div class="raw">\n .inner Kept\n< </div>').html).toContain('Kept');
  });
});

describe('nothing is dropped without a word', () => {
  it('widget arguments and lines that fit nowhere are reported; |rows without a space count', () => {
    const r = page('Kpis Key numbers\n | Revenue|$4m\n p.muted Source: us\nSteps\n |One|First\n |Two|Second\nCallout info|Note|Use a|b syntax');
    const p = r.problems.join('\n');
    expect(p).toContain('Kpis takes no arguments; "Key numbers" was left out');
    expect(p).not.toContain('p.muted Source'); // markup under a widget is drawn right after it, not dropped
    expect(r.html).toMatch(/class="kpis"[\s\S]*<\/div>\s*<p class="muted">Source: us<\/p>/);
    expect(p).toContain('Callout takes 3 argument(s)');
    expect(r.html).toContain('Second');
  });

  it('an unclosed @macro is reported and the page after it is kept', () => {
    const r = page('@macro card\n.c\n h3 $1\np After the macro');
    expect(r.problems.join()).toContain('@macro card has no @end');
    expect(r.html).toContain('After the macro');
  });

  it('a widget fed text where it needs a list reports the field instead of crashing', () => {
    const r = page('Table notjson\n | a|b\np after');
    expect(r.problems.join()).toContain('field "/columns" expects array but got string');
    expect(r.problems.join()).not.toMatch(/could not be drawn|nothing rendered/);
    expect(r.html).toContain('<p>after</p>');
  });
});

describe('problems say what to write', () => {
  it('lines from other formats, unknown macros, @page inside @css, title in the body', () => {
    const r = page('- item\n# Heading\n<span>raw</span>\n+price_card Pro|9\np Use {{chip 4}} here\ntitle Hello');
    const p = r.problems.join('\n');
    expect(p).toContain('is not a list item here');
    expect(p).toContain('is not a heading here');
    expect(p).not.toContain('<span>raw'); // an HTML line without "< " is raw HTML, as meant
    expect(r.html).toContain('<span>raw</span>');
    expect(p).toContain('@macro price_card');
    expect(p).toContain('{{chip …}} is not a defined inline macro');
    expect(p).toContain('"title" belongs to the page head');
    const css = renderReply('@title T\n@css\n@page { margin: 12mm }\n@end\nsection#s\n p ok', web, true);
    expect(css.problems).toEqual([]);
  });

  it('macro names may use _; a flag in the wrong slot, an unquoted list and spaces around args are understood', () => {
    expect(page('@macro price_card\n.p $1\n@end\n+price_card Pro').html).toContain('<div class="p">Pro</div>');
    expect(page('Bars T|$k|horizontal\n | A|1\n | B|2').html).toContain('class="hbars"');
    expect(page('Line T|u|[North, South]\n | Q1|1|2\n | Q2|2|3').html).toMatch(/<span><i class="k0"><\/i>North<\/span><span><i class="k1"><\/i>South<\/span>/);
    expect(page('Diagram Flow| right\n | a|A||b\n | b|B').html).toMatch(/viewBox="0 0 (\d+)/);
  });

  it('widget text follows the markup rules: *em*, \\* escapes, x<y stays text', () => {
    const r = page('Callout info|Tip|Use *care* when 5\\*3 and x<y and a>b');
    expect(r.html).toContain('Use <em>care</em> when 5*3 and x&lt;y and a>b');
  });

  it('Freeform problems name the document line; m^2 is text', () => {
    const bad = doc('section\n Freeform\n  p Area in m^2\n  p **unclosed\n');
    expect(bad.problems.join()).toContain('line 5: ** opened and not closed'); // line 4 below + the @page line added here
    expect(bad.problems.join()).not.toContain('^2');
    const ok = doc('section\n Freeform\n  p Area in m^2\n');
    expect(ok.problems).toEqual([]);
    expect(ok.html).toContain('<p>Area in m^2</p>');
  });

  it('the CLI exits 2 on assets that are not JSON', () => {
    writeFileSync(join(dir, 'p.hpx'), 'section\n p hi\n');
    writeFileSync(join(dir, 'bad.json'), '{oops');
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', join(dir, 'p.hpx'), '--assets', join(dir, 'bad.json'), '--out', join(dir, 'p.html')], { cwd: ROOT, encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr + r.stdout).toContain('the assets is not valid JSON');
  });
});

describe('rows written without their widget name ("2001|2016|…" under Timeline)', () => {
  it('the rows become child widgets, exactly as if the name had been written', () => {
    const bare = doc('section\n Timeline 2001|2026\n  2001|2016|Founding team\n  2016|2026|Chief financial officer\n');
    const named = doc('section\n Timeline 2001|2026\n  Seg 2001|2016|Founding team\n  Seg 2016|2026|Chief financial officer\n');
    expect(bare.problems).toEqual([]);
    expect(bare.html).toBe(named.html);
    expect(bare.html).toContain('<li>2016–2026 Chief financial officer</li>');
  });

  it('the schema records which child a slot takes', () => {
    const schema = schemaFrom(lib.toJSONSchema() as never);
    expect(schema.Timeline).toEqual([
      { name: 'from', kind: 'value', type: 'other' },
      { name: 'to', kind: 'value', type: 'string' },
      { name: 'segs', kind: 'many', of: ['Seg'] },
    ]);
  });

  // P takes one kind of child (C, three text arguments); Q takes two kinds; R has two slots
  const S: Schema = {
    P: [{ name: 'cards', kind: 'many', of: ['C'] }],
    Q: [{ name: 'kids', kind: 'many', of: ['C', 'D'] }],
    R: [{ name: 'a', kind: 'one', of: ['C'] }, { name: 'b', kind: 'many', of: ['C'] }],
    C: ['a', 'b', 'c'].map((name) => ({ name, kind: 'value' as const, type: 'string' as const })),
    D: [{ name: 'x', kind: 'value', type: 'string' }],
  };
  const read = (text: string) => {
    const problems: DecodeProblem[] = [];
    const strays: number[] = [];
    const el = decode(text, S, problems, strays);
    return { kids: ((el.props.cards ?? el.props.kids ?? el.props.b ?? []) as Array<{ props: Record<string, unknown> }>).map((k) => k.props), problems: problems.length, strays };
  };

  it('reads 2 up to the child\'s argument count of fields, | inside quotes not counted', () => {
    expect(read('P\n x|y').kids).toEqual([{ a: 'x', b: 'y' }]);
    expect(read('P\n x|y|z').kids).toEqual([{ a: 'x', b: 'y', c: 'z' }]);
    expect(read('P\n x|"a|b"|z').kids).toEqual([{ a: 'x', b: 'a|b', c: 'z' }]);
    expect(read('P\n C x|y\n x|z').kids).toEqual([{ a: 'x', b: 'y' }, { a: 'x', b: 'z' }]); // named and bare mixed
  });

  it('leaves everything else as before: too many fields, one field, markup, two kinds, two slots', () => {
    expect(read('P\n W|x|y|z')).toMatchObject({ kids: [], problems: 1 }); // 4 > 3: not a C, reported
    expect(read('P\n w|x|y|z')).toMatchObject({ kids: [], strays: [1] }); // lowercase first: markup, as before
    expect(read('P\n Just text')).toMatchObject({ kids: [], problems: 1 });
    expect(read('P\n p.note a|b')).toMatchObject({ kids: [], strays: [1] }); // markup, drawn after the widget
    expect(read('P\n div a|b')).toMatchObject({ kids: [], strays: [1] });
    expect(read('Q\n X|y')).toMatchObject({ kids: [], problems: 1 }); // C or D? not guessed
    expect(read('R\n X|y')).toMatchObject({ kids: [], problems: 1 });
  });
});

describe('widget lines that copy the catalogue\'s "→ slot" ("Timeline 2001|2026 → segs")', () => {
  const tl = (head: string, seg: string) => doc(`section\n Timeline 2001|2026${head}\n  Seg 2001|2016|Founding team${seg}\n  Seg 2016|2026|Chief financial officer`);

  it('reads the arguments before the arrow and draws the same widget', () => {
    const want = tl('', '');
    expect(want.problems).toEqual([]);
    expect(want.html).toContain('Founding team');
    for (const head of [' → segs', ' -> segs (child lines)', '->segs']) {
      const r = tl(head, '');
      expect(r.problems, head).toEqual([]);
      expect(r.html, head).toBe(want.html);
    }
  });

  it('keeps an arrow to a word that is not one of the widget\'s slots', () => {
    expect(tl('', ' → board').html).toContain('Founding team → board');
    expect(tl(' → later', '').html).toContain('data-to="2026 → later"');
    expect(decode('Timeline 2001|2026 → later', schemaFrom(lib.toJSONSchema() as never)).props.to).toBe('2026 → later');
  });
});

describe('a widget keeps what it can', () => {
  it('a missing required text is drawn empty when the widget has other content, and still reported', () => {
    const r = doc('section\n Questions\n  Q What drove the growth\n  Q Why is churn up');
    expect(r.html).toContain('What drove the growth');
    expect(r.html).not.toContain('class="intro"');
    expect(r.problems.join()).toMatch(/required field "\/intro".*drawn without it/);
  });

  it('a child that fails its check is left out and its parent draws the rest', () => {
    const r = doc('section\n Timeline 2001|2026\n  Seg 2001|2016|Founding team\n  Seg —|—|Unknown years\n  Seg 2016|2026|Now');
    expect(r.html).toContain('Founding team');
    expect(r.html).toContain('2016–2026 Now');
    expect(r.html).not.toContain('Unknown years');
    expect(r.problems.join()).toContain('that Seg was left out, the rest is drawn');
    expect(r.problems.join()).not.toContain('could not be drawn');
  });

  it('a child with nothing else to show is still left out', () => {
    const r = doc('section\n Questions Open points\n  Q one\n  Q\n  Q three');
    expect(r.html).toContain('<ul><li>one</li><li>three</li></ul>');
    expect(r.html).not.toMatch(/<li><\/li>/);
  });
});
