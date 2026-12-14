# src/ui: our own widget layer

hp+ widgets (`Kpis`, `Bars`, `Table`, …) are defined, checked and drawn here. It grew out of OpenUI's component
system, copied from `@openuidev/lang-core` and `@openuidev/react-lang` 1.2.0 (MIT, Copyright (c) 2011-2024 Thesys Inc.;
the licence is in `LICENSE-OpenUI.txt` and must stay with the copied parts). No OpenUI or zod package is used.

| File | What it does | From OpenUI |
|---|---|---|
| `schema.ts` | `z.string()`, `z.object({...})`, `.optional()`, … : describes a widget's inputs and writes the JSON Schema zod wrote | replaces zod (own code) |
| `library.ts` | `defineComponent`, `createLibrary`, `toJSONSchema` | `lang-core/src/library.ts`, cut down |
| `validate.ts` | checks a parsed widget tree against the JSON Schema, in OpenUI's words | `lang-core/src/parser/validation.ts` + the component case of `materialize.ts` |
| `render.tsx` | draws the checked tree with React to static HTML | `react-lang/src/Renderer.tsx` (`renderDeep`), cut down |

What was left out: OpenUI Lang (its parser, expressions and evaluator: hp+ replaced the language), state, queries,
tool and MCP calls, actions, streaming hooks, the prompt generator and telemetry.

**Nothing here builds or runs code from text.** A model's hp+ is parsed by our own code (`src/core/hpplus.ts`), checked by
walking a JSON Schema (`validate.ts`) and drawn by React, which escapes every value. zod, which OpenUI required,
compiled its validators with `new Function` (built from our schema, never from model text); that step is gone.
`npm run build` checks it: the bundled CLI contains no `eval` or `new Function` and renders every example the same
under `node --disallow-code-generation-from-strings`.
