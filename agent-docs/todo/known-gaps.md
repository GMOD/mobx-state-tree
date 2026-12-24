# Known gaps

Each entry is a defect or an improvement that was found, reproduced and left
unfixed. No consumer has reported any of them. Delete an entry when its fix
lands.

A fix in node lifecycle code needs an adversarial review before it lands: the
reference fix in 6.10.1 passed the full suite three times while still dropping
an invalidation watch.

## Wrong behavior in production

- **A replacement that fails leaves the node it was replacing dead.** A property
  assignment or `map.set` over a live complex value kills it before it builds or
  attaches the new one, because both may have the same identifier. When the
  build or an `afterAttach` then throws, the slot holds the dead node until the
  next write. The new node is discarded or handed back.
- **A write is not undone cleanly when a hook takes its parent out of the tree
  before throwing.** `IdentifierCache.splitCache` moves the ids of a detached
  subtree by walking it, which misses a node that is attached but not stored
  yet. Its ids stay in the old root's cache, and an instance handed back has
  none in its own. If the hook destroyed the parent, the instance stays under
  the dead parent and cannot be attached again. Splitting the cache the ids
  were merged into, in place of the current root's, fixed both in a prototype. A `TypeError` from the rollback can also replace the
  write's own error.
- **Removing a map entry whose `safeReference` targets a node in the same entry
  throws `Not a child`** and leaves the entry's identifiers registered, by
  `delete`, `clear`, `replace`, a snapshot without the key or `destroy`. The
  entry is out of the map by the time it dies, and `removeRef` patches it by its
  path from the root.
- **A refused detach clears the `safeReference`s to the node it leaves in
  place.** Detaching from a slot that cannot be empty, such as a
  `types.union(Leaf, Other)` property, throws and keeps the node and its
  identifiers, but only after its references were told it is leaving.
  `ModelType.assertRemovable` refuses first by validating `undefined`, which
  does nothing with type checking off. A node with a `beforeDetach` hook skips
  that check, so it loses them in development too.
- **A reused scalar node keeps its old subpath after a reorder.**
  `SimpleType.reconcile` (`src/core/type/type.ts`) returns the reused node
  without calling `setParent`, so reversing an array of primitives or frozen
  values leaves each node with the index it had before. The tail loop in
  `ArrayType.willChange` re-stamps subpaths on every later splice. The stale
  subpath is visible in liveliness messages only. Calling `setParent` there made
  a stale write to a dead model throw in development.
- **A never-read array or map keeps the first result of a `postProcessor` that
  reads an outside observable.** The container caches its initial snapshot, its
  children's post-processed snapshots included, until something reads it. A
  processed node directly on a model that has been read does recompute.

## Slower than needed

- **A `postProcessor` runs once per processed ancestor on a never-read node.**
  Reading a chain of nested processed nodes from the top down after serializing
  it is quadratic: 5,151 runs at 100 levels. Having an unbuilt parent read a
  processed child's memoized `snapshot` brought that to 201, but that snapshot
  is frozen in development, so a parent's `postProcessor` that edits its child's
  snapshot in place threw.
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
