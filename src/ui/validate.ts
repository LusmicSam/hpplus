// Adapted from OpenUI (@openuidev/lang-core 1.2.0, src/parser/validation.ts and the component case of
// src/parser/materialize.ts): MIT, Copyright (c) 2011-2024 Thesys Inc., see LICENSE-OpenUI.txt.
// Changed: works on a parsed hp+ tree (named props) instead of OpenUI Lang's AST, so runtime expressions, queries,
// built-ins and excess positional arguments are gone; the checks and their wording are OpenUI's.
// Checking walks the JSON Schema with plain code; nothing is compiled.
import type { Json } from './schema.js';

export type ElementNode = { type: 'element'; typeName: string; props: Record<string, unknown>; partial: boolean; statementId?: string };
export const isElementNode = (v: unknown): v is ElementNode => !!v && typeof v === 'object' && (v as ElementNode).type === 'element';

interface ParamDef {
  name: string;
  required: boolean;
  defaultValue?: unknown;
  schema?: unknown;
}
interface Ctx {
  errors: string[];
  /** Component name → its params. */
  cat: Map<string, ParamDef[]>;
  statementId: string;
}

const SCALAR_TYPEOFS: readonly string[] = ['string', 'number', 'boolean'];
const NO_PROPS: Record<string, unknown> = {};
const NO_REQUIRED: readonly string[] = [];
const INVALID: unique symbol = Symbol('invalid');

const jsType = (value: unknown) => (Array.isArray(value) ? 'array' : typeof value);
const refName = (s: Json) => (typeof s['$ref'] === 'string' ? s['$ref'].split('/').pop() : undefined);
const isCompositeSchema = (s: Json) => '$ref' in s || 'anyOf' in s || 'oneOf' in s || 'allOf' in s;

interface ScalarTypeInfo {
  expectedType?: 'string' | 'number' | 'boolean';
  enumValues?: readonly unknown[];
}
function getScalarTypeInfo(s: Json): ScalarTypeInfo {
  if (Array.isArray(s['enum'])) return { enumValues: s['enum'] };
  // a list of types (["number","null"]): OpenUI skips the check here and lets drawing crash on "n/a"; we check the
  // non-null type (null itself is let through by the caller)
  if (Array.isArray(s['type'])) {
    const t = (s['type'] as unknown[]).filter((x) => x !== 'null');
    if (t.length === 1) return getScalarTypeInfo({ ...s, type: t[0] });
  }
  if ('const' in s) return { enumValues: [s['const']] };
  switch (s['type']) {
    case 'string':
      return { expectedType: 'string' };
    case 'number':
    case 'integer':
      return { expectedType: 'number' };
    case 'boolean':
      return { expectedType: 'boolean' };
    default:
      return {};
  }
}
function getSchemaDefaultValue(property: unknown): unknown {
  if (!property || typeof property !== 'object' || Array.isArray(property)) return undefined;
  return (property as { default?: unknown }).default;
}
function getTypeFromSchema(property: unknown): string | undefined {
  if (!property || typeof property !== 'object' || Array.isArray(property)) return undefined;
  const p = property as Json;
  const ref = refName(p);
  if (ref) return ref;
  const leaf = getScalarTypeInfo(p);
  if (leaf.enumValues) return leaf.enumValues.map((v) => JSON.stringify(v)).join('|');
  if (leaf.expectedType) return leaf.expectedType;
  return typeof p.type === 'string' ? p.type : undefined;
}
/** `Header(title*: string, variant: "a"|"b")`: * marks required, positional order kept. */
export function buildParamsSignature(component: string, params: ParamDef[]): string {
  const rendered = params
    .map((p) => {
      const type = getTypeFromSchema(p.schema);
      const marked = p.required ? `${p.name}*` : p.name;
      return type ? `${marked}: ${type}` : marked;
    })
    .join(', ');
  return `${component}(${rendered})`;
}
function checkTypeMismatch(value: unknown, info: ScalarTypeInfo): { expected: string; actual: string } | null {
  const actual = typeof value;
  if (info.enumValues) {
    if (!SCALAR_TYPEOFS.includes(actual)) return null;
    if (info.enumValues.includes(value)) return null;
    return { expected: `one of [${info.enumValues.map((v) => JSON.stringify(v)).join(', ')}]`, actual: JSON.stringify(value) };
  }
  if (info.expectedType && info.expectedType !== actual) return { expected: info.expectedType, actual: jsType(value) };
  return null;
}

type Issue =
  | { code: 'type-mismatch'; expected: string; actual: string }
  | { code: 'missing-required'; signature?: string }
  | { code: 'null-required'; signature?: string };
function push(ctx: Ctx, path: string, issue: Issue) {
  const msg =
    issue.code === 'type-mismatch'
      ? `field "${path}" expects ${issue.expected} but got ${issue.actual}`
      : `${issue.code === 'missing-required' ? 'missing required field' : 'required field'} "${path}"${issue.code === 'null-required' ? ' cannot be null' : ''}${issue.signature ? ` — signature: ${issue.signature}` : ''}`;
  ctx.errors.push(`${ctx.statementId}: ${msg}`);
}
function resolveInvalidValue(required: boolean, defaultValue: unknown): unknown {
  if (defaultValue !== undefined) return defaultValue;
  return required ? INVALID : undefined;
}

function validateElementPosition(element: ElementNode, s: Json, path: string, ctx: Ctx): boolean {
  if (isCompositeSchema(s)) return false;
  if (typeof s['type'] === 'string' || Array.isArray(s['enum']) || 'const' in s) {
    push(ctx, path, { code: 'type-mismatch', expected: typeof s['type'] === 'string' ? s['type'] : 'a literal value', actual: `component "${element.typeName}"` });
    return true;
  }
  return false;
}
const slotRefNames = (s: Json) => ((s['anyOf'] ?? s['oneOf'] ?? [s]) as Json[]).map(refName);
function isOnlyComponentSlot(s: Json, ctx: Ctx): boolean {
  const names = slotRefNames(s);
  return names.length > 0 && names.every((n) => n !== undefined && ctx.cat.has(n));
}
function validateObjectValue(value: unknown, s: Json, path: string, ctx: Ctx): unknown {
  if (typeof value !== 'object' || Array.isArray(value)) {
    push(ctx, path, { code: 'type-mismatch', expected: 'object', actual: jsType(value) });
    return INVALID;
  }
  const obj = value as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  const props = s['properties'] && typeof s['properties'] === 'object' ? (s['properties'] as Record<string, unknown>) : NO_PROPS;
  const required = Array.isArray(s['required']) ? (s['required'] as string[]) : NO_REQUIRED;
  let invalid = false;
  for (const key of required) {
    const present = key in obj;
    if (!present || obj[key] == null) {
      const fallback = getSchemaDefaultValue(props[key]);
      if (fallback !== undefined) {
        (out ??= { ...obj })[key] = fallback;
        continue;
      }
      push(ctx, `${path}/${key}`, { code: present ? 'null-required' : 'missing-required' });
      invalid = true;
    }
  }
  for (const key of Object.keys(props)) {
    if (!(key in obj)) continue;
    const sub = props[key];
    let next = validateSchemaValue(obj[key], sub, `${path}/${key}`, ctx);
    if (next === INVALID) {
      next = resolveInvalidValue(required.includes(key), getSchemaDefaultValue(sub));
      if (next === INVALID) {
        invalid = true;
        continue;
      }
    }
    if (next === obj[key]) continue;
    out ??= { ...obj };
    if (next === undefined) delete out[key];
    else out[key] = next;
  }
  return invalid ? INVALID : (out ?? obj);
}
function validateArrayValue(value: unknown, s: Json, path: string, ctx: Ctx): unknown {
  if (!Array.isArray(value)) {
    push(ctx, path, { code: 'type-mismatch', expected: 'array', actual: jsType(value) });
    return INVALID;
  }
  const items = s['items'];
  if (!items || typeof items !== 'object' || Array.isArray(items)) return value;
  let out: unknown[] | undefined;
  for (let i = 0; i < value.length; i++) {
    const next = validateSchemaValue(value[i], items, `${path}/${i}`, ctx);
    if (next !== value[i] && !out) out = value.slice(0, i);
    if (out && next !== INVALID) out.push(next);
  }
  return out ?? value;
}
function validateLeafValue(value: unknown, s: Json, path: string, ctx: Ctx): boolean {
  const leaf = getScalarTypeInfo(s);
  if (leaf.expectedType == null && leaf.enumValues == null) return false;
  const mismatch = checkTypeMismatch(value, leaf);
  if (mismatch) {
    push(ctx, path, { code: 'type-mismatch', ...mismatch });
    return true;
  }
  return false;
}
/** A value against a JSON Schema fragment: objects and arrays recurse, scalars check type, child widgets position only. */
function validateSchemaValue(value: unknown, schema: unknown, path: string, ctx: Ctx): unknown {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return value;
  const s = schema as Json;
  if (value == null) return value;
  if (isElementNode(value)) return validateElementPosition(value, s, path, ctx) ? INVALID : value;
  if (isCompositeSchema(s)) {
    if (!isOnlyComponentSlot(s, ctx)) return value;
    push(ctx, path, {
      code: 'type-mismatch',
      expected: slotRefNames(s).join(' | '),
      actual: Array.isArray(value) ? 'array' : typeof value === 'object' ? 'plain object' : typeof value,
    });
    return INVALID;
  }
  const type = s['type'];
  if (type === 'object') return validateObjectValue(value, s, path, ctx);
  if (type === 'array') return validateArrayValue(value, s, path, ctx);
  return validateLeafValue(value, s, path, ctx) ? INVALID : value;
}

/** Params per component from the library's JSON Schema (OpenUI's compileParams). */
export function paramsFrom(json: Json): Map<string, ParamDef[]> {
  const cat = new Map<string, ParamDef[]>();
  for (const [name, def] of Object.entries((json.$defs ?? {}) as Record<string, Json>)) {
    const properties = (def.properties ?? {}) as Record<string, unknown>;
    const required = (def.required ?? []) as string[];
    cat.set(name, Object.keys(properties).map((key) => ({ name: key, required: required.includes(key), defaultValue: getSchemaDefaultValue(properties[key]), schema: properties[key] })));
  }
  return cat;
}

/** A param whose schema is text (string, or string|null). */
const isText = (p: ParamDef) => {
  const s = p.schema as Json | undefined;
  return !!s && getScalarTypeInfo(s).expectedType === 'string';
};

/**
 * Checks a widget and its children, depth first in argument order as OpenUI did, and returns the node with checked
 * props. Unlike OpenUI, it keeps what it can (every problem is still reported):
 * - a required text field that is missing, empty or not text is drawn as "" (or the value as text);
 * - a child that fails its own check is left out of its parent's list, so the parent draws the rest;
 * - the widget itself is dropped (null) only when a required non-text input is missing or unusable.
 */
export function checkTree(node: ElementNode, cat: Map<string, ParamDef[]>, errors: string[]): ElementNode | null {
  const ctx: Ctx = { errors, cat, statementId: 'root' };
  // a dropped child leaves no null hole in a list (parents read every item: Timeline crashed on null.from)
  const walk = (v: unknown): unknown =>
    isElementNode(v)
      ? visit(v)
      : Array.isArray(v)
        ? v.flatMap((x) => {
            const r = walk(x);
            if (!(isElementNode(x) && r === null)) return [r];
            if (ctx.errors.length) ctx.errors[ctx.errors.length - 1] += `; that ${x.typeName} was left out, the rest is drawn`;
            return [];
          })
        : v;
  const visit = (el: ElementNode): ElementNode | null => {
    const params = cat.get(el.typeName);
    if (!params) {
      ctx.errors.push(`${ctx.statementId}: Unknown component "${el.typeName}" — not found in catalog or builtins. Available components: ${[...cat.keys()].join(', ')}`);
      return null;
    }
    const props: Record<string, unknown> = {};
    let drop = false;
    for (const param of params) {
      if (!(param.name in el.props)) continue;
      const value = walk(el.props[param.name]);
      props[param.name] = value;
      if (param.schema === undefined) continue;
      let next = validateSchemaValue(value, param.schema, `/${param.name}`, ctx);
      if (next === INVALID) {
        next = resolveInvalidValue(param.required, param.defaultValue);
        if (next === INVALID) drop = true;
        else if (next === undefined) delete props[param.name];
      }
      if (next !== INVALID && next !== undefined) props[param.name] = next;
    }
    const missing = params.filter((p) => p.required && (!(p.name in props) || props[p.name] === null));
    const still = missing.filter((p) => {
      if (p.defaultValue !== undefined) {
        props[p.name] = p.defaultValue;
        return false;
      }
      return true;
    });
    for (const p of still) push(ctx, `/${p.name}`, { code: p.name in props ? 'null-required' : 'missing-required', signature: buildParamsSignature(el.typeName, params) });
    if (still.some((p) => !isText(p)) || drop) return null;
    if (still.length) {
      // missing text is drawn as "" only when the widget has something else to show (an empty bullet is left out)
      const has = (v: unknown) => v != null && v !== '' && !(Array.isArray(v) && !v.length);
      if (!Object.values(props).some(has)) return null;
      for (const p of still) props[p.name] = '';
      for (let i = ctx.errors.length - still.length; i < ctx.errors.length; i++) ctx.errors[i] += '; drawn without it';
    }
    return { ...el, props };
  };
  return visit(node);
}
