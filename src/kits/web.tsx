// General web-page widgets for the hp+ chat: the model writes data, the widget writes the markup
// (charts get their coordinates computed here instead of typed by the model). Everything else on
// the page is plain hp plus the model's own @css on top of BASE_CSS.
import { createLibrary, defineComponent, z } from '../ui/index.js';
import { inline } from '../core/kit-helpers.js';

/** A data-row cell: hp+ reads bare numbers as numbers, everything else as text. */
const Cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const Rows = z.array(z.array(Cell));
type C = z.infer<typeof Cell>;
/** Series names: a list, or one name written as plain text (Bars X|$m|Revenue). */
const Keys = z.union([z.array(z.string()), z.string()]).optional();
const keyList = (k: string[] | string | undefined) => (typeof k === 'string' ? [k] : k);
/** A flag argument: the model may write true, or the flag's own name (Bars X|$m||horizontal). */
const Flag = z.union([z.boolean(), z.string()]).optional();
const on = (v: boolean | string | undefined) => v === true || (typeof v === 'string' && v !== '' && v !== 'false' && v !== 'no');

const s = (c: C | undefined) => (c === null || c === undefined ? '' : String(c));
const num = (c: C | undefined): number | null => {
  if (typeof c === 'number') return c;
  if (typeof c !== 'string') return null;
  const t = c.replace(/[,\s$€£₹%]/g, '').replace(/^[−–]/, '-');
  return t !== '' && Number.isFinite(Number(t)) ? Number(t) : null;
};
const trend = (c: string) => (/^\s*[-−–]/.test(c) ? 'down' : /^\s*\+/.test(c) ? 'up' : '');
const isNumeric = (c: string) => /^[-−–+]?[$€£₹]?\d[\d,.]*\s?(%|[kmbtKMBT]n?|x|pt|pp)?$/.test(c.trim());
const fmt = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e9) return `${+(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(v / 1e3).toFixed(1)}k`;
  return String(+v.toFixed(a < 10 ? 2 : 1));
};
const r1 = (n: number) => Math.round(n * 10) / 10;
const Html = ({ t, className }: { t: string; className?: string }) => <span className={className} dangerouslySetInnerHTML={inline(t)} />;

function Caption({ title, unit }: { title?: string; unit?: string }) {
  if (!title && !unit) return null;
  return (
    <figcaption>
      <Html t={title ?? ''} />
      {unit ? <small>{title ? ' · ' : ''}{unit}</small> : null}
    </figcaption>
  );
}

function Legend({ keys }: { keys?: string[] }) {
  if (!keys || keys.length < 2) return null;
  return (
    <div className="legend">
      {keys.map((k, i) => (
        <span key={i}>
          <i className={`k${i % 6}`}></i>
          {k}
        </span>
      ))}
    </div>
  );
}

/** "Nice" axis ticks from lo to hi (always including 0 when the data crosses it). */
function ticks(lo: number, hi: number, n = 4): number[] {
  if (hi === lo) hi = lo + 1;
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.001; v += step) out.push(+v.toFixed(10));
  if (out[out.length - 1] < hi) out.push(out[out.length - 1] + step);
  return out;
}

const Kpis = defineComponent({
  name: 'Kpis',
  description: 'KPI tiles (2-6). Rows: | label|value|change|note — a change starting with + shows green, with - or − red; change and note may be left out.',
  props: z.object({ rows: Rows }),
  component: ({ props }) => (
    <div className="kpis">
      {props.rows.map(([label, value, change, note], i) => (
        <div className="kpi" key={i}>
          <Html className="kpi-l" t={s(label)} />
          <Html className="kpi-v" t={s(value)} />
          {s(change) ? <Html className={`kpi-d ${trend(s(change))}`} t={s(change)} /> : null}
          {s(note) ? <small dangerouslySetInnerHTML={inline(s(note))} /> : null}
        </div>
      ))}
    </div>
  ),
});

const Bars = defineComponent({
  name: 'Bars',
  description: 'Bar chart. keys = series names when a row has several values (grouped bars); horizontal = ranked horizontal bars (first value only). Rows: | label|value|value2…',
  props: z.object({ title: z.string().optional(), unit: z.string().optional(), keys: Keys, horizontal: Flag, rows: Rows }),
  component: ({ props }) => {
    const rows = props.rows.map((r) => ({ label: s(r[0]), vals: r.slice(1).map(num) }));
    if (on(props.horizontal)) {
      const max = Math.max(1e-9, ...rows.map((r) => Math.abs(r.vals[0] ?? 0)));
      return (
        <figure className="chart">
          <Caption title={props.title} unit={props.unit} />
          <div className="hbars">
            {rows.map((r, i) => (
              <div className="hbar" key={i}>
                <Html className="hb-l" t={r.label} />
                <span className="hb-t">
                  <span className={`hb-f k0${(r.vals[0] ?? 0) < 0 ? ' neg' : ''}`} style={{ width: `${r1((Math.abs(r.vals[0] ?? 0) / max) * 100)}%` }}></span>
                </span>
                <span className="hb-v">{r.vals[0] === null || r.vals[0] === undefined ? '' : fmt(r.vals[0])}</span>
              </div>
            ))}
          </div>
        </figure>
      );
    }
    // HTML bars on a shared scale: text keeps its real size whatever the column width
    const k = Math.max(1, ...rows.map((r) => r.vals.length));
    const all = rows.flatMap((r) => r.vals).filter((v): v is number => v !== null);
    const lo = Math.min(0, ...all);
    const hi = Math.max(0, ...all);
    const span = hi - lo || 1;
    const Z = r1((-lo / span) * 100);
    const showVals = rows.length * k <= 24;
    return (
      <figure className="chart">
        <Caption title={props.title} unit={props.unit} />
        <div className="vb" role="img" aria-label={props.title ?? 'chart'}>
          {rows.map((r, i) => (
            <div className="vg" key={i}>
              <div className="vp">
                <i className="zl" style={{ bottom: `${Z}%` }}></i>
                {r.vals.map((v, j) =>
                  v === null ? null : (
                    <span
                      key={j}
                      className={`vbar k${j % 6}${v < 0 ? ' neg' : ''}`}
                      style={{ left: `${r1(10 + (80 / k) * j)}%`, width: `${r1(80 / k - 2)}%`, bottom: `${v < 0 ? r1(Z - (Math.abs(v) / span) * 100) : Z}%`, height: `${r1(Math.max(0.5, (Math.abs(v) / span) * 100))}%` }}
                    >
                      {showVals ? <b className={v < 0 ? 'below' : undefined}>{fmt(v)}</b> : null}
                    </span>
                  ),
                )}
              </div>
              <Html className="vl" t={r.label} />
            </div>
          ))}
        </div>
        <Legend keys={keyList(props.keys)} />
      </figure>
    );
  },
});

const Line = defineComponent({
  name: 'Line',
  description: 'Line chart over ordered x labels (dates, years, quarters). keys = series names when a row has several values. Rows: | x|value|value2… (empty or null = no point).',
  props: z.object({ title: z.string().optional(), unit: z.string().optional(), keys: Keys, rows: Rows }),
  component: ({ props }) => {
    const rows = props.rows.map((r) => ({ x: s(r[0]), vals: r.slice(1).map(num) }));
    const k = Math.max(1, ...rows.map((r) => r.vals.length));
    const all = rows.flatMap((r) => r.vals).filter((v): v is number => v !== null);
    const lo0 = Math.min(...all, Infinity);
    const hi0 = Math.max(...all, -Infinity);
    const tk = all.length ? ticks(lo0 >= 0 && lo0 < (hi0 - lo0) * 0.6 ? 0 : lo0, hi0) : [0, 1];
    const lo = tk[0], hi = tk[tk.length - 1];
    const n = rows.length;
    const x = (i: number) => (n <= 1 ? 50 : (i * 100) / (n - 1));
    const y = (v: number) => ((hi - v) / (hi - lo || 1)) * 100;
    const every = Math.max(1, Math.ceil(n / 8));
    const series = Array.from({ length: k }, (_, j) => rows.map((r, i) => (r.vals[j] === null || r.vals[j] === undefined ? null : ([x(i), y(r.vals[j]!)] as const))));
    const path = (pts: Array<readonly [number, number] | null>) => {
      let d = '';
      let pen = false;
      for (const p of pts) {
        if (!p) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${r1(p[0])} ${r1(p[1])}`;
        pen = true;
      }
      return d;
    };
    return (
      <figure className="chart">
        <Caption title={props.title} unit={props.unit} />
        <div className="lc" role="img" aria-label={props.title ?? 'chart'}>
          <div className="lp">
            {tk.map((t, i) => (
              <i key={i} className="gl" style={{ top: `${r1(y(t))}%` }}>
                <em>{fmt(t)}</em>
              </i>
            ))}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              {k === 1 && series[0].filter(Boolean).length > 1 ? <path className="area k0" d={`${path(series[0])}L${r1(x(n - 1))} 100L${r1(x(0))} 100Z`} /> : null}
              {series.map((pts, j) => <path key={j} className={`ln k${j % 6}`} d={path(pts)} vectorEffect="non-scaling-stroke" />)}
            </svg>
            {n <= 40 ? series.map((pts, j) => pts.map((p, i) => (p ? <span key={`${j}-${i}`} className={`dot k${j % 6}`} style={{ left: `${r1(p[0])}%`, top: `${r1(p[1])}%` }}></span> : null))) : null}
            {rows.map((r, i) => ((i % every === 0 && n - 1 - i >= every) || i === n - 1 ? <span key={i} className="xl" style={{ left: `${r1(x(i))}%` }}>{r.x}</span> : null))}
          </div>
        </div>
        <Legend keys={keyList(props.keys)} />
      </figure>
    );
  },
});

const Donut = defineComponent({
  name: 'Donut',
  description: 'Donut chart of parts of a whole, with a legend showing each share. center = text in the middle (defaults to the total). Rows: | label|value',
  props: z.object({ title: z.string().optional(), unit: z.string().optional(), center: z.string().optional(), rows: Rows }),
  component: ({ props }) => {
    const rows = props.rows.map((r) => ({ label: s(r[0]), v: Math.max(0, num(r[1]) ?? 0), shown: s(r[1]) }));
    const total = rows.reduce((a, r) => a + r.v, 0) || 1;
    const R = 70, C = 2 * Math.PI * R;
    const centre = props.center ?? fmt(total);
    let acc = 0;
    return (
      <figure className="chart donut">
        <Caption title={props.title} unit={props.unit} />
        <div className="dn">
          <svg viewBox="0 0 200 200" role="img" aria-label={props.title ?? 'chart'}>
            <circle className="track" cx={100} cy={100} r={R} />
            {rows.map((r, i) => {
              const len = (r.v / total) * C;
              const el = <circle key={i} className={`seg k${i % 6}`} cx={100} cy={100} r={R} strokeDasharray={`${r1(Math.max(0, len - 1.5))} ${r1(C)}`} strokeDashoffset={r1(-acc)} transform="rotate(-90 100 100)" />;
              acc += len;
              return el;
            })}
            <text className="c" x={100} y={107} style={{ fontSize: `${Math.max(12, Math.min(22, 120 / Math.max(1, centre.length)))}px` }}>{centre}</text>
          </svg>
          <ul className="dl">
            {rows.map((r, i) => (
              <li key={i}>
                <i className={`k${i % 6}`}></i>
                <Html t={r.label} />
                <b>{Math.round((r.v / total) * 100)}%</b>
              </li>
            ))}
          </ul>
        </div>
      </figure>
    );
  },
});

/** First number in a cell ("3.40x · 27.7%" → 3.4), for heat colouring. */
const firstNum = (t: string): number | null => {
  const m = t.replace(/,/g, '').match(/[-−–]?\d+(\.\d+)?/);
  return m ? Number(m[0].replace(/^[−–]/, '-')) : null;
};

const Table = defineComponent({
  name: 'Table',
  description: 'Data table. columns = header labels. Numbers align right; a cell starting with - or − shows red, with + green. A row whose first cell starts with "= " is a total row (bold, rule above). heat = shade number cells from low to high (sensitivity grids). Rows: | cell|cell…',
  props: z.object({ columns: z.array(z.string()), heat: Flag, rows: Rows }),
  component: ({ props }) => {
    const rows = props.rows.map((r) => {
      const c = r.map(s);
      const tot = /^=\s/.test(c[0] ?? '');
      if (tot) c[0] = c[0].replace(/^=\s+/, '');
      return { c, tot };
    });
    const cells = rows.map((r) => r.c);
    const numCol = props.columns.map((_, j) => j > 0 && cells.filter((r) => r[j]).length > 0 && cells.filter((r) => r[j] && isNumeric(r[j])).length * 2 >= cells.filter((r) => r[j]).length);
    const heat = on(props.heat);
    const hv = heat ? rows.filter((r) => !r.tot).flatMap((r) => r.c.slice(1).map(firstNum)).filter((v): v is number => v !== null) : [];
    const lo = Math.min(...hv), hi = Math.max(...hv);
    const tint = (t: string) => {
      const v = firstNum(t);
      if (!heat || v === null || !(hi > lo)) return undefined;
      return { background: `color-mix(in srgb,var(--accent) ${Math.round(6 + ((v - lo) / (hi - lo)) * 40)}%,transparent)` };
    };
    return (
      <div className="tw">
        <table className={heat ? 'data heat' : 'data'}>
          <thead>
            <tr>{props.columns.map((c, i) => <th key={i} className={numCol[i] || (heat && i > 0) ? 'n' : undefined} dangerouslySetInnerHTML={inline(c)} />)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={r.tot ? 'tot' : undefined}>
                {r.c.map((t, j) => {
                  if (j === 0 && heat) return <th key={j} dangerouslySetInnerHTML={inline(t)} />;
                  const cls = [numCol[j] ? 'n' : '', j > 0 && !heat ? trend(t) : ''].filter(Boolean).join(' ');
                  return <td key={j} className={cls || undefined} style={j > 0 && !r.tot ? tint(t) : undefined} dangerouslySetInnerHTML={inline(t)} />;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  },
});

/** Wraps text into lines of at most `max` characters (by words). */
function wrap(t: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of t.split(/\s+/).filter(Boolean)) {
    if (cur && cur.length + 1 + w.length > max) {
      out.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}
const plain = (t: string) => t.replace(/\*\*|`/g, '').replace(/<[^>]*>/g, '');
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const Diagram = defineComponent({
  name: 'Diagram',
  description:
    'Boxes and arrows laid out for you: deal/legal structures, org charts, flows, architectures. direction: down (default) or right. Rows: | id|label|note|to|style — to = ids this box points to, separated by spaces; note and to may be empty; style: accent, dark, good or bad.',
  props: z.object({ title: z.string().optional(), direction: z.string().optional(), rows: Rows }),
  component: ({ props }) => {
    const nodes = props.rows.map((r, i) => ({
      id: s(r[0]).trim() || `n${i}`,
      label: plain(s(r[1])),
      note: plain(s(r[2])),
      to: s(r[3]).split(/[\s,]+/).filter(Boolean),
      style: s(r[4]).trim().toLowerCase(),
    }));
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const edges = nodes.flatMap((n, i) => n.to.map((t) => idx.get(t)).filter((j): j is number => j !== undefined && j !== i).map((j) => [i, j] as const));
    // ranks: longest path from the sources (cycles stop at N), then sources moved down next to what they feed
    const N = nodes.length;
    const rank = nodes.map(() => 0);
    for (let k = 0; k < N; k++) for (const [a, b] of edges) if (rank[b] < rank[a] + 1 && rank[a] + 1 < N) rank[b] = rank[a] + 1;
    nodes.forEach((_, i) => {
      if (edges.some(([, b]) => b === i)) return;
      const outs = edges.filter(([a]) => a === i).map(([, b]) => rank[b]);
      if (outs.length) rank[i] = Math.max(0, Math.min(...outs) - 1);
    });
    // no empty rows: renumber the ranks in use as 0, 1, 2…
    const used = [...new Set(rank)].sort((a, b) => a - b);
    rank.forEach((r, i) => (rank[i] = used.indexOf(r)));
    const R = Math.max(0, ...rank) + 1;
    const layers: number[][] = Array.from({ length: R }, () => []);
    nodes.forEach((_, i) => layers[rank[i]].push(i));
    // fewer crossings: order each layer by the mean position of its neighbours, down then up
    const pos = new Map<number, number>();
    const index = () => layers.forEach((l) => l.forEach((n, p) => pos.set(n, p)));
    index();
    for (const dir of [1, -1, 1]) {
      const order = dir > 0 ? layers.slice(1) : layers.slice(0, -1).reverse();
      for (const l of order) {
        const bary = (n: number) => {
          const nb = edges.filter(([a, b]) => (dir > 0 ? b === n && rank[a] < rank[n] : a === n && rank[b] > rank[n])).map(([a, b]) => pos.get(dir > 0 ? a : b)!);
          return nb.length ? nb.reduce((x, y) => x + y, 0) / nb.length : pos.get(n)!;
        };
        l.sort((a, b) => bary(a) - bary(b));
        l.forEach((n, p) => pos.set(n, p));
      }
    }
    const right = props.direction === 'right';
    // a left-to-right flow is wider, so its boxes are narrower
    const W = right ? 150 : 196, GX = right ? 44 : 28, GY = right ? 22 : 52;
    const box = nodes.map((n) => {
      const ll = wrap(n.label, right ? 18 : 24), nl = n.note ? wrap(n.note, right ? 22 : 30) : [];
      return { ll, nl, h: 18 + ll.length * 17 + nl.length * 15 + (nl.length ? 4 : 0) };
    });
    const xy: Array<{ x: number; y: number }> = [];
    let width = 0, height = 0;
    if (right) {
      const colH = layers.map((l) => l.reduce((a, n) => a + box[n].h, 0) + GY * Math.max(0, l.length - 1));
      height = Math.max(...colH);
      layers.forEach((l, c) => {
        let y = (height - colH[c]) / 2;
        for (const n of l) {
          xy[n] = { x: c * (W + GX), y };
          y += box[n].h + GY;
        }
      });
      width = R * W + (R - 1) * GX;
    } else {
      const rowW = layers.map((l) => l.length * W + GX * Math.max(0, l.length - 1));
      width = Math.max(...rowW);
      let y = 0;
      layers.forEach((l, r) => {
        const h = Math.max(...l.map((n) => box[n].h));
        let x = (width - rowW[r]) / 2;
        for (const n of l) {
          xy[n] = { x, y: y + (h - box[n].h) / 2 };
          x += W + GX;
        }
        y += h + GY;
      });
      height = y - GY;
    }
    const P = 6; // room for strokes at the edges
    const mk = `dg${Math.abs([...(props.title ?? '') + nodes.map((n) => n.id).join()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7))}`;
    const paths = edges.map(([a, b]) => {
      const A = xy[a], B = xy[b];
      if (right) {
        const x1 = A.x + W, y1 = A.y + box[a].h / 2, x2 = B.x - 3, y2 = B.y + box[b].h / 2, m = (x1 + x2) / 2;
        return `M${r1(x1 + P)} ${r1(y1 + P)}C${r1(m + P)} ${r1(y1 + P)} ${r1(m + P)} ${r1(y2 + P)} ${r1(x2 + P)} ${r1(y2 + P)}`;
      }
      const x1 = A.x + W / 2, y1 = A.y + box[a].h, x2 = B.x + W / 2, y2 = B.y - 3, m = (y1 + y2) / 2;
      return `M${r1(x1 + P)} ${r1(y1 + P)}C${r1(x1 + P)} ${r1(m + P)} ${r1(x2 + P)} ${r1(m + P)} ${r1(x2 + P)} ${r1(y2 + P)}`;
    });
    const svg = [
      `<svg class="dg" viewBox="0 0 ${r1(width + 2 * P)} ${r1(height + 2 * P)}" style="max-width:${r1(width + 2 * P)}px;min-width:${r1(Math.min(width + 2 * P, 0.7 * (width + 2 * P)))}px" role="img" aria-label="${esc(plain(props.title ?? 'diagram'))}">`,
      `<defs><marker id="${mk}" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path class="ah" d="M0 0L8 4L0 8z"/></marker></defs>`,
      ...paths.map((d) => `<path class="e" d="${d}" marker-end="url(#${mk})"/>`),
      ...nodes.map((n, i) => {
        const { x, y } = xy[i];
        const cx = r1(x + W / 2 + P);
        let ty = y + P + 14;
        const t = [
          ...box[i].ll.map((l) => `<text class="l" x="${cx}" y="${r1((ty += 17) - 6)}">${esc(l)}</text>`),
          ...box[i].nl.map((l, k) => `<text class="nt" x="${cx}" y="${r1((ty += 15) - 4 + (k === 0 ? 4 : 0))}">${esc(l)}</text>`),
        ];
        return `<g class="nd${['accent', 'dark', 'good', 'bad'].includes(n.style) ? ` s-${n.style}` : ''}"><rect x="${r1(x + P)}" y="${r1(y + P)}" width="${W}" height="${box[i].h}" rx="8"/>${t.join('')}</g>`;
      }),
      '</svg>',
    ].join('');
    return (
      <figure className="chart dgw">
        <Caption title={props.title} />
        <div className="dgs" dangerouslySetInnerHTML={{ __html: svg }} />
      </figure>
    );
  },
});

const Callout = defineComponent({
  name: 'Callout',
  description: 'Highlighted note. kind: info, tip, success, warn or danger; title may be left out (Callout tip||text).',
  props: z.object({ kind: z.string(), title: z.string().optional(), text: z.string() }),
  component: ({ props }) => (
    <aside className={`callout ${props.kind}`}>
      {props.title ? <b dangerouslySetInnerHTML={inline(props.title)} /> : null}
      <Html t={props.text} />
    </aside>
  ),
});

const Steps = defineComponent({
  name: 'Steps',
  description: 'Numbered steps or a timeline. Rows: | title|text',
  props: z.object({ rows: Rows }),
  component: ({ props }) => (
    <ol className="steps">
      {props.rows.map(([title, text], i) => (
        <li key={i}>
          <b dangerouslySetInnerHTML={inline(s(title))} />
          {s(text) ? <span dangerouslySetInnerHTML={inline(s(text))} /> : null}
        </li>
      ))}
    </ol>
  ),
});

export const webLibrary = createLibrary({ root: 'Kpis', components: [Kpis, Bars, Line, Donut, Table, Diagram, Callout, Steps] });

/** The stylesheet the widgets and base classes come with (the model's @css goes on top). */
export const BASE_CSS = `
:root{--bg:#f6f7fb;--surface:#fff;--fg:#0f172a;--muted:#64748b;--line:#e5e7eb;--accent:#4f46e5;--good:#15803d;--bad:#dc2626;--radius:14px;--shadow:0 1px 2px rgba(15,23,42,.05),0 6px 20px rgba(15,23,42,.06);--font:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Inter,Roboto,sans-serif;--display:var(--font);--c1:#4f46e5;--c2:#06b6d4;--c3:#f59e0b;--c4:#10b981;--c5:#ef4444;--c6:#8b5cf6}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 var(--font);-webkit-font-smoothing:antialiased}
img,svg{max-width:100%}
a{color:var(--accent)}
h1,h2,h3,h4{font-family:var(--display);line-height:1.15;margin:0 0 .5em;letter-spacing:-.015em}
h1{font-size:clamp(2.1rem,4.5vw,3.4rem)}h2{font-size:clamp(1.5rem,2.6vw,2.1rem)}h3{font-size:1.15rem}
p{margin:0 0 1em}
.wrap{max-width:1100px;margin:0 auto;padding:0 24px}
section{padding:48px 0}
.grid{display:grid;gap:20px;margin:0 0 20px}.g2{grid-template-columns:repeat(2,minmax(0,1fr))}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
@media (max-width:760px){.g2,.g3,.g4{grid-template-columns:1fr}section{padding:36px 0}}
.row{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:22px;box-shadow:var(--shadow)}
.muted{color:var(--muted)}.center{text-align:center}
.kicker{display:block;text-transform:uppercase;letter-spacing:.14em;font-size:.76rem;font-weight:700;color:var(--accent);margin-bottom:.6em}
.lead{font-size:1.2rem;color:var(--muted);max-width:60ch}
.btn{display:inline-block;padding:.72em 1.25em;border-radius:999px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600;border:0}
.btn.ghost{background:transparent;color:var(--accent);box-shadow:inset 0 0 0 1.5px var(--accent)}
.pill{display:inline-block;padding:.18em .75em;border-radius:999px;background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent);font-size:.8rem;font-weight:600}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;margin:0 0 20px}
.kpi{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;display:flex;flex-direction:column;gap:2px;box-shadow:var(--shadow)}
.kpi-l{font-size:.76rem;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:600}
.kpi-v{font:700 1.75rem/1.15 var(--display);letter-spacing:-.02em}
.kpi-d{font-size:.86rem;font-weight:700}.up{color:var(--good)}.down{color:var(--bad)}
.kpi small{color:var(--muted);font-size:.8rem}
.chart{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:18px 20px;margin:0 0 20px;box-shadow:var(--shadow)}
.chart figcaption{font-weight:700;margin:0 0 10px}.chart figcaption small{color:var(--muted);font-weight:500}
.vb{display:flex;height:230px;padding-top:20px}.vg{flex:1;min-width:0;display:flex;flex-direction:column}
.vp{position:relative;flex:1}.vp .zl{position:absolute;left:0;right:0;border-top:1.5px solid var(--line)}
.vbar{position:absolute;border-radius:4px 4px 0 0}.vbar.neg{opacity:.55;border-radius:0 0 4px 4px}
.vbar b{position:absolute;bottom:100%;left:50%;transform:translateX(-50%);padding-bottom:3px;font-size:.75rem;color:var(--fg);white-space:nowrap}.vbar b.below{bottom:auto;top:100%;padding:3px 0 0}
.vl{text-align:center;font-size:.8rem;color:var(--muted);padding-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lc{height:240px;padding:8px 10px 26px 46px}.lp{position:relative;height:100%}
.lp svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.lp .gl{position:absolute;left:0;right:0;border-top:1px dashed var(--line)}.lp .gl em{position:absolute;right:100%;margin-right:8px;transform:translateY(-50%);font:normal .75rem var(--font);color:var(--muted)}
.lp path.ln{fill:none;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}.lp path.area{opacity:.1;stroke:none}
.lp .dot{position:absolute;width:9px;height:9px;border-radius:50%;transform:translate(-50%,-50%);box-shadow:0 0 0 2px var(--surface)}
.lp .xl{position:absolute;top:100%;transform:translateX(-50%);padding-top:6px;font-size:.78rem;color:var(--muted);white-space:nowrap}
.k0{fill:var(--c1);stroke:var(--c1);background:var(--c1)}.k1{fill:var(--c2);stroke:var(--c2);background:var(--c2)}.k2{fill:var(--c3);stroke:var(--c3);background:var(--c3)}.k3{fill:var(--c4);stroke:var(--c4);background:var(--c4)}.k4{fill:var(--c5);stroke:var(--c5);background:var(--c5)}.k5{fill:var(--c6);stroke:var(--c6);background:var(--c6)}
.legend{display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;font-size:.85rem;color:var(--muted)}.legend i,.dl i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.hbars{display:grid;gap:9px}.hbar{display:grid;grid-template-columns:minmax(80px,28%) 1fr auto;gap:12px;align-items:center;font-size:.92rem}
.hb-t{background:color-mix(in srgb,var(--line) 60%,transparent);border-radius:99px;height:12px;overflow:hidden}.hb-f{display:block;height:100%;border-radius:99px}.hb-f.neg{background:var(--bad)}.hb-v{font-weight:700;font-variant-numeric:tabular-nums}
.dn{display:flex;gap:18px;align-items:center;flex-wrap:wrap}.dn svg{width:170px;flex:none}.dn circle{fill:none;stroke-width:26}.dn circle.track{stroke:var(--line)}.dn circle.seg{fill:none;stroke-width:26}.dn text.c{font:700 22px var(--display);fill:var(--fg)}
.dl{list-style:none;margin:0;padding:0;display:grid;gap:6px;flex:1;min-width:150px}.dl li{display:flex;align-items:center;gap:4px}.dl li b{margin-left:auto;font-variant-numeric:tabular-nums}
.tw{overflow-x:auto;margin:0 0 20px;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
table.data{width:100%;border-collapse:collapse;font-size:.94rem}
table.data th{text-align:left;font-size:.74rem;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);padding:12px 16px;border-bottom:1px solid var(--line)}
table.data td{padding:11px 16px;border-bottom:1px solid var(--line)}table.data tr:last-child td{border-bottom:0}
table.data .n{text-align:right;font-variant-numeric:tabular-nums}table.data td.up{color:var(--good)}table.data td.down{color:var(--bad)}
.callout{display:block;border-left:4px solid var(--accent);background:color-mix(in srgb,var(--accent) 8%,var(--surface));padding:14px 18px;border-radius:10px;margin:0 0 20px}
.callout b{display:block;margin-bottom:2px}
.callout.tip{--accent:var(--c2)}.callout.success{--accent:var(--good)}.callout.warn{--accent:#d97706}.callout.danger{--accent:var(--bad)}
.steps{list-style:none;counter-reset:s;margin:0 0 20px;padding:0;display:grid;gap:14px}
.steps li{counter-increment:s;position:relative;padding-left:46px;min-height:32px}
.steps li::before{content:counter(s);position:absolute;left:0;top:0;width:32px;height:32px;border-radius:50%;background:var(--accent);color:#fff;font-weight:700;display:grid;place-items:center}
.steps li b{display:block}.steps li span{color:var(--muted)}
table.data tr.tot td,table.data tr.tot th{font-weight:700;border-top:2px solid var(--fg)}
table.heat td,table.heat tbody th{text-align:center;font-variant-numeric:tabular-nums}table.heat tbody th{font-size:.85rem;color:var(--muted);border-bottom:1px solid var(--line);padding:11px 16px}
.dgs{overflow-x:auto}.dg{display:block;width:100%;height:auto;margin:0 auto}
.dg .nd rect{fill:var(--surface);stroke:color-mix(in srgb,var(--fg) 30%,transparent);stroke-width:1.2}
.dg text{text-anchor:middle;font-family:var(--font);fill:var(--fg)}.dg text.l{font-size:13px;font-weight:650}.dg text.nt{font-size:11px;fill:var(--muted)}
.dg .s-accent rect{fill:var(--accent);stroke:var(--accent)}.dg .s-dark rect{fill:var(--fg);stroke:var(--fg)}.dg .s-good rect{fill:var(--good);stroke:var(--good)}.dg .s-bad rect{fill:var(--bad);stroke:var(--bad)}
.dg .s-accent text,.dg .s-dark text,.dg .s-good text,.dg .s-bad text{fill:#fff}.dg .s-accent text.nt,.dg .s-dark text.nt,.dg .s-good text.nt,.dg .s-bad text.nt{fill:rgba(255,255,255,.8)}
.dg path.e{fill:none;stroke:var(--muted);stroke-width:1.4}.dg path.ah{fill:var(--muted)}
html{scroll-behavior:smooth}
@keyframes hp-up{from{opacity:0;transform:translateY(22px)}to{opacity:1;transform:none}}
@keyframes hp-float{50%{transform:translateY(-8px)}}
.fx{animation:hp-up .8s cubic-bezier(.2,.7,.2,1) both}.d1{animation-delay:.1s}.d2{animation-delay:.2s}.d3{animation-delay:.3s}.d4{animation-delay:.4s}
.float{animation:hp-float 6s ease-in-out infinite}
@supports (animation-timeline:view()){.rv{animation:hp-up linear both;animation-timeline:view();animation-range:entry 0% cover 22%}}
.lift{transition:transform .3s,box-shadow .3s}.lift:hover{transform:translateY(-5px);box-shadow:0 16px 36px rgba(15,23,42,.12)}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}html{scroll-behavior:auto}}
.nav{position:sticky;top:0;z-index:50;background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.nav .wrap{display:flex;align-items:center;gap:22px;min-height:60px;overflow-x:auto}
.nav a{color:var(--muted);text-decoration:none;font-size:.9rem;white-space:nowrap}.nav a:hover{color:var(--fg)}.nav .brand{margin-right:auto;font:700 1.1rem var(--display);color:var(--fg)}
.hero{padding:96px 0 72px}
.split{display:grid;grid-template-columns:1.1fr .9fr;gap:48px;align-items:center}@media (max-width:860px){.split{grid-template-columns:1fr;gap:32px}.hero{padding:64px 0 48px}}
.sec-head{max-width:720px;margin:0 0 36px}.sec-head p{color:var(--muted);font-size:1.08rem}
.alt{background:var(--surface);border-block:1px solid var(--line)}
footer{padding:40px 0;color:var(--muted);font-size:.9rem;border-top:1px solid var(--line)}
.ic{width:1.15em;height:1.15em;vertical-align:-.2em;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}
`.trim();

/** One line per base class for the model's instructions. */
export const BASE_CLASSES = [
  '.wrap centred column (max 1100px) · section = vertical padding · .grid.g2/.g3/.g4 responsive columns · .row flex row',
  '.card surface with border and shadow · .muted grey text · .center · .kicker small caps label · .lead big intro text',
  '.btn pill button (.btn.ghost outlined) · .pill small tag',
  'Layout: .nav sticky top bar (a.brand first, then links) · .hero big intro padding · .split text + visual columns · .sec-head section heading block (kicker, h2, p) · .alt alternate section background · footer',
  'Motion (CSS only, switched off for reduced-motion): .fx entrance on load (+ .d1–.d4 delays) · .rv reveal on scroll · .lift hover lift · .float slow bob. Use these, do not write your own keyframes for them.',
  'Theme variables (set them in @css :root): --bg --surface --fg --muted --line --accent --good --bad --radius --font --display, chart colours --c1…--c6',
];

/** The example document in the instructions (also rendered by the tests: it must stay clean). */
export const WEB_EXAMPLE = `@title Brightwave Solar — Q3 update
@css
:root{--accent:#ea580c;--c1:#ea580c;--c2:#0ea5e9;--display:Georgia,serif}
.hero{background:linear-gradient(180deg,#fff7ed,var(--bg))}
@end
nav.nav#top
 .wrap
  a.brand[href=#top] Brightwave
  a[href=#numbers] Numbers
  a[href=#plan] Plan
header.hero#intro
 .wrap.fx
  span.kicker Quarterly update · Q3 2026
  h1 Brightwave Solar
  p.lead Rooftop installs up **38%** as the permit backlog clears.
  .row
   a.btn[href=#numbers] See the numbers
   a.btn.ghost[href=#plan] Next quarter
section#numbers
 .wrap
  .sec-head.rv
   span.kicker Numbers
   h2 A record quarter
  Kpis
   | Installs|1,240|+38%|vs Q2
   | Revenue|$18.4m|+22%
   | Churn|2.1%|−0.4 pt
  .grid.g2
   Bars Installs by month|units
    | Jul|380
    | Aug|402
    | Sep|458
   Donut Revenue mix|$m
    | Residential|11.2
    | Commercial|5.9
    | Service|1.3
  Line Backlog|weeks|["North","South"]
   | Q1|9|7
   | Q2|11|6
   | Q3|10|4
  Table ["Region","Installs","Change"]
   | North|512|+41%
   | South|728|−3%
   | = Total|1,240|+38%
section#group.alt
 .wrap
  Diagram Group structure
   | hold|Brightwave Holdings plc|Listed parent|ops fin|dark
   | ops|Brightwave Installs Ltd|Crews and depots
   | fin|Brightwave Finance Ltd|Customer loans
@macro feat
.card.lift
 h3 $1
 p.muted $2
@end
section#plan
 .wrap
  h2 Next quarter
  .grid.g3.rv
   +feat Hire|Two more crews in the south.
   +feat Price|Hold prices through winter.
   +feat Stock|Panels secured to March.
  Callout warn|Watch|Inverter lead times doubled in September.
  Steps
   | Hire crews|Start 1 November
   | Open the Leeds depot|December
footer#end
 .wrap
  ~ Brightwave Solar · illustrative figures
`;
