// Adapted from OpenUI (@openuidev/lang-core 1.2.0, src/library.ts): MIT, Copyright (c) 2011-2024 Thesys Inc.,
// see LICENSE-OpenUI.txt. Changed: a widget's inputs are our own schema (schema.ts) instead of zod; the actions,
// functions, queries, tool calls, component groups, prompt generator and telemetry are gone; toJSONSchema writes
// the same JSON the zod version did.
import type { ReactNode } from 'react';
import { Schema, type Json, type ObjectSchema } from './schema.js';

/** A child widget as its parent's component sees it (props.items[i]). */
export type SubComponentOf<P> = { type: 'element'; typeName: string; props: P; partial: boolean };

/** What every widget's component is called with. */
export interface ComponentRenderProps<P = Record<string, unknown>> {
  props: P;
  /** Draws a child widget, a list of them, or plain text. */
  renderNode: (value: unknown) => ReactNode;
  /** "root" for the top widget of a block, undefined for children (kept from OpenUI). */
  statementId?: string;
}
export type ComponentRenderer<P> = (p: ComponentRenderProps<P>) => ReactNode;

export interface DefinedComponent<S extends ObjectSchema = ObjectSchema> {
  name: string;
  props: S;
  description: string;
  component: ComponentRenderer<S['_type']>;
  /** Use in a parent's schema: `z.array(Child.ref)`. */
  ref: Schema<SubComponentOf<S['_type']>>;
}

/** Define a widget: its name, its inputs, a one-line description for the model, and how it draws. */
export function defineComponent<S extends ObjectSchema>(config: {
  name: string;
  props: S;
  description: string;
  component: ComponentRenderer<S['_type']>;
}): DefinedComponent<S> {
  return { ...config, ref: new Schema<SubComponentOf<S['_type']>>({ kind: 'ref', name: config.name }, false) };
}

export interface Library {
  readonly components: Record<string, DefinedComponent<any>>;
  readonly root?: string;
  /** Every widget's inputs as JSON Schema ($defs by name): what hp+ reads argument order from. */
  toJSONSchema(): Json;
}

export function createLibrary(input: { root?: string; components: Array<DefinedComponent<any>> }): Library {
  const components: Record<string, DefinedComponent<any>> = {};
  for (const comp of input.components) components[comp.name] = comp;
  if (input.root && !components[input.root]) {
    const available = Object.keys(components).join(', ');
    throw new Error(`[createLibrary] Root component "${input.root}" was not found in components. Available components: ${available}`);
  }
  return {
    components,
    root: input.root,
    toJSONSchema() {
      const names = Object.keys(components);
      return {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: Object.fromEntries(names.map((n) => [n, { $ref: `#/$defs/${n}` }])),
        required: names,
        additionalProperties: false,
        $defs: Object.fromEntries(names.map((n) => [n, { ...components[n].props.toJSON(), description: components[n].description }])),
      };
    },
  };
}
