import { autorun } from "mobx"
import { expect, test } from "vitest"

import {
  destroy,
  detach,
  getRoot,
  isValidReference,
  resolveIdentifier,
  types,
  unprotect
} from "../../src"
import type { AnyObjectNode } from "../../src/internal"

const Item = types.model("Item", { id: types.identifier, name: "" })
const Store = types.model("Store", {
  items: types.array(Item),
  selected: types.maybe(types.reference(Item))
})

function createStore(ids: string[] = [], selected?: string) {
  const store = Store.create({ items: ids.map(id => ({ id })), selected })
  unprotect(store)
  return store
}

function cachedIds(target: object) {
  const node = (getRoot(target) as { $treenode: AnyObjectNode }).$treenode
  const cache = node.identifierCache as unknown as {
    entries: Map<string, unknown>
  }
  return [...cache.entries.keys()]
}

test("an identifier leaves nothing behind once its node is gone", () => {
  const store = createStore(["kept"])
  for (let i = 0; i < 20; i++) {
    store.items.push({ id: `temporary${i}` })
    store.items.pop()
  }
  expect(cachedIds(store)).toEqual(["kept"])
})

test("an identifier leaves nothing behind when its node is detached", () => {
  const store = createStore(["a", "b"])
  const a = detach(store.items[0]!)
  expect(cachedIds(store)).toEqual(["b"])
  expect(cachedIds(a)).toEqual(["a"])
})

test("a reaction on a missing identifier runs when it arrives, and leaves nothing behind", () => {
  const store = createStore([], "late")
  const seen: boolean[] = []
  const dispose = autorun(() => {
    seen.push(isValidReference(() => store.selected))
  })
  expect(seen).toEqual([false])

  store.items.push({ id: "late" })
  expect(seen).toEqual([false, true])

  destroy(store.items[0]!)
  expect(seen).toEqual([false, true, false])

  dispose()
  expect(cachedIds(store)).toEqual([])
})

test("a reaction on one identifier does not run for another", () => {
  const store = createStore(["a"], "a")
  let runs = 0
  const dispose = autorun(() => {
    void store.selected?.name
    runs++
  })
  store.items.push({ id: "b" })
  expect(runs).toBe(1)
  dispose()
})

test("a reference resolves to the new node when an identifier leaves and returns", () => {
  const store = createStore(["a"], "a")
  const first = store.selected
  expect(first).toBe(store.items[0])

  detach(store.items[0]!)
  store.items.push({ id: "a", name: "second" })
  expect(store.selected).not.toBe(first)
  expect(store.selected).toBe(store.items[0])
  expect(resolveIdentifier(Item, store, "a")).toBe(store.items[0])
})
