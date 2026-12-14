
/** Elements whose edges and whose gaps to block siblings never render whitespace. */
export const BLOCK = new Set([
  'html', 'head', 'body', 'title', 'meta', 'link', 'style', 'script',
  'div', 'section', 'header', 'footer', 'main', 'article', 'aside', 'nav',
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
  'figure', 'figcaption', 'blockquote', 'hr', 'pre', 'form', 'details', 'summary',
]);

/** Elements a page may use; anything else on a line is almost always text missing its element. */
export const KNOWN_TAGS = new Set([
  ...'a abbr address article aside b bdi bdo blockquote body br button caption cite code col colgroup data dd del details dfn div dl dt em figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label legend li main mark meter nav ol output p picture pre progress q s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr'.split(' '),
  ...'audio video source track picture select option optgroup textarea fieldset datalist dialog menu search ruby rt rp map area'.split(' '),
  ...'svg g path rect circle ellipse line polyline polygon text tspan defs lineargradient radialgradient stop clippath mask pattern marker use symbol title desc foreignobject'.split(' '),
  ...'filter feblend fecolormatrix fecomponenttransfer fecomposite feconvolvematrix fediffuselighting fedisplacementmap fedistantlight fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur feimage femerge femergenode femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence animate animatemotion animatetransform set mpath image textpath switch view'.split(' '),
]);

export const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'col', 'input', 'wbr', 'source', 'track', 'area', 'embed', 'param', 'base']);

export const TABLE_SECTIONS = new Set(['table', 'thead', 'tbody', 'tfoot']);

export const isBlock = (tag: string): boolean => BLOCK.has(tag);

export const escapeText = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const escapeAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Attributes in HTML syntax, original order. Bare values only where HTML allows them unquoted. */
export function attrsToHtml(attrs: Array<[string, string]>): string {
  return attrs
    .map(([k, v]) => (v === '' ? k : /^[\w.:%#/-]+$/.test(v) ? `${k}=${v}` : `${k}="${escapeAttr(v)}"`))
    .join(' ');
}

export const VIEWPORT = 'width=device-width, initial-scale=1';

/**
 * Takes the `size: A4 <orientation>` declaration out of every `@page`
 * rule (the renderer writes it), keeping any other declarations such as `margin`.
 */
export function stripPageSize(css: string): { css: string; layouts: string[] } {
  const layouts: string[] = [];
  const out = css.replace(/@page\s*\{([^}]*)\}\s*/gi, (_, decls: string) => {
    const rest = decls.replace(/size\s*:\s*A4\s+(landscape|portrait)\s*;?/i, (_m: string, o: string) => {
      layouts.push(o.toLowerCase());
      return '';
    });
    return rest.trim() ? `@page { ${rest.trim()} }\n` : '';
  });
  return { css: out, layouts };
}
