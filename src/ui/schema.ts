// Widget input schemas: the part of zod's API our widgets use (string, number, boolean, null, object, array, union,
// tuple, optional, nullable) and the JSON Schema zod writes for it, byte for byte. It only describes data: there is no
// parse function and nothing here builds or runs code. Values are checked against the JSON Schema by validate.ts.

export type Json = Record<string, unknown>;

type Node =
  | { kind: 'string' | 'number' | 'boolean' | 'null' }
  | { kind: 'object'; shape: Record<string, Schema<unknown, boolean>> }
  | { kind: 'array'; item: Schema<unknown, boolean> }
  | { kind: 'tuple'; items: Array<Schema<unknown, boolean>> }
  | { kind: 'union'; options: Array<Schema<unknown, boolean>> }
  | { kind: 'nullable'; inner: Schema<unknown, boolean> }
  /** A child widget: written as $ref to the component's entry in $defs. */
  | { kind: 'ref'; name: string };

/** A schema for values of type T; O marks an optional object property. */
export class Schema<T, O extends boolean = false> {
  declare readonly _type: T;
  constructor(readonly node: Node, readonly isOptional: O) {}
  optional(): Schema<T | undefined, true> {
    return new Schema<T | undefined, true>(this.node, true);
  }
  nullable(): Schema<T | null, O> {
    return new Schema<T | null, O>({ kind: 'nullable', inner: this }, this.isOptional);
  }
  /** The JSON Schema fragment, as zod v4's toJSONSchema writes it. */
  toJSON(): Json {
    return toJSON(this.node);
  }
}

export type Infer<S> = S extends Schema<infer T, boolean> ? T : never;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type Shape = Record<string, Schema<any, boolean>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends Schema<any, true> ? K : never }[keyof S];
export type InferObject<S extends Shape> = Simplify<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> }
>;
export type ObjectSchema<S extends Shape = Shape> = Schema<InferObject<S>, false> & { readonly node: { kind: 'object'; shape: S } };

const scalar = (t: Node): Json | undefined => {
  if (t.kind === 'string' || t.kind === 'number' || t.kind === 'boolean' || t.kind === 'null') return { type: t.kind };
  if (t.kind === 'nullable') {
    const inner = scalar(t.inner.node);
    if (inner && typeof inner.type === 'string') return { type: [inner.type, 'null'] };
  }
  return undefined;
};

function toJSON(n: Node): Json {
  switch (n.kind) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
      return { type: n.kind };
    case 'ref':
      return { $ref: `#/$defs/${n.name}` };
    case 'array':
      return { type: 'array', items: n.item.toJSON() };
    case 'tuple':
      return { type: 'array', prefixItems: n.items.map((s) => s.toJSON()), items: false, minItems: n.items.length, maxItems: n.items.length };
    case 'nullable': {
      const s = scalar(n);
      return s ?? { anyOf: [n.inner.toJSON(), { type: 'null' }] };
    }
    case 'union': {
      // zod writes a union of plain scalar types as one type list, anything else as anyOf
      const types = n.options.map((o) => scalar(o.node));
      if (types.every((t) => t && typeof t.type === 'string')) return { type: types.map((t) => t!.type) };
      return { anyOf: n.options.map((o) => o.toJSON()) };
    }
    case 'object': {
      const required = Object.entries(n.shape).filter(([, s]) => !s.isOptional).map(([k]) => k);
      return {
        type: 'object',
        properties: Object.fromEntries(Object.entries(n.shape).map(([k, s]) => [k, s.toJSON()])),
        ...(required.length ? { required } : {}),
        additionalProperties: false,
      };
    }
  }
}

type TupleOut<T extends Array<Schema<any, boolean>>> = { [K in keyof T]: Infer<T[K]> };

/** The builder, named z so widget definitions read as they did with zod. */
export const z = {
  string: () => new Schema<string>({ kind: 'string' }, false),
  number: () => new Schema<number>({ kind: 'number' }, false),
  boolean: () => new Schema<boolean>({ kind: 'boolean' }, false),
  null: () => new Schema<null>({ kind: 'null' }, false),
  object: <S extends Shape>(shape: S) => new Schema<InferObject<S>>({ kind: 'object', shape }, false) as ObjectSchema<S>,
  array: <T>(item: Schema<T, boolean>) => new Schema<T[]>({ kind: 'array', item }, false),
  tuple: <T extends [Schema<any, boolean>, ...Array<Schema<any, boolean>>]>(items: T) =>
    new Schema<TupleOut<T>>({ kind: 'tuple', items }, false),
  union: <T extends [Schema<any, boolean>, ...Array<Schema<any, boolean>>]>(options: T) =>
    new Schema<Infer<T[number]>>({ kind: 'union', options }, false),
};
/** Type helpers under the same name, so `z.infer<typeof X>` reads as it did with zod (types only, no runtime value). */
// eslint-disable-next-line @typescript-eslint/no-namespace
export declare namespace z {
  type infer<S> = Infer<S>;
}
