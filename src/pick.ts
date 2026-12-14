// The component picker, as library code: one quick, cheap model call (Haiku) sees the library's index (names + one
// line each) and the request, and names the entries the page needs; their "how to write" text then goes into the page
// request, so the page model has what it needs and rarely looks anything up. The model call itself belongs to the
// caller (the chat uses the user's Claude Code login; the CLI prints the prompt for any client):
//   hpplus --pick "<request>"            → {"system", "user"} for the picker call
//   hpplus --picked "<the picker's reply>" → the block to append to the page request
import { catalog, show } from './catalog.js';

export const PICK_SYSTEM = 'You pick parts from a page-building library for a request. Reply with names only, comma-separated, best first. No other words.';
export const PICK_MAX = 8;

/** The picker call's user message: the kit's library index, then the request. */
export function pickPrompt(request: string, kit: string): string {
  const index = catalog(kit).map((e) => `${e.kind === 'component' ? '+' : ''}${e.name}: ${e.about.slice(0, 110)}`).join('\n');
  return `Library:\n${index}\n\nRequest: ${request.slice(0, 2000)}\n\nWhich entries will this page need? At most ${PICK_MAX} names.`;
}

/** The library names in a picker reply (unknown words dropped, + / backticks / stars ignored, at most 8, in order). */
export function pickedNames(reply: string, kit: string): string[] {
  const known = new Map(catalog(kit).map((e) => [e.name.toLowerCase(), e.name]));
  return [...new Set(reply.split(/[,\n]/).map((s) => known.get(s.trim().replace(/^[+`*-]+|[`*.]+$/g, '').trim().toLowerCase())).filter((n): n is string => !!n))].slice(0, PICK_MAX);
}

/** How to write each picked entry (signature, what it is, an example). */
export const pickedDocs = (names: string[], kit: string): string => names.map((n) => show(n, kit)).join('\n\n');
