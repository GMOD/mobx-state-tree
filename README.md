# @jbrowse/mobx-state-tree

Fork of [mobx-state-tree](https://mobx-state-tree.js.org) v5.4.2 for [JBrowse 2](https://jbrowse.org).

- **In:** upstream MST code, apart from the APIs removed in 7.0 ([Upgrading to 7.0](#upgrading-to-70)).
- **Out:** the same trees, with the additions and fixes below.
- Each bullet links to the page, ADR or commit that has the detail.
- [CHANGELOG.md](https://github.com/GMOD/mobx-state-tree/blob/main/CHANGELOG.md) lists every release.

## Highlights

- **Lazy loading and plugins:** a model can load on demand from a separate bundle chunk, or from a plugin, after the tree exists ([Lazy loading model types](#lazy-loading-model-types)).
- **Smaller snapshots:** `types.stripDefault` drops a key from the snapshot while it holds the default value.
- **Faster at scale:** against upstream 9.0.5, building types is 8x faster, and updating a 4,000-element array is 4x to 70x faster in the cases measured ([Performance](#performance)).
- **Safer writes:** a refused write leaves the tree untouched.

## Lazy loading model types

`types.union({ members: () => [...] })` calls `members` on every operation, so a type registered after the tree exists is accepted from then on. A bundler can then put each model in a separate chunk that loads when it is first needed.

```ts
import { type IAnyModelType, types } from "@jbrowse/mobx-state-tree"

// The main bundle holds a loader per type, and no model.
const loaders: Record<string, () => Promise<IAnyModelType>> = {
  LinearView: () => import("./LinearView.ts").then(m => m.LinearView),
  CircleView: () => import("./CircleView.ts").then(m => m.CircleView)
}
const loaded = new Map<string, IAnyModelType>()

async function loadType(type: string) {
  const loader = loaders[type]
  if (!loader) {
    throw new Error(`unknown view type "${type}"`)
  }
  if (!loaded.has(type)) {
    loaded.set(type, await loader())
  }
}

const AnyView = types.union({
  name: "AnyView",
  members: () => [...loaded.values()],
  dispatcher: (snapshot: { type: string }) => {
    const model = loaded.get(snapshot.type)
    if (!model) {
      throw new Error(`view type "${snapshot.type}" is not loaded`)
    }
    return model
  }
})

const Session = types
  .model("Session", { views: types.array(AnyView) })
  .actions(self => ({
    addView(snapshot: { type: string; id: string }) {
      self.views.push(snapshot)
    }
  }))

// Load every type the snapshot names, then create the tree.
async function openSession(snapshot: {
  views: { type: string; id: string }[]
}) {
  await Promise.all(snapshot.views.map(view => loadType(view.type)))
  return Session.create(snapshot)
}

const session = await openSession({ views: [{ type: "LinearView", id: "v1" }] })

await loadType("CircleView")
session.addView({ type: "CircleView", id: "v2" })
```

- **Load before you create.** `create`, `applySnapshot` and `push` are synchronous, so each throws on a type that has not loaded. Await the loader for every type a snapshot names first.
- **Give each model a literal `type` prop** that no other member uses, such as `type: types.literal("LinearView")`. The dispatcher and the error messages find the member by it.
- **Import the model only through its loader.** A static import of the model, or a re-export from an index file, puts it back in the main bundle. `import type` is safe.
- **Reuse the array when there are many types.** `members` runs often, so rebuild its array only when a type registers.

JBrowse loads its view and display models this way: [`LazyStateModelElement.ts`](https://github.com/GMOD/jbrowse-components/blob/main/packages/core/src/pluggableElementTypes/LazyStateModelElement.ts) holds the loader, and `pluggableMstType` in [`PluginManager.ts`](https://github.com/GMOD/jbrowse-components/blob/main/packages/core/src/PluginManager.ts) builds the union.

## Added APIs

Details in [docs/added-apis.md](https://github.com/GMOD/mobx-state-tree/blob/main/docs/added-apis.md).

- `types.stripDefault(type, default)`: like `optional`, but the key leaves the snapshot when the value equals the default.
- `types.union({ members: () => [...] })`: membership re-read on every operation, for lazily loaded types.
- `getChildType`, `getUnionSubtypes`, `getDefaultInstanceOrSnapshot`: reflection for editors and inspectors.
- `getWrappedType`, `unwrapType`, `asArrayType`, `asMapType`, `asModelType`: exact-type helpers.
- `types.compose` takes 11 parts, up from 9.

## Error messages

Details in [docs/error-messages.md](https://github.com/GMOD/mobx-state-tree/blob/main/docs/error-messages.md).

- Conversion errors are depth-bound, length-capped and limited to 10 entries.
- A discriminated union reports only the member whose literal `type` matched.

## Behavior changes

Details in [docs/behavior-changes.md](https://github.com/GMOD/mobx-state-tree/blob/main/docs/behavior-changes.md).

- A refused write leaves the tree as it found it.
- A never-read node with a live instance inside it still runs `beforeDestroy` and its disposers.
- Detaching an ancestor of a reference's target invalidates the reference.
- A throwing preprocessor counts as a refusal during union dispatch.
- A flow that yields a non-promise rejects.

## Performance

Details in [docs/performance.md](https://github.com/GMOD/mobx-state-tree/blob/main/docs/performance.md).

Against upstream 9.0.5:

- Building the model types for a large nested config (262 datasets, dozens of settings each) is 8-9x faster.
- At 4,000 elements, replacing every model is 8x or more faster, `push` one at a time ~12x, and reversing strings ~70x.
- A typed write is ~2x faster, and one under an `onSnapshot` listener 1.4x.
- Undoing a large change with `applySnapshot` is ~2x slower, since changed elements are validated again.

Also:

- No-options unions are interned: −34% heap against the fork before that change.
- The `onSnapshot` reaction dies with its last listener.
- The validation-result cache is gone.

## Upgrading to 7.0

These APIs are gone. We found no use of them in JBrowse, its published plugins or Apollo3.

| Removed                                                             | Use instead                                                                                                                                                      |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.lazy`, `extendInstance`                                      | [Lazy loading model types](#lazy-loading-model-types)                                                                                                            |
| `types.resilient`                                                   | check each part with `type.is(snapshot)` in a `try` before creating, and leave out what it refuses. `is` throws when a dispatcher or a `preProcessSnapshot` does |
| `types.custom`                                                      | store the serialized value, and build the object from it in a view                                                                                               |
| `createActionTrackingMiddleware`, `createActionTrackingMiddleware2` | `addMiddleware`                                                                                                                                                  |
| `decorate`                                                          | `addMiddleware` on the instance, checking `call.name` and that `call.context` is the instance, since it also gets the calls on its children                      |
| `recordActions`, `applyAction`                                      | `onAction` to record; `recordPatches` to record and replay                                                                                                       |

Two behaviors changed:

- `snapshotProcessor`'s `postProcessor` receives the snapshot alone, and TypeScript rejects one that declares a second parameter. The second argument was the instance, or `undefined` if its parent had not been read. `getSnapshot` and `destroy` no longer build a node and run its hooks to provide it, so a `postProcessor` can get a snapshot without what `afterCreate` sets.
- With type checking off (the default in production), a union picks the member it picks with type checking on. A value no member accepts still builds as the first member whose required keys and literal props it has, and throws if there is none.

The union change can alter code that only ever ran with type checking off:

| Union, and the value given                                | Before             | 7.0                                                        |
| --------------------------------------------------------- | ------------------ | ---------------------------------------------------------- |
| `union(reference(T), string)`, any string                 | the string         | a reference, which throws when read if no node has that id |
| `union(safeReference(T), string)`, any string             | the string         | a reference, or `undefined` if no node has that id         |
| `union(frozen(), Model)`, a snapshot of `Model`           | a `Model` instance | the plain object                                           |
| `maybe(optional(Model, {}))`, `undefined`                 | `undefined`        | the default                                                |
| a member whose preprocessor changes its argument in place | ran once           | runs once to validate and again to build                   |

Put `Model` ahead of `frozen()`, give a union a `dispatcher` where order cannot separate its members, and return a new object from a preprocessor.

## Upgrading from upstream

Code that worked on upstream can break in these places:

- The peer dependency is `mobx ^7.0.0`; upstream accepts `^6.3.0`.
- Node `>=22` is required.
- `isArrayType`, `isMapType` and `isModelType` no longer narrow. Type errors move to `asArrayType`, `asMapType` and `asModelType` ([ADR 0006](https://github.com/GMOD/mobx-state-tree/blob/main/agent-docs/architecture-decision-records/0006-type-guards-answer-holds-not-is.md)).
- `NonEmptyObject` is removed, so code that imported it must stop.
- A property or action named `toString`, `valueOf`, `constructor` or another `Object.prototype` member throws at definition.
- In production, `union(A, 5)` throws `Invalid value used as weak map key`; upstream built a broken union.
- `union(A, B) === union(A, B)`, so a write to one union's type object shows up in every caller's ([ADR 0005](https://github.com/GMOD/mobx-state-tree/blob/main/agent-docs/architecture-decision-records/0005-a-union-is-a-pure-function-of-its-members.md)).

## Types and build

- Phantom `unique symbol` properties became string-keyed brand interfaces, which fixes tsgo TS4058/TS4023.
- `setDevMode()` toggles dev mode at runtime. `NODE_ENV` is read once at load.
- Dual CJS/ESM build, Vitest instead of Jest, eslint instead of tslint.

## Design records

[agent-docs/architecture-decision-records](https://github.com/GMOD/mobx-state-tree/tree/main/agent-docs/architecture-decision-records) holds the decisions where the obvious change is wrong for a measured reason. Read the matching ADR before touching array reconciliation, union dispatch, type construction or the `isXType` guards.

## Footnote

Written with extensive use of Claude Code.
