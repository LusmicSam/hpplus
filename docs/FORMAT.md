# The hp+ format

hp+ is what the model writes; `hpplus` turns it into one static HTML page. Every rule here is what the renderer
actually does (see `src/core/render.ts`, `src/core/hpdoc.ts`, `src/core/macro.ts`), and the problems it reports name
the line they are on, so a model (or you) can fix the line and render again.

A page has three parts, in this order: a **header** (`@` lines), the **body** (one element per line), and anywhere in
it **macros** and **@css** blocks.

```
@title Brightwave Solar — Q3 update
@css
:root{--accent:#ea580c}
@end
header.hero
 .wrap
  h1 Brightwave Solar
  p.lead Rooftop installs up **38%** as the permit backlog clears.
section
 .wrap
  Kpis
   | Installs|1,240|+38%|vs Q2
   | Revenue|$18.4m|+22%
```

## Header

| line | what it does |
|---|---|
| `@title …` | the page `<title>` |
| `@page portrait` / `@page landscape` | print layout (`@page { size: A4 … }`); optional with the CLI and the chat (portrait) |
| `@lang en` | `<html lang>` (default `en`) |
| `@head <raw html>` | one raw line in `<head>` (a `<link>`, a `<meta>`) |
| `@body .class[attr=v]` | classes and attributes for `<body>` |
| `@css` … `@end` | your own CSS. Several blocks add up, in order, and may sit anywhere in the page (right before the section they style is fine, so the page can stream) |

Any other `@word` is reported as an unknown directive.

## Body lines

One element per line, nested by **one space of indent per level**. There are no closing tags.

```
tag.class.other#id[attr=value][flag] content
```

- No tag means `div`: `.card` is `<div class="card">`.
- Classes, the id and `[…]` groups may come in any order and repeat:
  `input#t1[type=radio][name=tabs][checked]`. A value with spaces is fine: `[aria-label=Close the menu]`.
- Put one space between the selector and the content. The content is inline text (below).
- A tag is lowercase. A capitalised first word is text, or a widget when the library has a widget of that name.
- `~ text` is a text node between child elements: `p` / ` a[href=#x] link` / ` ~ and more text`.
- `< html` is a raw HTML line, passed through as written (inline SVG, anything hp has no shorthand for). A line that
  starts with a real tag such as `<svg …>` also works, but `< ` makes it explicit.
- Tables: inside `table` / `thead` / `tbody`, a line `| a | b |` is a row; cells are `th` inside `thead` and `td`
  elsewhere. Outside a table such rows are wrapped in one and reported.
- Indent with spaces only; tabs and jumps of more than one level are reported with their line.

### Inline text

- `**bold**` → `<b>`, `*emphasis*` → `<em>`. Stars only mark up when they open before a non-space and a closer
  follows; a lone `*` or `2 * 3` stays as written.
- Inline HTML passes through: `<span class="up">+4%</span>`, `<a href="…">`. A `<` only starts HTML for a real tag,
  so `x<y` stays text.
- `\*`, `\\` escape a literal star or backslash. `^` is plain text (`m^2`).
- A bare `&` is escaped for you.

## Widgets

A line whose first word is a widget name draws that widget: its arguments follow the name, separated by `|`, in the
order listed; data rows are `| a|b|c` lines indented below it. Text arguments need no quotes; write JSON (`"…"`,
`[…]`) only for lists and for text that itself contains `|`. An empty argument (`a||b`) or `~` means skipped. In data
rows a bare number is read as a number.

The web kit's widgets (run `hpplus --show <Name>` for the full description and an example):

| widget | arguments → rows |
|---|---|
| `Kpis` | → `\| label\|value\|change\|note` (2–6 tiles; `+…` green, `-…`/`−…` red) |
| `Bars` | `title\|unit\|keys\|horizontal` → `\| label\|value\|value2…` |
| `Line` | `title\|unit\|keys` → `\| x\|value\|value2…` (empty or `null` = no point) |
| `Donut` | `title\|unit\|center` → `\| label\|value` |
| `Table` | `columns\|heat` → `\| cell\|cell…` (`= ` first cell = total row; `heat` shades numbers) |
| `Diagram` | `title\|direction` → `\| id\|label\|note\|to\|style` (boxes and arrows, laid out for you) |
| `Callout` | `kind\|title\|text` (`info`, `tip`, `success`, `warn`, `danger`) |
| `Steps` | → `\| title\|text` |

Charts are drawn as static SVG with their geometry computed by the widget, so the model never types a coordinate.
If a widget gets something wrong (a missing argument, a bad row) the problem names the widget and the line; widgets
keep what they can (a bad row is left out, the rest is drawn).

## Components

Components are reusable blocks written in hp+ itself (`src/components/<kit>/<name>.hpx`). The model calls them and
never types their markup:

```
+pricing-tier Pro|For growing teams|$29|/ month|Unlimited projects|Priority support|Single sign-on|Start free trial
p Works with Slack {{icon-check}}
```

- `+name a|b|c` on its own line, `{{name}}` / `{{name a|b}}` inside text (icons, small inline pieces).
- `withComponents()` (and the CLI, and the chat) adds the definitions of every component the page calls after the
  page's last line, plus their CSS before the page's own, so line numbers still name the lines as written.
- `hpplus --list` shows them all; `--find "pricing plans"` searches; `--show pricing-tier` prints one.

A component file:

```
@component pricing-tier
@about A pricing plan card: plan name, who it is for, price, period, three features and a button.
@args plan|for whom|price|period|feature 1|feature 2|feature 3|button
@use +pricing-tier Pro|For growing teams|$29|/ month|Unlimited projects|Priority support|Single sign-on|Start free trial
@css
.tier{…}
@end
@macro pricing-tier
.card.tier
 h3 $1
 …
@end
```

Drop a file in `src/components/web/` to add one (or point `HPPLUS_COMPONENTS_DIR` at your own folder). Components
may call other components.

## Macros

For a structure the page repeats, define it once and call it:

```
@macro feat
.card
 h3 $1
 p.muted $2
@end
.grid.g3
 +feat Hire|Two more crews in the south.
 +feat Price|Hold prices through winter.
@inline tag <span class="tag">$1</span>
p New {{tag beta}}
```

`$1 $2 …` are the arguments, split on `|`. Define a macro right before its first use so the page still streams.
An unclosed `@macro` and a call to an undefined macro are reported.

## Assets by reference

Big images and SVGs do not have to be typed. Write `src="hp-asset:a1"` or `<svg data-asset="s1"></svg>` and pass
`--assets assets.json` (`{"a1": "data:image/png;base64,…", "s1": "<svg …>…</svg>"}`); the CLI inserts them.
`--refs` writes the page with the references kept.

## Follow-up edits

To change a page, a reply does not retype it. It sends `@edit` blocks, like a code editor's find-and-replace:

```
@edit
   Bars Installs by month|units
    | Sep|458
+    | Oct|471
@end
@edit
-  Callout warn|Watch|Inverter lead times doubled in September.
+  Callout warn|Watch|Lead times are back to normal.
@end
```

`-` lines are exact current lines (removed), `+` lines are their replacement, lines starting with a space are
context that must match. Each block must match one place. `@css` blocks outside the edits are added at the end.
`hpplus reply.hpx --prev page.hpx --save page.hpx` applies them; a reply that is a whole new page replaces it.
Chat-only lines `@say …` are skipped.

## Static pages only

The output is HTML and CSS. `<script>`, `on…=` handlers, `javascript:`/`vbscript:` links and `srcdoc` are removed
and reported (JSON data blocks such as `application/ld+json` stay). Use CSS for interaction: `:hover`, radio-button
tabs with `:checked`, `<details>`. The renderer never runs anything a page says: text is parsed as data, checked
against each widget's schema with plain code, and drawn by React (which escapes text). The bundled CLI contains no
`eval` or `new Function` and renders the same pages under `node --disallow-code-generation-from-strings`.
