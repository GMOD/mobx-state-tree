# Known gaps

Each entry is a defect or an improvement that was found, reproduced and left
unfixed. No consumer has reported any of them. Delete an entry when its fix
lands.

A fix in node lifecycle code needs an adversarial review before it lands: the
reference fix in 6.10.1 passed the full suite three times while still dropping
an invalidation watch.

## Wrong behavior in production

- **A map `put` or a property assignment keeps a node whose `afterAttach`
  threw.** The write throws and the map or property does not hold the node, but
  the node stays parented and `resolveIdentifier` on the root still finds it,
  in development and production. Arrays roll this back (`2f7ceb64`,
  `967bd4af`); `MapType.willChange` and `ModelType.willChange` need the same
  record-before-attach rollback.
- **The identifier cache keeps a node that left the tree during a failed or
  re-entrant write.** `IdentifierCache.splitCache` moves the ids of the
  detached subtree by walking it. An identified node that was built but not yet
  stored when a hook detached its ancestor stays in the old root's cache, and
  so does a leaf whose `afterAttach` threw. A review confirmed both; neither
  has been probed since the walk landed (`d86682d2`).
- **A child whose construction throws leaves its finished siblings in the
  identifier cache.** With type checking off, `push` of `{ t: { id: "a" }, x }`
  where `x` matches no union member, or has a preprocessor that throws, is
  refused after `t` was registered. A retry with a good `x` then makes every
  reference to `a` throw "Cannot resolve a reference". With type checking on,
  validation refuses the snapshot before anything is built, so JBrowse's main
  thread is not affected.
- **A reused scalar node keeps its old subpath after a reorder.**
  `SimpleType.reconcile` (`src/core/type/type.ts:634`) returns the reused node
  without calling `setParent`, so reversing an array of primitives or frozen
  values leaves each node with the index it had before. The tail
  loop in `ArrayType.willChange` re-stamps subpaths on every later splice,
  which is why that loop also runs for a splice that adds as many as it
  removes. The stale subpath is visible in liveliness messages.

- **A never-read array or map keeps the first result of a `postProcessor` that
  reads an outside observable.** The container caches its initial snapshot, its
  children's post-processed snapshots included, until something reads it. A
  processed node directly on a model that has been read does recompute.

## Slower than needed

- **A `postProcessor` runs once per processed ancestor on a never-read node.**
  Reading a chain of nested processed nodes from the top down after serializing
  it is quadratic: 5,151 runs at 100 levels. Having an unbuilt parent read a
  processed child's memoized `snapshot` brought that to 201.

- **An optional prop validates every changed element on reconcile.**
  `OptionalValue.isValidUpdate` (`src/types/utility-types/optional.ts`) skips
  elements that are already their child's current snapshot, but only in an array
  of identified plain models. Maps, unions and unidentified models still
  validate in full, and a changed element is validated again at each nested
  optional array. Undoing 600 changed elements takes 61 ms against 29 ms on
  upstream 9.0.0 (`scripts/ab-editor.mjs`), whose validation cache ADR 0001
  removed as unsound.
- **A write builds its patch's snapshots before checking for a listener.**
  `didChange` in `model.ts`, `array.ts` and `map.ts` reads
  `change.newValue.snapshot` and passes it to `emitPatch`, which then finds no
  subscriber. Assigning a 5,000-leaf snapshot to a prop spent about 30% of its
  time there. JBrowse always has an `onPatch` listener, so checking for a
  subscriber first would not speed it up.

## Development mode only

- **`deepFreeze` does not descend into arrays** (`src/utils.ts:142`). In
  `types.frozen().create({ a: [{ b: 1 }] })` the inner object stays mutable, as
  in upstream. A fix makes development and consumer tests throw
  wherever code mutates such an object today; production does not freeze.

## Cleanups

- **`reconcileArrayChildren` repeats its orphan and built-node bookkeeping** in
  the `!oldNode` branch and the reorder branch
  (`src/types/complex-types/array.ts:436`). The first branch is the second with
  no old match plus one refusal.
- **`refinement()` reads its subtype's name in the constructor**
  (`src/types/utility-types/refinement.ts:111`). ADR 0003 moved the other
  wrappers to `computeName`. JBrowse builds one unnamed refinement per config
  slot.
- **`getStateTreeNodeSafe` is typed to take a node** but is called with
  arbitrary values; its parameter should be `unknown`.
- **`IType.flags` and `IType.isType` are writable** on the public interface
  (`src/core/type/type.ts:171`) and could be `readonly`.
