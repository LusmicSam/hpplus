// The public surface of the library on the web kit: plain hp lines (render), a document with widgets and components
// (renderDoc + withComponents), assets by reference, follow-up edits, the CLI (exit codes, @page, scripts, --prev,
// library search) and the MCP search server.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withComponents } from '../src/catalog.js';
import { insertAssets } from '../src/core/assets.js';
import { applyEdits, hasBody, isEditReply } from '../src/core/edit.js';
import { dedentBlocks, renderDoc } from '../src/core/hpdoc.js';
import { hasPageLine, parseSelector, render } from '../src/core/render.js';
import { BASE_CSS, webLibrary } from '../src/kits/web.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'hp-core-'));

/** The body of a plain hp page, rendered with an @page line. */
const body = (src: string) => {
  const r = render(`@page portrait\n${src}`);
  return { problems: r.problems, html: r.html.slice(r.html.indexOf('<body>\n') + 7, r.html.indexOf('\n</body>')) };
};

describe('plain hp lines', () => {
  it('tags, classes, ids and [attr] groups; no tag means div; one space of indent nests', () => {
    expect(body('h1 Title').html).toBe('<h1>Title</h1>');
    expect(body('.card#k').html).toBe('<div id="k" class="card"></div>');
    expect(body('a.btn#go[href=#x][target=_blank] Go').html).toBe('<a id="go" class="btn" href=#x target=_blank>Go</a>');
    expect(body('img[src="a b.png" alt=""]').html).toBe('<img src="a b.png" alt="">');
    expect(body('section.s\n p one\n ul\n  li two').html).toBe('<section class="s">\n<p>one</p>\n<ul>\n<li>two</li>\n</ul>\n</section>');
    expect(parseSelector('p.a.b#c[x=1] text')).toEqual({ tag: 'p', attrs: 'id="c" class="a b" x=1', rest: 'text', end: 12 });
  });

  it('**bold**, *em*, \\* escapes; a lone star is a star', () => {
    const r = body('p **bold**, *em* and 5\\*3, a * b, \\\\ kept');
    expect(r.problems).toEqual([]);
    expect(r.html).toBe('<p><b>bold</b>, <em>em</em> and 5*3, a * b, \\ kept</p>');
  });

  it('tables: | a | b | rows, th in thead, td elsewhere, \\| a literal pipe', () => {
    const r = body('table\n thead\n  | Plan | Price |\n tbody\n  | Pro | $29 |\n  | a \\| b | **c** |');
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<thead>\n<tr><th>Plan</th><th>Price</th></tr>\n</thead>');
    expect(r.html).toContain('<tr><td>Pro</td><td>$29</td></tr>');
    expect(r.html).toContain('<tr><td>a | b</td><td><b>c</b></td></tr>');
  });

  it('a "< " line is raw HTML (its children too); a "~ " line is a text node', () => {
    const r = body('< <div class="raw" data-x=\'1\'>\n p inside\n< </div>\np\n ~ loose **text**\n b bold');
    expect(r.problems).toEqual([]);
    expect(r.html).toBe('<div class="raw" data-x=\'1\'>\n<p>inside</p>\n</div>\n<p>\nloose <b>text</b>\n<b>bold</b>\n</p>');
  });

  it('a caret is plain text: ^2 never becomes a chip or a problem', () => {
    const r = body('p E = mc^2, see ^2 and ^1,2,3');
    expect(r.problems).toEqual([]);
    expect(r.html).toBe('<p>E = mc^2, see ^2 and ^1,2,3</p>');
  });

  it('@css blocks add up after the template CSS; @title, @lang, @body and @head go where they belong', () => {
    const r = render('@page landscape\n@title Northwind\n@lang de\n@body.dark[data-x=1]\n@head <link rel="icon" href="data:,">\n@css\n.a{x:1}\n@end\nsection\n p x\n@css\n.b{y:2}\n@end', { baseCss: '.base{z:0}' });
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<style>\n@page { size: A4 landscape; }\n.base{z:0}\n.a{x:1}\n.b{y:2}\n</style>');
    expect(r.html).toContain('<html lang="de" data-layout="landscape">');
    expect(r.html).toContain('<title>Northwind</title>');
    expect(r.html).toContain('<link rel="icon" href="data:,">\n</head>');
    expect(r.html).toContain('<body class="dark" data-x=1>');
    expect(r.html).not.toMatch(/<body[^]*\.b\{y:2\}/); // the CSS stays in <head>
  });

  it('@page: missing or not portrait/landscape is reported; an @page rule inside @css is not the @page line', () => {
    expect(render('p x').problems).toEqual(['no @page line: write "@page portrait" or "@page landscape", the run\'s layout']);
    expect(render('@page sideways\np x').problems[0]).toContain('the @page line');
    expect(render('@page sideways\np x').html).toContain('data-layout="portrait"');
    expect(hasPageLine('@css\n@page { margin: 1cm }\n@end\np x')).toBe(false);
    expect(hasPageLine('@title T\n@page landscape\np x')).toBe(true);
  });

  it('problems name the line they are on: tabs, jumps in indent, unknown directives, an unclosed @css', () => {
    const r = render('@page portrait\nsection\n\tp tab\n   p deep\n@nope x\n@css\n.a{}');
    expect(r.problems).toEqual(expect.arrayContaining([
      'line 3: indent with spaces, one per level, not tabs',
      'line 4: indented 1 more than one level under line 3', // the tab line counts as one level
      'line 5: unknown directive @nope',
      'line 6: @css has no @end',
    ]));
  });

  it('@css and @macro blocks written with an indent are moved to the left edge, line for line', () => {
    const src = 'section\n @css\n .q{color:red}\n @end\n @macro q\n blockquote\n  p $1\n @end\n +q Hi';
    const out = dedentBlocks(src);
    expect(out.split('\n').length).toBe(src.split('\n').length);
    expect(out).toBe('section\n@css\n.q{color:red}\n@end\n@macro q\nblockquote\n p $1\n@end\n +q Hi');
  });
});

describe('a document with widgets and components (renderDoc + withComponents)', () => {
  const src = [
    '@page portrait',
    '@title Northwind Tea',
    'header.hero#top',
    ' .wrap',
    '  +hero New · 2026|Northwind Tea|Leaves picked on Monday.|Shop|#shop|Visit|#visit',
    'section#numbers',
    ' .wrap',
    '  Kpis',
    '   | Orders|1,240|+38%|vs Q2',
    '   | Returns|1.2%|−0.3 pt',
    '  Bars Orders by month|units',
    '   | Jul|380',
    '   | Aug|402',
    '  Table ["Region","Orders"]',
    '   | North|512',
    '   | = Total|1,240',
    '  p.muted {{icon-leaf}} Grown without pesticides.',
  ].join('\n');

  it('draws the widgets, adds the components the page calls (with their CSS), and reports nothing', () => {
    const comp = withComponents(src, 'web');
    expect(comp.used).toEqual(['hero', 'icon-leaf']);
    expect(comp.doc.startsWith(src)).toBe(true); // definitions go after the page's last line: line numbers stay
    const r = renderDoc(comp.doc, { library: webLibrary }, { css: `${BASE_CSS}\n${comp.css}` });
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<div class="hero-in fx">');
    expect(r.html).toContain('<h1>Northwind Tea</h1>');
    expect(r.html).toContain('<a class="btn" href="#shop">Shop</a>');
    expect(r.html).toMatch(/<div class="kpis">[\s\S]*Orders[\s\S]*<span class="kpi-d up">\+38%<\/span>/);
    expect(r.html).toContain('<span class="kpi-d down">−0.3 pt</span>');
    expect((r.html.match(/class="vbar /g) ?? []).length).toBe(2);
    expect(r.html).toContain('<table class="data">');
    expect(r.html).toContain('<tr class="tot"><td>Total</td><td class="n">1,240</td></tr>');
    expect(r.html).toMatch(/<p class="muted"><svg class="ic"[\s\S]*?<\/svg> Grown without pesticides\.<\/p>/);
    expect(r.html).toContain('.hero-in h1{'); // the component's CSS, after the template's
    expect(r.html.indexOf('--c6')).toBeLessThan(r.html.indexOf('.hero-in h1{'));
    expect(r.html).not.toContain('+hero');
  });

  it('a mistake in a widget or a component call names its own line; the rest of the page is drawn', () => {
    const broken = src.replace('  Bars Orders by month|units', '  Bars Orders by month|units|["A"]|horizontal|extra').replace('Leaves picked', '**Leaves picked');
    const comp = withComponents(broken, 'web');
    const r = renderDoc(comp.doc, { library: webLibrary }, { css: BASE_CSS });
    expect(r.problems.some((p) => p.startsWith('Bars at line 11: Bars takes 4 argument(s)'))).toBe(true);
    expect(r.problems).toContain('line 5: ** opened and not closed (shown as stars)');
    expect(r.html).toContain('<table class="data">');
  });
});

describe('assets by reference', () => {
  // the prefix this format used before it was published, spelled in pieces so the old name is nowhere in this repo
  const OLD = ['k', 'elp', '-asset:'].join('');
  const svg = '<svg viewBox="0 0 2 2"><path d="M0 0L2 2"/></svg>';

  it('hp-asset:aN and svg[data-asset=sN] are filled in; unknown ids, the old prefix and ids that do not pass stay', () => {
    const html = `<img src=hp-asset:a1><img src=hp-asset:a2><img src=${OLD}a1><svg data-asset="s1"></svg><svg data-asset=s2/>`;
    const assets = { a1: 'data:image/png;base64,QUJD', s1: svg, s2: svg };
    expect(insertAssets(html, assets)).toBe(`<img src=data:image/png;base64,QUJD><img src=hp-asset:a2><img src=${OLD}a1>${svg}${svg}`);
    expect(insertAssets(html, assets, (id) => id.startsWith('s'))).toBe(`<img src=hp-asset:a1><img src=hp-asset:a2><img src=${OLD}a1>${svg}${svg}`);
    expect(insertAssets('url(hp-asset:a1)', { a1: "data:x;$'$&" })).toBe("url(data:x;$'$&)"); // an asset is inserted as written
  });

  it('renderDoc inserts them only for display: withRefs keeps the references', () => {
    const r = renderDoc(`@page portrait\nimg[src=hp-asset:a1 alt=logo]\nimg[src=${OLD}a1 alt=old]\n`, { library: webLibrary }, { assets: { a1: 'data:image/png;base64,QUJD' } });
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('<img src=data:image/png;base64,QUJD alt=logo>');
    expect(r.html).toContain(`<img src=${OLD}a1 alt=old>`);
    expect(r.withRefs).toContain('<img src=hp-asset:a1 alt=logo>');
  });
});

describe('follow-up edits (applyEdits)', () => {
  const prev = '@title T\nsection#s\n h2 Plans\n p Pro costs $29\n p Basic is free';

  it('replaces exact lines, maps each new line to the reply line that wrote it, appends @css', () => {
    const reply = '@edit\n- p Pro costs $29\n+ p Pro costs $39\n+ p Team costs $99\n@end\n@css\nh2{color:red}\n@end';
    expect(isEditReply(reply)).toBe(true);
    const e = applyEdits(prev, reply, true);
    expect(e.problems).toEqual([]);
    expect(e.doc).toBe('@title T\nsection#s\n h2 Plans\n p Pro costs $39\n p Team costs $99\n p Basic is free\n@css\nh2{color:red}\n@end');
    expect(e.origin).toEqual([0, 0, 0, 3, 4, 0, 0, 0, 0]);
  });

  it('an unfinished block waits while streaming and is reported once final; nothing else changes', () => {
    expect(applyEdits(prev, '@edit\n- p Pro costs $29\n+ p Pro', false)).toEqual({ doc: prev, problems: [], origin: [0, 0, 0, 0, 0] });
    expect(applyEdits(prev, '@edit\n- p Pro costs $29\n+ p Pro', true).problems).toEqual(['line 1: @edit has no @end']);
    expect(isEditReply('@title T\np x')).toBe(false);
  });

  it('hasBody: true only once a line outside the header blocks arrives', () => {
    expect(hasBody('@title T\n@css\np{}\n@end\n@macro m\np $1\n@end\n')).toBe(false);
    expect(hasBody('@title T\nsection')).toBe(true);
  });
});

describe('the CLI (src/cli.ts)', () => {
  const cli = (args: string[], input?: string) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: ROOT, encoding: 'utf8', input });
  const file = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  };

  it('exit 0 on a clean page: writes page.html next to page.hpx; @page is optional', () => {
    const p = file('clean.hpx', '@title Northwind\nsection#s\n h1 Hello **world**\n Kpis\n  | Orders|1,240|+38%\n +faq Can I cancel?|Yes.\n');
    const r = cli([p]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ok: .*clean\.html \(\d+ KB\)/);
    const html = readFileSync(join(dir, 'clean.html'), 'utf8');
    expect(html).toContain('data-layout="portrait"');
    expect(html).toContain('<h1>Hello <b>world</b></h1>');
    expect(html).toContain('class="kpis"');
    expect(html).toContain('<details class="faq">');
    expect(html).toContain('.faq summary'); // the component's CSS came with it
    expect(cli([p, '--kit', 'web', '--out', join(dir, 'k.html')]).status).toBe(0); // --kit web is accepted
  });

  it('exit 1 while there are problems, each with the line it is on as written (with or without @page)', () => {
    const noPage = cli([file('bad.hpx', 'section#s\n p fine\n p **broken\n'), '--out', join(dir, 'bad.html')]);
    expect(noPage.status).toBe(1);
    expect(noPage.stdout).toContain('1 problem(s)');
    expect(noPage.stdout).toContain('line 3: ** opened and not closed');
    expect(existsSync(join(dir, 'bad.html'))).toBe(true); // the page is still written, to look at
    const withPage = cli([file('bad2.hpx', '@page landscape\nsection#s\n p **broken\n Table nope\n'), '--out', join(dir, 'bad2.html')]);
    expect(withPage.status).toBe(1);
    expect(withPage.stdout).toContain('line 3: ** opened');
    expect(withPage.stdout).toContain('Table at line 4:');
    expect(readFileSync(join(dir, 'bad2.html'), 'utf8')).toContain('data-layout="landscape"');
    const css = cli([file('css.hpx', '@css\n@page { margin: 1cm }\n@end\nsection\n p **x\n'), '--out', join(dir, 'css.html')]);
    expect(css.stdout).toContain('line 5: ** opened'); // an @page rule in CSS is not the @page line
    expect(css.stdout).not.toContain('@page line');
  });

  it('exit 2 when it cannot run: no page given, a file it cannot read, another kit, assets that are not JSON', () => {
    const none = cli([]);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('usage: hpplus page.hpx');
    expect(cli([join(dir, 'missing.hpx')]).stderr).toContain('cannot read the page');
    expect(cli([join(dir, 'missing.hpx')]).status).toBe(2);
    const p = file('two.hpx', 'p x\n');
    expect(cli([p, '--kit', 'slides']).status).toBe(2);
    expect(cli([p, '--assets', join(dir, 'nope.json')]).stderr).toContain('cannot read the assets');
    const bad = cli([p, '--assets', file('bad.json', '[1,')]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('the assets is not valid JSON');
    expect(cli(['--help']).status).toBe(0);
  });

  it('a page that writes a script gets no script in its output, and says so', () => {
    const r = cli([file('scr.hpx', 'section\n < <script>alert(1)</script>\n script alert(2)\n button[onclick=go()] Go\n a[href=javascript:alert(3)] link\n p after\n'), '--out', join(dir, 'scr.html')]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('line 3: "script": scripts never run');
    expect(r.stdout).toContain('removed <script>, onclick, javascript: link: scripts never run on these pages');
    const html = readFileSync(join(dir, 'scr.html'), 'utf8');
    expect(html).not.toMatch(/<script|onclick|javascript:/i);
    expect(html).toContain('<p>after</p>');
  });

  it('--assets fills hp-asset:aN in, --refs keeps the references, the old prefix is left alone', () => {
    const OLD = ['k', 'elp', '-asset:'].join('');
    const p = file('img.hpx', `section\n img[src=hp-asset:a1 alt=logo]\n img[src=${OLD}a1 alt=old]\n`);
    const assets = file('assets.json', '{"a1":"data:image/png;base64,QUJD"}');
    expect(cli([p, '--assets', assets, '--out', join(dir, 'img.html')]).status).toBe(0);
    const html = readFileSync(join(dir, 'img.html'), 'utf8');
    expect(html).toContain('<img src=data:image/png;base64,QUJD alt=logo>');
    expect(html).toContain(`<img src=${OLD}a1 alt=old>`);
    expect(cli([p, '--assets', assets, '--refs', '--out', join(dir, 'refs.html')]).status).toBe(0);
    expect(readFileSync(join(dir, 'refs.html'), 'utf8')).toContain('<img src=hp-asset:a1 alt=logo>');
  });

  it('a follow-up: --prev applies the reply\'s @edit blocks, --save writes the page; @say lines keep line numbers', () => {
    const prev = file('prev.hpx', '@title T\nsection#s\n h2 Plans\n p Pro costs $29\n p Basic is free\n');
    const ok = cli([file('reply.hpx', '@say Raised the price.\n@edit\n- p Pro costs $29\n+ p Pro costs $39\n@end\n'), '--prev', prev, '--save', join(dir, 'saved.hpx'), '--out', join(dir, 'r.html')]);
    expect(ok.status).toBe(0);
    expect(readFileSync(join(dir, 'saved.hpx'), 'utf8')).toBe('@title T\nsection#s\n h2 Plans\n p Pro costs $39\n p Basic is free');
    expect(readFileSync(join(dir, 'r.html'), 'utf8')).toContain('<p>Pro costs $39</p>');
    const miss = cli([file('miss.hpx', '@say ok\n@edit\n- p Gold\n+ p Platinum\n@end\n'), '--prev', prev, '--out', join(dir, 'm.html')]);
    expect(miss.status).toBe(1);
    expect(miss.stdout).toContain('line 2: the "-" lines of this @edit are not on the page as written');
    const bad = cli([file('bad3.hpx', '@edit\n- p Pro costs $29\n+ p Pro costs **$39\n@end\n'), '--prev', prev, '--out', join(dir, 'b.html')]);
    expect(bad.stdout).toContain('page line 4: ** opened'); // a line of the page as --save writes it
    const say = cli([file('say.hpx', '@say Here it is.\nsection\n p **x\n'), '--out', join(dir, 's.html')]);
    expect(say.stdout).toContain('line 3: ** opened'); // the @say line is blanked, not removed
  });

  it('searches the library: --find, --show (several), --list, --pick and --picked (- reads stdin)', () => {
    const find = cli(['--find', 'pricing plans']);
    expect(find.status).toBe(0);
    expect(find.stdout.split('\n')[0]).toMatch(/^component: \+pricing-tier plan\|for whom\|price/);
    expect(cli(['--find', 'zzqx']).stdout).toContain('nothing found');
    const show = cli(['--show', 'faq, Table']).stdout;
    expect(show).toContain('Component faq (web)\nWrite: +faq question|answer');
    expect(show).toContain('Widget Table (web)');
    const list = cli(['--list']).stdout;
    expect(list).toContain('widgets: Kpis Bars Line Donut Table Diagram Callout Steps');
    expect(list).toMatch(/components: .*\+hero .*\{\{icon-check\}\}/);
    const pick = JSON.parse(cli(['--pick', 'an FAQ page']).stdout);
    expect(pick.system).toContain('Reply with names only');
    expect(pick.user).toContain('Request: an FAQ page');
    const picked = cli(['--picked', '-'], '+faq, Nonsense, Kpis\n');
    expect(picked.stdout).toContain('(Library entries picked for this request:\nComponent faq (web)');
    expect(picked.stdout).toContain('Widget Kpis (web)');
    expect(cli(['--picked', 'nothing useful']).stdout).toBe('');
  });
});

describe('the MCP search server (src/mcp.ts over stdio)', () => {
  it('initialize, tools/list, find_components "pricing plans", show_component pricing-tier; ignores what is not a request', async () => {
    const p = spawn(process.execPath, ['--import', 'tsx', 'src/mcp.ts'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    const send = (m: unknown) => p.stdin.write(`${typeof m === 'string' ? m : JSON.stringify(m)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' }); // a notification: no reply
    send('this is not json'); // ignored
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_components', arguments: { query: 'pricing plans' } } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'show_component', arguments: { name: 'pricing-tier' } } });
    send({ jsonrpc: '2.0', id: 'last', method: 'ping' });
    for (let i = 0; i < 150 && !out.includes('"id":"last"'); i++) await new Promise((r) => setTimeout(r, 100));
    p.kill();
    const res = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(res.map((r) => r.id)).toEqual([1, 2, 3, 4, 'last']);
    expect(res[0].result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'hpplus' } });
    const tools = res[1].result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(['find_components', 'show_component']);
    expect(tools[0].inputSchema.required).toEqual(['query']);
    expect(tools[0].description).not.toContain('kit'); // no --kit given: the whole library
    expect(res[2].result.content[0].text.split('\n')[0]).toMatch(/^\+pricing-tier plan\|for whom\|price\|period/);
    expect(res[3].result.content[0].text).toBe(
      [
        'Component pricing-tier (web)',
        'Write: +pricing-tier plan|for whom|price|period|feature 1|feature 2|feature 3|button',
        'A pricing plan card: plan name, who it is for, price, period, three features and a button. Put three in .grid.g3.',
        'Built in: call it, never define it.',
        'Example:',
        '+pricing-tier Pro|For growing teams|$29|/ month|Unlimited projects|Priority support|Single sign-on|Start free trial',
      ].join('\n'),
    );
    expect(res[4].result).toEqual({});
  }, 20000);
});
