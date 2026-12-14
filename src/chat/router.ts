// Picks the library entries a request needs before the page turn, so the page model gets those few (not the whole
// library) and rarely has to look anything up: a lookup makes Claude Code deliver the page in one burst at the end
// (measured: 107 text pieces within 11 ms after a tool call), which stops the page building live.
// One quick Haiku call on the user's own login sees the library's index (names + one line each) and the request.
import { PICK_SYSTEM, pickedDocs, pickedNames, pickPrompt } from '../pick.js';
import { runTurn } from './claude.js';

export interface Picked {
  names: string[];
  /** show() of every picked entry, for the page model's prompt. */
  docs: string;
  ms: number;
  costUsd: number | null;
}

export async function pickEntries(message: string, kit: string, bin?: string, signal?: AbortSignal): Promise<Picked> {
  const t0 = Date.now();
  // the prompt, the reply parsing and the docs are library code (src/pick.ts), shared with the CLI's --pick/--picked
  const r = await runTurn({ prompt: pickPrompt(message, kit), system: PICK_SYSTEM, model: 'haiku', signal }, {}, bin);
  const names = pickedNames(r.text, kit);
  return { names, docs: pickedDocs(names, kit), ms: Date.now() - t0, costUsd: r.costUsd };
}

/** The request as the page model gets it: the user's words, then the entries picked for them. */
export function withPicked(message: string, p: Picked): string {
  if (!p.names.length) return message;
  return `${message}\n\n(Library entries picked for this request; for anything else call find_components:\n${p.docs})`;
}
