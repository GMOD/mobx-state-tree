# Performance choices

The workload that drives these is JBrowse: hundreds of config-schema types built at startup, large arrays loaded through `applySnapshot`, and one typed write per frame while a view scrolls.

- Numbers come from the harnesses in `scripts/`. `agent-docs/reference/benchmarking.md` explains how to run them and why one invocation resolves nothing under ~1.1x.
- Each decision has an ADR with the measurement and what was tried and rejected.

## Biggest wins

These operations cost O(n) per element or per write upstream and no longer do here, so the ratio keeps growing with n. Fork 7.0.1 against upstream 9.0.5, arrays of small models already read once:

| Operation                                      | upstream, n=1,000 | fork, n=1,000 | upstream, n=4,000 | fork, n=4,000 | Faster at n=4,000 |
| ---------------------------------------------- | ----------------- | ------------- | ----------------- | ------------- | ----------------- |
| Reverse n strings via `applySnapshot`          | 72 ms             | 2.2 ms        | 885 ms            | 5.6 ms        | 120-160x          |
| Replace all n models, every id new             | 171 ms            | 21 ms         | 1,534 ms          | 127 ms        | 11-12x            |
| Replace all n models that have no identifier   | 82 ms             | 27 ms         | 1,299 ms          | 112 ms        | 11-12x            |
| `push` n models, one at a time                 | 119 ms            | 25 ms         | 842 ms            | 101 ms        | 8-15x             |
| `pop` n models, one at a time                  | 74 ms             | 51 ms         | 690 ms            | 105 ms        | 7-8x              |
| Assign one element of an array of n, 100 times | 26 ms             | 9.7 ms        | 52 ms             | 6.5 ms        | 7-8x              |

- At n=16,000, `push` took 13.7 s against 0.16 s, `pop` 16.7 s against 0.55 s, and the 100 assignments were 50-60x faster.
- Creating 2,000 elements of a union with 200 members told apart by a literal `type` is about 4x faster. Creating models with an identifier is about 2x faster at both sizes.
- The times are medians of 5 rounds from one invocation, in production mode, and the last column is the range over two. The machine was busy (load average 30-45 on 20 cores), so trust the growth and the order of magnitude, not the digits.
- Reproduce with `scripts/ab-scaling.mjs <baselineDist> <newDist>`, about a minute.

## Choices

| Area              | Choice                                                                                                                             | Result                                                                                              | ADR                                                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Array reconcile   | Index old nodes by identifier; build a fresh result array with a claimed bitmap                                                    | Full replacement is O(n), 10x at n=1000. A 2,000-string reverse is 35x faster.                      | [0001](../agent-docs/architecture-decision-records/0001-keyed-array-reconcile-and-no-validation-cache.md)                                                                                   |
| Validation cache  | Deleted. It only helped replacing a populated union array, and served stale results after a snapshot mutated                       | Replacing a populated union array is ~2.6x slower; other costs are in the per-operation table below | 0001                                                                                                                                                                                        |
| mobx access       | Read a model's property observables once per operation, not once per property                                                      | `onSnapshot(root)` 2x, `autorun(getSnapshot(view))` 2.5x faster                                     | [0002](../agent-docs/architecture-decision-records/0002-mobx-proxy-traps-and-per-property-lookups.md)                                                                                       |
| Type construction | Charge per use, not per type: phantom fields are `declare`d, name and flags fold on first read, unset fields live on the prototype | ~2.4x faster for 262 config schemas                                                                 | [0003](../agent-docs/architecture-decision-records/0003-type-construction-is-per-type-work.md), [0004](../agent-docs/architecture-decision-records/0004-a-type-object-is-its-field-list.md) |
| Unions            | A union with no options is interned on its member tuple                                                                            | Retained heap −34%, reachable type objects −46%                                                     | [0005](../agent-docs/architecture-decision-records/0005-a-union-is-a-pure-function-of-its-members.md)                                                                                       |
| Instance creation | The root snapshot computes lazily, not eagerly at `create()`                                                                       | Removed ~42% of `create()` time on a wide session                                                   | -                                                                                                                                                                                           |
| `stripDefault`    | Compare snapshots by walking, with a size short-circuit, not by stringifying                                                       | Hot path for every JBrowse config schema                                                            | -                                                                                                                                                                                           |
| Actions           | Build each action's mobx wrapper once, not per call                                                                                | -                                                                                                   | -                                                                                                                                                                                           |
| `detach`          | Move only the detached subtree's nodes between identifier caches, not scan every identifier in the tree                            | Detaching 600 of 3,600 nodes: 4.5 s to 34 ms (upstream 9.0.0: 52 ms)                                | -                                                                                                                                                                                           |
| Snapshot identity | A node's first snapshot read after instantiation returns the initial snapshot object when its entries are unchanged                | A snapshot taken before a read still matches by identity, so undo skips it                          | -                                                                                                                                                                                           |

## Choices that measured neutral

- Batching MST's per-getter `makeObservable` into one call was rejected: the cost is mobx's per-computed work.
- Hoisting `flags` to the prototype saved 0.6% heap and no time, so it was reverted ([ADR 0004](../agent-docs/architecture-decision-records/0004-a-type-object-is-its-field-list.md)).
- Compiling with `useDefineForClassFields: false` (upstream #2309) measured inside the noise of a null control. The build targets `esnext`, so classes already emit native fields.

## Per-operation costs against upstream 9.0.0

Fork 6.10.0 against upstream `mobx-state-tree` 9.0.0 (the published `dist/mobx-state-tree.module.js`), production mode, alternating rounds, medians. The machine was loaded (load average 8-15), so read ratios under ~1.1x as ties.

The editor rows (drag, replace, `detach`, move, undo) were re-measured in December 2026 on a quieter machine (load average 2-4 on 20 cores), with the reconcile change described below the table.

| Scenario                                         | upstream 9.0.0 | fork 6.10.0 | Ratio           |
| ------------------------------------------------ | -------------- | ----------- | --------------- |
| `onSnapshot(root)` per write (`ab-value-churn`)  | 65 µs          | 27 µs       | 2.4x faster     |
| `autorun(getSnapshot(view))` per write           | 91 µs          | 28 µs       | 3.2x faster     |
| Bare typed write                                 | 6.8 µs         | 3.8 µs      | 1.8x faster     |
| Drag 600 elements x10, `getSnapshot` each step   | 164 ms         | 92 ms       | 1.8x faster     |
| Reverse-replace 600 elements via `applySnapshot` | 201 ms         | 112 ms      | 1.8x faster     |
| `detach` 600 of 3,600 nodes                      | 25 ms          | 36 ms       | 1.4x **slower** |
| Drag 600 elements x10, no snapshot reads         | 24 ms          | 20 ms       | 1.2x faster     |
| Move one page of 100 via `applySnapshot`         | 1.45 ms        | 1.5 ms      | tie             |
| Undo to a snapshot, 600 changed elements         | 29 ms          | 61 ms       | 2.1x **slower** |

- These are fixed-size workloads. [Biggest wins](#biggest-wins) has the operations whose gap grows with size.
- Reproduce the editor rows with `scripts/ab-editor.mjs <baselineDist> <newDist>` and the first three with `scripts/ab-value-churn.mjs`.
- The baseline directory holds upstream's `mobx-state-tree.module.js` copied to `mobx-state-tree.mjs`.
- The undo row comes from validating the changed elements again: the validation cache is gone (ADR 0001). Only undo/redo and session loads reach it.
- Moving a page took 4x as long before December 2026. An optional array now skips validating an element that is already its child's current snapshot, and `areSame` compares a plain model's id before validating.
