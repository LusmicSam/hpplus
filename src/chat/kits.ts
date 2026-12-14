// What the chat builds with: a kit = widget library + base CSS + the model's instructions.
//   web — general pages (dashboards, landing pages, reports): web-kit widgets + base CSS + the model's own @css
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Library } from '../ui/index.js';
import { schemaFrom } from '../core/hpplus.js';
import { BASE_CLASSES, BASE_CSS, WEB_EXAMPLE, webLibrary } from '../kits/web.js';

const HERE = dirname(fileURLToPath(import.meta.url));

/** hp markup rules, the short form of docs/FORMAT.md's body rules. */
const HP_RULES = [
  'hp line = tag.class#id[attr=value] content. No tag means div. No closing tags.',
  'hp inline: **bold**, *emphasis*, and plain inline HTML. A line starting with "< " is raw HTML.',
  'hp tables: | a | b | is a row (th inside thead, td elsewhere). Escape a literal * or \\ with \\.',
];

export interface ChatKit {
  id: string;
  label: string;
  library: Library;
  /** Runs on the finished HTML (a kit's own last step). */
  post?: (html: string) => string;
  /** Template stylesheet, injected by the renderer, never written by the model. */
  css: string;
  /** Fixed page width the preview scales to fit (slides); undefined = responsive page. */
  pageWidth?: number;
  system: string;
  /** Empty-state suggestions in the UI. */
  examples: string[];
  /** Follow-ups may @keep unchanged blocks of the previous page (the model is told how). */
  edits?: boolean;
  /** The model gets the library search tool (find_components / show_component) instead of every widget in its prompt. */
  search?: boolean;
  /** Before each turn a quick call picks the library entries the request needs; only those go into the prompt. */
  route?: boolean;
  /** Problems post() cannot return (it only gives HTML), for the finished reply; lines are lines of `doc`. */
  check?: (doc: string) => string[];
}

/** "Name a|b|c → children — description" for every widget, as the model reads them. */
export function signatures(library: Library, skip: string[] = []): string {
  const schema = schemaFrom(library.toJSONSchema() as never);
  const comps = library.components as Record<string, { description?: string }>;
  return Object.keys(comps)
    .filter((n) => !skip.includes(n))
    .map((name) => {
      const spec = schema[name];
      const vals = spec.filter((p) => p.kind === 'value').map((p) => p.name).join('|');
      const kids = spec.filter((p) => p.kind !== 'value').map((p) => (p.kind === 'rows' ? '| rows' : `${p.name} (child lines)`)).join(', ');
      return `${name} ${vals}${kids ? ` → ${kids}` : ''} — ${comps[name]?.description ?? ''}`;
    })
    .join('\n');
}

const chatRules = (COMPLETE: string) => `You are a page builder in a chat. The user describes a page; you reply with the page written in hp+, a compact format that a renderer turns into HTML. The user watches the page render live, top to bottom, while you write.

Reply format (strict):
- First, optionally, one line "@say <one short sentence to the user>": what you built or changed, or a question. Nothing else you write is shown in the chat.
- Then the document: "@title <page title>", then the body in reading order. The page renders as you write and nothing shows before the body starts, so define each macro right before its first use, not at the top.
- ${COMPLETE}
- No code fences, no text outside @say lines, no <script>, no event handlers (onclick=…), no forms that submit anywhere. Scripts never run here, and iframes and canvas do not work: interaction is CSS only (:hover, radio-button tabs with :checked, details/summary). Video and audio work with an https src.
- No image bytes. Use an https image URL only when the user gives one; otherwise CSS, emoji, short inline SVG icons and the chart widgets.
- Numbers the user did not give are illustrative: say so once in a @say line.`;
const WHOLE = 'Every reply is the complete page, even for a small change: keep everything the user did not ask to change, word for word.';
const CHAT_RULES = chatRules(WHOLE);
/** Follow-ups send only what changes; unchanged blocks come back from the previous page by id. */
/**
 * Follow-ups change lines, like Claude Code's Edit tool: exact current lines → their replacement, applied by the
 * renderer to the page as it stands (src/chat/reply.ts applyEdits). @keep still renders for older conversations.
 */
const LINE_EDITS = `On a follow-up, change only what the user asked and never retype the page. Write each change as an @edit block, like a diff: lines starting with "-" are the current lines to change, copied exactly from the page as it stands now (indentation included; add a neighbouring line if they appear more than once), lines starting with "+" are what replaces them, then a line "@end". No "+" lines deletes; to add lines, copy a neighbouring line as "-", then write it again as "+" with the new lines before or after it. One @edit block per change, as many as needed. For a style change add an @css block (outside the edits) with only the overriding rules. Write the whole page again only when the user asks for a redo or almost everything changes.`;
const EDIT_RULES = chatRules(LINE_EDITS);

const HPPLUS_RULES = `hp+ language. A line whose first word is a widget name is a widget: its value arguments follow the name, separated by |, in the order shown; its data rows are "| a|b|c" lines indented one space below it. Every other line is hp markup: tag.class#id[attr=value] then content; no tag means div; nesting by one space of indent; no closing tags; **bold**, *emphasis*; "~ text" is a text node; "< html" is raw HTML (use it for inline SVG).
Text arguments need no quotes; write JSON ("...", [..]) only for lists and for text that contains |. An empty argument (a||b) or ~ means skipped. In data rows a bare number is read as a number.
Define a repeated structure once as a macro and call it: @macro name … @end (hp lines, $1 $2 are slots), called as +name a|b; @inline name body, called as {{name a|b}} inside text.
${HP_RULES.join('\n')}`;

/** Anthropic's frontend-design skill (plugin 1.1.1, Apache-2.0), verbatim, plus how it maps onto a chat's output. */
export const designGuide = (adapter: string[]) => `Design guidance: the frontend-design skill, as written.

${readFileSync(join(HERE, 'frontend-design', 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim()}

How that skill applies in this chat (the reply format above still wins):
${adapter.map((a) => `- ${a}`).join('\n')}`;
const FRONTEND_DESIGN = designGuide([
  'Your output is one hp+ document: the design\'s tokens and styles go in @css, the structure in hp lines and widgets. No HTML file, no <script>: scripts do not run in the preview. Motion is CSS only.',
  'Do the skill\'s plan-and-review pass in your thinking. Do not stop to ask or confirm: state the direction you chose (palette, type, layout) in one @say line and build it.',
  'Web fonts may be loaded with an https @import at the top of @css.',
  'Screenshots are not available here; critique against the brief as you write.',
]);

const web: ChatKit = {
  id: 'web',
  label: 'Web page (widgets + your own CSS)',
  library: webLibrary,
  css: BASE_CSS,
  examples: [
    'A landing page for a specialty coffee roastery in Pune, warm colours',
    'A dashboard of a SaaS company’s last 12 months: MRR, churn, plan mix, top accounts (illustrative)',
    'Pricing page with three tiers, a feature comparison table and an FAQ',
    'A one-page trip plan for 4 days in Kyoto with a daily budget chart',
  ],
  edits: true,
  search: true,
  route: true,
  system: `${EDIT_RULES}
- @css holds your own styles on top of the base stylesheet below (already loaded); use the base classes and theme variables first. Open with a short @css (theme variables and the first section only) and give each later section that needs styles its own @css … @end block right before it.

${HPPLUS_RULES}

The library has widgets (charts, tables, diagrams, KPI tiles, callouts, steps: drawn from data rows) and ready components (page parts such as heroes, pricing plans, FAQs, quotes, team cards, dividers and decorative shapes: called as +name a|b, never defined by you; line icons inside text as {{icon-name}}). Draw SVG yourself only when nothing in the library fits. It is not listed here: each request comes with the entries picked for it (how to write them, with an example). For anything else, call find_components with what you need, then show_component with the names (comma-separated). Use a widget or component before raw HTML or hand-built structure: Table (with "= " total rows, heat for sensitivity grids) instead of <table>, Diagram instead of SVG boxes and arrows.

Base stylesheet classes (already loaded, never rewrite them):
${BASE_CLASSES.join('\n')}

A complete example document (yours starts with @say lines when you have something to say):
${WEB_EXAMPLE}

${FRONTEND_DESIGN}`,
};

export const KIT_IDS = ['web'] as const;
export function getKit(id: string): ChatKit {
  if (id === 'web') return web;
  throw new Error(`unknown kit ${id}`);
}
