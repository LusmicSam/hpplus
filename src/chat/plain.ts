// The plain-HTML side of the chat's compare mode: the same ask, model, effort and instructions as the hp+ side, but
// the model types the page as one HTML document on the same base stylesheet, and every reply is the whole page (how
// pages are written without hp+). Only the format the model types differs.
import { stripScripts } from '../core/render.js';
import { BASE_CLASSES, BASE_CSS } from '../kits/web.js';
import { pageFacts } from './audit.js';
import { designGuide, type ChatKit } from './kits.js';

export const WEB_PLAIN_SYSTEM = `You are a page builder in a chat. The user describes a page; you reply with the page as one HTML document. The user watches the page render live, top to bottom, while you write.

Reply format (strict):
- First, optionally, one line "@say <one short sentence to the user>": what you built or changed, or a question. Nothing else you write is shown in the chat.
- Then the document: <!doctype html>, <head> with <title> and your <style>, then the <body> in reading order.
- Every reply is the complete page, even for a small change: keep everything the user did not ask to change, word for word.
- No code fences, no text outside @say lines and the document, no <script>, no event handlers (onclick=…), no forms that submit anywhere.
- No image bytes. Use an https image URL only when the user gives one; otherwise CSS, emoji, inline SVG.
- Numbers the user did not give are illustrative: say so once in a @say line.
- A base stylesheet is already loaded before your <style> (never repeat it): use its classes and theme variables first; your <style> holds your own styles on top. Charts, tables and diagrams you draw yourself in HTML, CSS or inline SVG.

Base stylesheet classes (already loaded, never rewrite them):
${BASE_CLASSES.join('\n')}

${designGuide([
  'Your output is one HTML document; no <script>: scripts do not run in the preview. Motion is CSS only.',
  "Do the skill's plan-and-review pass in your thinking. Do not stop to ask or confirm: state the direction you chose (palette, type, layout) in one @say line and build it.",
  'Web fonts may be loaded with an https @import at the top of your <style>.',
  'Screenshots are not available here; critique against the brief as you write.',
])}`;


const systems = new Map<string, string>();
/** The plain-HTML side's instructions for a kit. */
export function plainSystem(kitId: string): string {
  let s = systems.get(kitId);
  if (!s) systems.set(kitId, (s = kitId === 'web' ? WEB_PLAIN_SYSTEM : ''));
  if (!s) throw new Error(`no plain-HTML instructions for kit ${kitId}`);
  return s;
}

export interface PlainRendered {
  html: string;
  say: string[];
  /** What the model typed for the page (no @say lines, no fences). */
  doc: string;
  problems: string[];
  hasBody: boolean;
}

const VISIBLE = /<(h1|h2|h3|h4|p|li|td|header|nav|section|main|div|span|a|button|label)\b[^>]*>\s*[^<\s]/i;

/** A plain-HTML reply → the page; `final` = the whole reply has arrived (problems are then meaningful). */
export function renderPlain(text: string, kit: ChatKit, final: boolean): PlainRendered {
  const say: string[] = [];
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    if (/^@say\b/.test(line)) say.push(line.replace(/^@say\s*/, ''));
    else if (!/^\s*```\w*\s*$/.test(line)) kept.push(line);
  }
  let doc = kept.join('\n').trim();
  // while streaming, a half-written tag at the end is left out until it closes
  if (!final) {
    const lt = doc.lastIndexOf('<');
    if (lt > doc.lastIndexOf('>')) doc = doc.slice(0, lt);
  }
  // one whole document, the base stylesheet before the model's own styles
  const head = `<style>${BASE_CSS}</style>`;
  const page = /<head[^>]*>/i.test(doc) ? doc.replace(/<head[^>]*>/i, (m) => m + head) : head + doc;
  const body = /<body/i.test(doc) ? doc.slice(doc.search(/<body/i)) : '';
  const problems: string[] = [];
  const clean = stripScripts(page);
  if (final) {
    if (clean.removed.length) problems.push(`removed ${[...new Set(clean.removed)].join(', ')}: scripts never run on these pages; use CSS for interaction`);
    // what the browser had to repair in what the model typed (unclosed or stray tags)
    problems.push(...[...new Set(pageFacts(doc).faults)].map((f) => `HTML the browser repairs: ${f}`));
    if (kit.check) problems.push(...kit.check(doc));
  }
  return { html: clean.html, say, doc, problems, hasBody: VISIBLE.test(body) };
}
