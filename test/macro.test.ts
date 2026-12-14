// Automatic macros on hp: repeated shapes become a macro with slots for what varies, and expanding gives the page back.
import { describe, expect, it } from 'vitest';
import { compressMacros, expandMacros, expandMacrosMapped } from '../src/core/macro.js';

const head = '@page portrait\n@title T\n@css\n.a{color:red}\n+ .b{color:blue}\n@end\n';
const rows = [50, 51, 52, 53].map((n, i) => ` .sb <span>Row ${i} $5 cost</span><b>${n}</b><i>${n}0</i>`).join('\n');
const hp = `${head}.doc\n${rows}\n .tag **Acme** · Summary · Nov\n .tag **Acme** · Company · Nov\n .tag **Acme** · Risks · Nov\n`;

describe('automatic macros', () => {
  const z = compressMacros(hp, { minSaving: 1 });

  it('is lossless, character for character', () => {
    expect(z.macros.length).toBeGreaterThan(0);
    expect(expandMacros(z.text)).toBe(hp);
    expect(z.text.length).toBeLessThan(hp.length);
  });

  it('keeps constant text in the macro and never cuts a slot inside a number', () => {
    expect(z.text).toMatch(/@macro tag\n\.tag \*\*Acme\*\* · \$1 · Nov\n@end/);
    expect(z.text).not.toMatch(/\d\$\d/); // 50, 51… stay whole values, not "5" + $1
  });

  it('leaves the header and its CSS alone (even a CSS line starting with +)', () => {
    expect(z.text.startsWith('@page portrait\n@title T\n@css\n.a{color:red}\n+ .b{color:blue}\n@end\n')).toBe(true);
  });

  it('expands nested calls and keeps $ and digits next to slots literal', () => {
    const t = `${head}@inline c <sup>[$1:$2]</sup>\n@macro r\n.r $$9 ${'${1}'}0 {{c $2|$3}}\n@end\n.doc\n +r 7|{{c 1|2}}x|y\n`;
    expect(expandMacros(t)).toBe(`${head}.doc\n .r $9 70 <sup>[<sup>[1:2]</sup>x:y]</sup>\n`);
  });

  it('leaves an unknown call as written, so the renderer can report it', () => {
    expect(expandMacros('section\n +nope a|b\n p {{gone x}}\n')).toBe('section\n +nope a|b\n p {{gone x}}\n');
  });

  it('maps every expanded line to the line it was written on', () => {
    const m = expandMacrosMapped('@macro card\n.c\n h3 $1\n@end\nsection\n +card One\n p after\n');
    expect(m.text).toBe('section\n .c\n  h3 One\n p after\n');
    expect(m.origin).toEqual([5, 6, 6, 7]);
    expect(m.problems).toEqual([]);
  });

  it('refuses a page body it could not give back exactly', () => {
    expect(() => compressMacros('section\n p a {{b}}\n')).toThrow(/already contains "\{\{"/);
    expect(() => compressMacros('section\n +x a\n')).toThrow(/line starting with \+/);
  });
});
