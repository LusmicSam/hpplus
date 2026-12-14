// Follow-up edits to an hp+ page, like Claude Code's Edit tool: a reply of "@edit" blocks (exact current lines "-",
// their replacement "+", optional context " ", then "@end") is applied to the page as it stands, instead of the model
// retyping the page. @css blocks outside the edits are added at the end (later styles win). Used by the chat
// (src/chat/reply.ts) and by the CLI's --prev.

/** An edit reply: @edit blocks (like Claude Code's Edit: exact old lines → new lines) instead of a page. */
export const isEditReply = (doc: string) => /^@edit\s*$/m.test(doc);

interface LineEdit {
  /** Reply line of the "@edit" line (1-based, in the written doc). */
  at: number;
  old: string[];
  new: Array<{ text: string; line: number }>;
}

/** The @edit … @end blocks of a reply (only finished ones while it streams), plus @css blocks written outside them. */
function parseEdits(doc: string, final: boolean): { edits: LineEdit[]; css: string[][]; problems: string[] } {
  const lines = doc.split('\n');
  const edits: LineEdit[] = [];
  const css: string[][] = [];
  const problems: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '@css') {
      const e = lines.indexOf('@end', i + 1);
      if (e < 0) break; // still streaming
      css.push(lines.slice(i + 1, e));
      i = e;
      continue;
    }
    if (!/^@edit\s*$/.test(lines[i])) continue;
    const e = lines.findIndex((l, k) => k > i && /^@(end|edit)\s*$/.test(l));
    if (e < 0) {
      if (final) problems.push(`line ${i + 1}: @edit has no @end`);
      break;
    }
    const ed: LineEdit = { at: i + 1, old: [], new: [] };
    for (let k = i + 1; k < e; k++) {
      const l = lines[k];
      if (l.startsWith('-')) ed.old.push(l.slice(1));
      else if (l.startsWith('+')) ed.new.push({ text: l.slice(1), line: k + 1 });
      else if (l.startsWith(' ') && l.trim()) {
        // a context line (diff style): stays as it is
        ed.old.push(l.slice(1));
        ed.new.push({ text: l.slice(1), line: k + 1 });
      }
    }
    edits.push(ed);
    i = lines[e] === '@end' ? e : e - 1;
  }
  return { edits, css, problems };
}

/**
 * Applies a reply's @edit blocks to the current page: each block's "-" lines must appear on the page exactly once
 * (trailing spaces ignored; if not, the same lines with any indentation, then re-indented); they are replaced by its
 * "+" lines. @css blocks outside edits are added at the end (later styles win). Returns the new page, problems, and
 * for each page line the reply line it came from (0 = unchanged from the previous page).
 */
export function applyEdits(prev: string, written: string, final: boolean): { doc: string; problems: string[]; origin: number[] } {
  const { edits, css, problems } = parseEdits(written, final);
  let page = prev.replace(/\n+$/, '').split('\n');
  let origin = page.map(() => 0);
  const ind = (l: string) => l.length - l.trimStart().length;
  for (const ed of edits) {
    if (!ed.old.length) {
      problems.push(`line ${ed.at}: @edit has no "-" lines: copy the line(s) to change, or the line next to where new lines go`);
      continue;
    }
    const find = (eq: (a: string, b: string) => boolean) => {
      const hits: number[] = [];
      for (let p = 0; p + ed.old.length <= page.length; p++) if (ed.old.every((o, k) => eq(page[p + k], o))) hits.push(p);
      return hits;
    };
    let hits = find((a, b) => a.trimEnd() === b.trimEnd());
    let shift = 0;
    if (!hits.length) {
      hits = find((a, b) => a.trim() === b.trim());
      if (hits.length === 1) shift = ind(page[hits[0]]) - ind(ed.old[0]);
    }
    if (hits.length !== 1) {
      problems.push(
        hits.length
          ? `line ${ed.at}: the "-" lines of this @edit appear ${hits.length} times on the page; add a line around them so they appear once`
          : `line ${ed.at}: the "-" lines of this @edit are not on the page as written ("${ed.old[0].trim().slice(0, 50)}"); copy them exactly from the current page`,
      );
      continue;
    }
    const p = hits[0];
    const repl = ed.new.map((n) => (shift > 0 ? ' '.repeat(shift) + n.text : shift < 0 ? n.text.slice(Math.min(-shift, ind(n.text))) : n.text));
    page = [...page.slice(0, p), ...repl, ...page.slice(p + ed.old.length)];
    origin = [...origin.slice(0, p), ...ed.new.map((n) => n.line), ...origin.slice(p + ed.old.length)];
  }
  for (const block of css) {
    page.push('@css', ...block, '@end');
    origin.push(0, ...block.map(() => 0), 0);
  }
  return { doc: page.join('\n'), problems, origin };
}

/** True once the document has a line outside its header blocks (@css, @macro) and directives. */
export function hasBody(doc: string): boolean {
  let open = false;
  for (const l of doc.split('\n')) {
    if (l === '@css' || l.startsWith('@macro ')) open = true;
    else if (l === '@end') open = false;
    else if (!open && l.trim() && !l.startsWith('@')) return true;
  }
  return false;
}
