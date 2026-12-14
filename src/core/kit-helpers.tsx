// Helpers every widget kit uses: widget text (inline rules), the Freeform escape hatch, a bare page.
import { defineComponent, z } from '../ui/index.js';
import { inline as inlineHp, render as renderHp } from './render.js';

export { outerElements } from '../ui/index.js';

/**
 * Text props follow hp's inline rules: **bold**, `code`, and inline HTML passes through (so an inline
 * macro such as {{bs Web}} works inside a widget). A bare & is escaped.
 */
export function inline(s: string): { __html: string } {
  const amp = s.replace(/&(?![a-zA-Z]+;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');
  // the same rules as markup lines (**b**, *em*, \* escapes, < only for real tags), then `code`
  const html = inlineHp(amp, { problems: [], line: 0 });
  return { __html: html.replace(/`([^`]+)`/g, (_, c: string) => `<code>${c}</code>`) };
}

export const page = (title: string, css: string, body: string) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n<style>\n${css}\n</style>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;

/** hp is a whole-page format; a block inside a widget page inherits the page's layout. */
export function renderFreeform(hp: string): { html: string; problems: string[] } {
  const r = renderHp(`@page portrait\n${hp}`);
  // hp numbers problems by line; our prefix adds one, so shift back to the block's own lines.
  const problems = r.problems.map((p) => p.replace(/^line (\d+)/, (_, n) => `line ${Number(n) - 1}`));
  const body = r.html.match(/<body[^>]*>\n?([\s\S]*?)\n?<\/body>/)?.[1] ?? '';
  return { html: body, problems };
}

/**
 * The custom escape hatch every kit shares: a block written in hp, next to the reusable widgets.
 * With a class it sits in a styled wrapper; without one the wrapper is removed after rendering,
 * so the block can use the kit's own classes and nothing else.
 */
export function makeFreeform(wrapClass?: string) {
  return defineComponent({
    name: 'Freeform',
    description: 'Custom block written in hp (rules below), for anything no other component covers. Reuse the page\'s own classes.',
    props: z.object({ hp: z.string() }),
    component: ({ props }) => {
      const r = renderFreeform(props.hp);
      if (r.problems.length) return <pre className="hp-problems">{r.problems.join('\n')}</pre>;
      return wrapClass ? <div className={wrapClass} dangerouslySetInnerHTML={{ __html: r.html }} /> : <div data-hp="" dangerouslySetInnerHTML={{ __html: r.html }} />;
    },
  });
}
