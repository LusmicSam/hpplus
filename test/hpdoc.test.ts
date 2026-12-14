// renderDoc: the whole of hp+ in one document on the web kit (macros, widget lines, plain hp, assets by reference).
import { describe, expect, it } from 'vitest';
import { renderDoc } from '../src/core/hpdoc.js';
import { webLibrary } from '../src/kits/web.js';

const doc = `@page portrait
@title T
@macro tag
.tag Hello $1
@end
@inline em <em>$1</em>
.wrap
 +tag there
 Kpis
  | Revenue {{em big}}|$4.2M|+18%
  | Churn|3.1%|-0.4pt
 Bars Quarterly revenue|$m
  | Q1|3.1
  | Q2|4.2
 section.story
  p **Custom** markup with a {{em macro}}
 img[src=hp-asset:a1 alt=logo]
`;

describe('renderDoc: the whole of hp+ in one document', () => {
  const r = renderDoc(doc, { library: webLibrary }, { assets: { a1: 'data:image/png;base64,QUJD' } });

  it('renders macros, widgets, custom hp and assets into one page with no problems', () => {
    expect(r.problems).toEqual([]);
    expect(r.html).toContain('Hello there'); // line macro
    expect(r.html).toMatch(/<div class="?kpis"?>.*Revenue.*Churn/s); // widget with data rows (| lines)
    expect((r.html.match(/class="vbar /g) ?? []).length).toBe(2); // widget computing its own geometry
    expect(r.html).toMatch(/<b>Custom<\/b> markup with a <em>macro<\/em>/); // custom hp, inline macro
    expect(r.html).toContain('Revenue <em>big</em>'); // an inline macro inside widget text renders as markup
    expect(r.html).toMatch(/src="?data:image\/png;base64,QUJD/); // asset inserted…
    expect(r.withRefs).toContain('hp-asset:a1'); // …only for display, the counted page keeps the reference
    expect(r.hp).toContain('< <div class="kpis">'); // the plain hp the page was drawn from
    expect(r.hp).not.toContain('+tag');
  });

  it('reports a widget mistake with its line instead of failing the page', () => {
    const bad = renderDoc(doc.replace(' Bars Quarterly revenue|$m', ' Table not-json'), { library: webLibrary });
    expect(bad.problems.some((p) => p.startsWith('Table at line 12:'))).toBe(true);
    expect(bad.html).toContain('Hello there');
    expect(bad.html).toContain('<b>Custom</b>');
  });

  it('runs the kit\'s own last step on the finished page', () => {
    const p = renderDoc('@page portrait\np hi\n', { library: webLibrary, post: (h) => h.replace('<p>hi</p>', '<p>bye</p>') });
    expect(p.html).toContain('<p>bye</p>');
  });
});
