# hp+

**A compact page format for LLMs.** The model writes short indented lines and widget calls; a deterministic renderer
builds the static HTML. Same page, about a third of the output tokens, half the cost and time.

```
@title Brightwave Solar — Q3 update
header.hero
 .wrap
  h1 Brightwave Solar
  p.lead Rooftop installs up **38%** as the permit backlog clears.
section
 .wrap
  Kpis
   | Installs|1,240|+38%|vs Q2
   | Revenue|$18.4m|+22%
  Bars Installs by month|units
   | Jul|380
   | Aug|402
   | Sep|458
  +pricing-tier Pro|For growing teams|$29|/ month|Unlimited projects|Priority support|Single sign-on|Start free trial
```

| | |
|---|---|
| ![a landing page written in hp+](docs/img/landing.png) | ![a dashboard written in hp+](docs/img/dashboard.png) |
| [`examples/landing.hpx`](examples/landing.hpx), 51 lines → [HTML](examples/landing.html) | [`examples/dashboard.hpx`](examples/dashboard.hpx), 70 lines → [HTML](examples/dashboard.html) |

## Why

When a model writes a page as HTML, most of what it types is not content: closing tags, class names, the same card
markup ten times, chart coordinates it has to work out digit by digit. Every one of those tokens costs time and money,
and the page only shows up when they are done.

hp+ moves all of that into code. The model writes:

- **structure** as one line per element (`section.card#id[attr=v] text`, nesting by indent, no closing tags),
- **data** for widgets (`Bars`, `Line`, `Donut`, `Table`, `Kpis`, `Diagram`…) — the renderer computes every bar and
  point, so charts are always to scale,
- **calls** to components (`+hero`, `+pricing-tier`, `+faq`, `{{icon-check}}`) written once in hp+ itself,
- **its own CSS** in `@css` blocks, so every page can still have its own design,
- and, on a follow-up, **only the lines that change** (`@edit` blocks), not the whole page again.

The renderer is plain code: it never runs anything the page says, reports every problem with its line number (so the
model can fix and re-render), and strips scripts and event handlers. Output is static HTML + CSS.

## Measured

Real model runs, same asks and same design instructions on both sides; the only difference is the format the model
types. Small samples — read them as direction, not as a benchmark.

| test | plain HTML | hp+ |
|---|---|---|
| **Chat page builder** — 5 pages + 3 follow-ups (Opus 5.5, effort low, n=1 each) | 40.6k page tokens · $1.06 · 342 s | **14.1k (−65%) · $0.47 (−56%) · 159 s (−54%)** |
| … of which follow-up turns (3) | 3.5–9.3k tokens, 27–64 s each | **0.6–0.8k tokens, 7.5–8.7 s each**² |
| **Long documents** — 12/20/25 pages (Opus 5.5, effort medium, n=3/2/1)¹ | $0.73 / $0.96 / $1.28 | **−52% / −46% / −48% cost, −41 to −49% time** |

¹ Written with a slide-document widget kit that is not part of this repository, with the same quality checks on both
sides (facts, chart geometry): one HTML document broke its layout (8 unclosed divs), one hp+ document lost two charts
to a widget bug that has since been fixed. Thinking tokens were lower with hp+ (−16 to −40%), not higher.
² With the earlier `@keep` follow-up syntax; the current `@edit` blocks wrote 0.3–0.6k tokens in 8–12 s on the same
three asks (a separate run).

**Where it does not help.** If your pipeline already fills most of the page with code (citations from an index,
sections from JSON, a template), little is left for the model to type, and hp+ adds a render step and a format to
learn. In a replay of 7 production agent runs like that, hp+ cost more in all 7 (+6%: twice the turns, more thinking). Use it where the model types the
page itself. With small models (Haiku), the ready-made components also make it easier to assemble stock parts: part
of the saving can be a plainer page.

## Quick start

Requires Node 20+.

```bash
git clone https://github.com/LusmicSam/hpplus.git && cd hpplus
npm install
npm run build                      # dist/hpplus.cjs + dist/hpplus-mcp.cjs, self-checked
node dist/hpplus.cjs examples/dashboard.hpx --out dashboard.html
open dashboard.html                # or xdg-open / start
```

`dist/hpplus.cjs` is a single file with everything inside: copy it anywhere and run it with `node`, no
`node_modules` needed.

## Use it with a model

1. Give the model the format: [`docs/FORMAT.md`](docs/FORMAT.md), or the compact rules and widget list the chat uses
   ([`src/chat/kits.ts`](src/chat/kits.ts)). It does not need the whole library — see the search tool below.
2. Save its reply as `page.hpx` and render it:

   ```
   $ node dist/hpplus.cjs page.hpx --out page.html
   ok: page.html (16 KB)
   ```

   On a problem it exits 1 and names the line, so an agent can fix and rerun:

   ```
   1 problem(s) in page.hpx: fix the lines and run again
     line 6: "+nope 1|2" calls a macro that is not defined: define it with @macro nope … @end, or fix the name
   ```

3. Follow-ups: ask the model for `@edit` blocks and apply them to the page as it stands:

   ```bash
   node dist/hpplus.cjs reply.hpx --prev page.hpx --save page.hpx --out page.html
   ```

   ([`examples/dashboard-edit.hpx`](examples/dashboard-edit.hpx) is one.)

### Library search instead of a long prompt

The model never gets every component in its prompt. It can search:

```
$ node dist/hpplus.cjs --find "pricing plans"
component: +pricing-tier plan|for whom|price|period|feature 1|feature 2|feature 3|button — A pricing plan card: …
$ node dist/hpplus.cjs --show pricing-tier     # how to write it, with an example
$ node dist/hpplus.cjs --list
```

The same search as an **MCP server** (tools `find_components`, `show_component`), for Claude Code, Claude Desktop or
any MCP client:

```json
{ "mcpServers": { "hpplus": { "command": "node", "args": ["/path/to/hpplus/dist/hpplus-mcp.cjs"] } } }
```

Or pick up front with a small model: `--pick "<the user's request>"` prints a picker call (system + user message) to
send to a fast model such as Claude Haiku; `--picked "<its reply>"` turns the answer into the block of docs to append
to the page request. In the chat this made lookups during a turn unnecessary (0 of 8 turns), which keeps the page
streaming.

## The chat

A local page builder that writes hp+ and shows the page building live, top to bottom, as the model types:

```bash
npm run chat        # http://127.0.0.1:8791
```

- Runs each turn on your own **Claude Code** login (`claude -p`, no API key in the app). Install Claude Code and sign
  in first; `HPCHAT_CLAUDE_BIN` points at another binary.
- Opus / Sonnet / Haiku, effort low / medium / high; follow-ups resume the same session and send `@edit` blocks.
- **Compare mode** runs every message twice, side by side: hp+ and plain HTML, same model and instructions, with
  tokens, time and cost for each.
- Chats are saved under `out/chat/` and reopen after a restart; a Library tab previews every widget and component.
- Binds to 127.0.0.1 only, with a per-launch token and a Host check. `HPCHAT_PORT`, `HPCHAT_OUT`, `HPCHAT_NO_OPEN`.

The web kit's design instructions include Anthropic's open-source
[frontend-design](https://github.com/anthropics/claude-plugins-official) skill (Apache-2.0, vendored in
`src/chat/frontend-design/`).

## As a library

```ts
import { renderDoc } from './src/core/hpdoc.js';
import { stripScripts } from './src/core/render.js';
import { withComponents } from './src/catalog.js';
import { BASE_CSS, webLibrary } from './src/kits/web.js';

const { doc, css } = withComponents(pageHpx, 'web');               // adds the components the page calls
const r = renderDoc(doc, { library: webLibrary }, { css: `${BASE_CSS}\n${css}` });
const { html } = stripScripts(r.html);                              // r.problems: ["line 6: …", …]
```

## Extend it

- **A component**: drop a `.hpx` file in `src/components/web/` (format in [`docs/FORMAT.md`](docs/FORMAT.md#components)),
  or point `HPPLUS_COMPONENTS_DIR` at your own folder. It is searchable at once; the chat's Library tab reloads it live.
- **A widget**: a React component with a schema in `src/kits/web.tsx` (`defineComponent` + the `z` builder in
  `src/ui/`); the renderer checks the model's arguments against the schema with plain code.
- **A kit** (another widget set with its own base CSS): `src/kits/<id>.tsx`, registered in `src/catalog.ts`.

## Layout

```
src/core/       the format: decoder (hpplus.ts), markup renderer + script stripper (render.ts), macros, renderDoc
                (hpdoc.ts), follow-up edits (edit.ts), assets by reference
src/ui/         the widget layer: schema builder, checker, React render (grown from OpenUI, MIT)
src/kits/       web.tsx — Kpis, Bars, Line, Donut, Table, Diagram, Callout, Steps + the base stylesheet
src/components/ components written in hp+ (hero, pricing-tier, faq, icons, shapes…)
src/widgets/    every widget written out in hp+ (the examples --show prints)
src/catalog.ts  search, withComponents · src/pick.ts picker · src/mcp.ts MCP server · src/cli.ts CLI
src/chat/       the chat: server, claude.ts (claude -p), reply.ts (streaming render), plain.ts (compare side)
docs/FORMAT.md  the format · examples/ pages · scripts/build.ts bundles + self-checks
```

## Development

```bash
npm test            # vitest
npm run typecheck   # tsc
npm run build       # bundles, then renders every example with the built CLI, the source CLI and eval switched off
```

## Licence

MIT © LusmicSam. The widget layer in `src/ui/` grew from [OpenUI](https://github.com/thesysdev/openui)'s code
(MIT, notice in `src/ui/LICENSE-OpenUI.txt`, also carried inside the built scripts). The frontend-design skill in
`src/chat/frontend-design/` is Anthropic's, Apache-2.0 (`LICENSE.txt` there).
