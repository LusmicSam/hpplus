// hp+ for component trees: encode a tree to lines, decode it back, against a schema written by hand.
import { describe, expect, it } from 'vitest';
import { decode, encode, plain, schemaFrom, type DecodeProblem, type El } from '../src/core/hpplus.js';
import { compressMacros, expandMacros } from '../src/core/macro.js';

const ref = (n: string) => ({ $ref: `#/$defs/${n}` });
const schema = schemaFrom({
  $defs: {
    Page: { properties: { children: { type: 'array', items: { anyOf: [ref('Text'), ref('Form'), ref('Table')] } }, title: { type: 'string' } } },
    Text: { properties: { text: { type: 'string' }, size: { type: 'string' }, tone: { type: 'string' } } },
    Form: { properties: { name: { type: 'string' }, fields: { type: 'array', items: ref('Text') }, submit: ref('Text') } },
    Table: { properties: { cols: { type: 'array', items: ref('Text') }, rows: { type: 'array', items: { type: 'array' } } } },
  },
});
const el = (typeName: string, props: Record<string, unknown>): El => ({ typeName, props });

describe('hp+ encoding', () => {
  const tricky = ['12', 'true', 'null', '[[1]]', '', 'a|b', 'two\nlines', '~', ' lead', 'trail ', '"quoted', '[x]', '{y}', 'back\\slash', 'plain text, with commas'];
  const tree = el('Page', {
    title: 'T',
    children: [
      ...tricky.map((t) => el('Text', { text: t })),
      el('Text', { text: 'skip middle', tone: 'warm' }), // size left out, tone given → "~"
      el('Form', { name: 'f', submit: el('Text', { text: 'Go' }) }), // first slot empty, second present
      el('Table', { cols: [el('Text', { text: 'A' })], rows: [['x', 1, true, '2', 'a|b', null]] }),
    ],
  });
  const text = encode(tree, schema);

  it('reads the schema: value props, component slots and the children they take, data rows', () => {
    expect(schema.Form).toEqual([
      { name: 'name', kind: 'value', type: 'string' },
      { name: 'fields', kind: 'many', of: ['Text'] },
      { name: 'submit', kind: 'one', of: ['Text'] },
    ]);
    expect(schema.Table.map((p) => p.kind)).toEqual(['many', 'rows']);
  });

  it('decodes to the same tree, value types included', () => {
    expect(plain(decode(text, schema))).toEqual(plain(tree));
  });

  it('writes text props as plain text and quotes only what could be misread', () => {
    expect(text).toContain('Text plain text, with commas\n');
    expect(text).toContain('Text 12\n'); // a string prop: no quotes needed for numbers, [[1]], true…
    expect(text).toContain('Text [[1]]\n');
    expect(text).toContain('Text ""\n');
    expect(text).toContain('Text skip middle|~|warm\n');
    expect(text).toMatch(/Form f\n  -\n  Text Go\n/);
    expect(text).toContain(' | x|1|true|"2"|"a|b"|null\n');
  });

  it('accepts Name|args, the form models write when the component argument comes first', () => {
    const a = decode('Page Doc|x\n Text hi\n', schema);
    expect(plain(decode('Page|Doc|x\n Text hi\n', schema))).toEqual(plain(a));
  });

  it('reads text positions as text even when they start with [', () => {
    const t = decode('Page T\n Text [[6]] [[7]]|[x] y|warm\n', schema);
    expect((t.props.children as El[])[0].props).toEqual({ text: '[[6]] [[7]]', size: '[x] y', tone: 'warm' });
  });

  it('reads an empty argument as skipped, like ~', () => {
    expect(plain(decode('Page T\n Text a||warm\n', schema))).toEqual(plain(decode('Page T\n Text a|~|warm\n', schema)));
  });

  it('survives automatic macros', () => {
    const z = compressMacros(text, { minSaving: 1 });
    expect(expandMacros(z.text)).toBe(text);
  });

  it('reports what it cannot place, and refuses what is not a tree', () => {
    const problems: DecodeProblem[] = [];
    decode('Page T|x|extra\n Text a\n | stray|row\n', schema, problems);
    expect(problems.map((p) => p.at)).toEqual([0, 2]);
    expect(problems[0].msg).toContain('Page takes 1 argument(s): title; "x|extra" was left out');
    expect(problems[1].msg).toContain('Page takes no "| …" rows');
    expect(() => decode('Nope x\n', schema)).toThrow(/unknown component Nope/);
    expect(() => decode('Page a\nPage b\n', schema)).toThrow(/expected one root component, found 2/);
    expect(() => encode(el('Nope', {}), schema)).toThrow(/no schema for Nope/);
  });
});
