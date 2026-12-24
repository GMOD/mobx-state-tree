# Performance choices

The workload that drives these is [JBrowse](https://jbrowse.org) (a complex genome browser). It builds hundreds of model types at startup to describe its config, loads large arrays through `applySnapshot`, and makes one typed write per frame while a view scrolls.

"JBrowse-shaped config" below means a deeply nested config with many dataset objects ("tracks"). Each track has its own model type with dozens of optional settings, and nested models for the ways to display it.

- Numbers come from the harnesses in `scripts/`. `agent-docs/reference/benchmarking.md` explains how to run them and why one invocation resolves nothing under ~1.1x.
- Each decision has an ADR with the measurement and what was tried and rejected.

Except in the "Choices" table, every ratio here is fork 7.0.1 against upstream `mobx-state-tree` 9.0.5 in production mode. Times are CPU time, medians of alternating rounds, from a busy machine (load average ~36 on 20 cores). Ratios are the range over two to four invocations.

## Biggest wins

Building the model types for a JBrowse-shaped config with 262 tracks takes 25 ms against 200 ms upstream, 8-9x faster. Both builds use `types.optional` for this, since upstream has no `stripDefault`.

The array operations below cost O(n) per element or per write upstream, so the ratio grows with n. The arrays hold small models and have been read once.

| Operation                                      | upstream, n=1,000 | fork, n=1,000 | upstream, n=4,000 | fork, n=4,000 | Faster at n=4,000 |
| ---------------------------------------------- | ----------------- | ------------- | ----------------- | ------------- | ----------------- |
| Reverse n strings via `applySnapshot`          | 62 ms             | 6.0 ms        | 804 ms            | 12 ms         | 65-77x            |
| Replace all n models that have no identifier   | 88 ms             | 20 ms         | 1,301 ms          | 106 ms        | 12-15x            |
| `push` n models, one at a time                 | 87 ms             | 40 ms         | 627 ms            | 54 ms         | 12-13x            |
| Replace all n models, every id new             | 99 ms             | 30 ms         | 1,163 ms          | 153 ms        | 8-13x             |
| `pop` n models, one at a time                  | 61 ms             | 37 ms         | 528 ms            | 89 ms         | 5-6x              |
| Assign one element of an array of n, 100 times | 15 ms             | 8.9 ms        | 32 ms             | 6.7 ms        | 4.5-5x            |

- At n=16,000, `push` took 13.7 s against 0.16 s and `pop` 16.7 s against 0.55 s, in wall time.
- Creating 2,000 elements of a union with 200 members told apart by a literal `type` is about 4x faster. Creating models with an identifier is about 2x faster at both sizes.

## Choices

Results here compare the fork with itself just before each change, not with upstream.

| Area              | Choice                                                                                                                             | Result                                                                                           | ADR                                                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Array reconcile   | Index old nodes by identifier; build a fresh result array with a claimed bitmap                                                    | Full replacement is O(n), 10x at n=1000. A 2,000-string reverse is 35x faster.                   | [0001](../agent-docs/architecture-decision-records/0001-keyed-array-reconcile-and-no-validation-cache.md)                                                                                   |
| Validation cache  | Deleted. It only helped replacing a populated union array, and served stale results after a snapshot mutated                       | Replacing a populated union array is ~2.6x slower; other costs are in the fixed-size table below | 0001                                                                                                                                                                                        |
| mobx access       | Read a model's property observables once per operation, not once per property                                                      | `onSnapshot(root)` 2x, `autorun(getSnapshot(view))` 2.5x faster                                  | [0002](../agent-docs/architecture-decision-records/0002-mobx-proxy-traps-and-per-property-lookups.md)                                                                                       |
| Type construction | Charge per use, not per type: phantom fields are `declare`d, name and flags fold on first read, unset fields live on the prototype | ~2.4x faster for 262 config schemas                                                              | [0003](../agent-docs/architecture-decision-records/0003-type-construction-is-per-type-work.md), [0004](../agent-docs/architecture-decision-records/0004-a-type-object-is-its-field-list.md) |
| Unions            | A union with no options is interned on its member tuple                                                                            | Retained heap −34%, reachable type objects −46%                                                  | [0005](../agent-docs/architecture-decision-records/0005-a-union-is-a-pure-function-of-its-members.md)                                                                                       |
| Instance creation | The root snapshot computes lazily, not eagerly at `create()`                                                                       | Removed ~42% of `create()` time on a wide session                                                | -                                                                                                                                                                                           |
| `stripDefault`    | Compare snapshots by walking, with a size short-circuit, not by stringifying                                                       | Hot path for every JBrowse config schema                                                         | -                                                                                                                                                                                           |
| Actions           | Build each action's mobx wrapper once, not per call                                                                                | -                                                                                                | -                                                                                                                                                                                           |
| `detach`          | Move only the detached subtree's nodes between identifier caches, not scan every identifier in the tree                            | Detaching 600 of 3,600 nodes: 4.5 s to 34 ms                                                     | -                                                                                                                                                                                           |
| Snapshot identity | A node's first snapshot read after instantiation returns the initial snapshot object when its entries are unchanged                | A snapshot taken before a read still matches by identity, so undo skips it                       | -                                                                                                                                                                                           |

## Choices that measured neutral

- Batching MST's per-getter `makeObservable` into one call was rejected: the cost is mobx's per-computed work.
- Hoisting `flags` to the prototype saved 0.6% heap and no time, so it was reverted ([ADR 0004](../agent-docs/architecture-decision-records/0004-a-type-object-is-its-field-list.md)).
- Compiling with `useDefineForClassFields: false` (upstream #2309) measured inside the noise of a null control. The build targets `esnext`, so classes already emit native fields.

## Fixed-size workloads

| Scenario                                         | upstream | fork      | Ratio                  |
| ------------------------------------------------ | -------- | --------- | ---------------------- |
| Bare typed write                                 | 8.7 µs   | 3.7 µs    | 2.0-2.4x faster        |
| `autorun(getSnapshot(view))` per write           | 38 µs    | 20 µs     | 1.8-2.0x faster        |
| Reverse-replace 600 elements via `applySnapshot` | 578 ms   | 301 ms    | 1.9x faster            |
| Drag 600 elements x10, `getSnapshot` each step   | 408 ms   | 242 ms    | 1.6-1.7x faster        |
| `onSnapshot(root)` per write                     | 47 µs    | 34 µs     | 1.4x faster            |
| Drag 600 elements x10, no snapshot reads         | 69 ms    | 56 ms     | 1.2x faster            |
| Move one page of 100 via `applySnapshot`         | 6.8 ms   | 5.7 ms    | tie                    |
| `detach` 600 of 3,600 nodes                      | 68-94 ms | 74-121 ms | tie to 1.8x **slower** |
| Undo to a snapshot, 600 changed elements         | 81 ms    | 173 ms    | 2.1x **slower**        |

- Reproduce the per-write rows with `scripts/ab-value-churn.mjs`, the others here with `scripts/ab-editor.mjs`, the array table with `scripts/ab-scaling.mjs` and the schemas with `scripts/ab-config-schema.mjs`. Each takes `<baselineDist> <newDist>`; run it under `node --import ./scripts/cpu-clock.mjs` for CPU time.
- The baseline directory holds upstream's `mobx-state-tree.module.js` copied to `mobx-state-tree.mjs`.
- The undo row comes from validating the changed elements again: the validation cache is gone (ADR 0001). Only undo/redo and session loads reach it.
- Moving a page took 4x as long before December 2026. An optional array now skips validating an element that is already its child's current snapshot, and `areSame` compares a plain model's id before validating.
