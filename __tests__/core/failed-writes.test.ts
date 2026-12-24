import { afterEach, beforeEach, describe, expect, test } from "vitest"
import {
  addDisposer,
  destroy,
  detach,
  getEnv,
  getParent,
  getRoot,
  getSnapshot,
  getType,
  isAlive,
  resolveIdentifier,
  setLivelinessChecking,
  setTypeChecking,
  types,
  unprotect
} from "../../src/index.ts"

// A write that throws must leave the tree as it found it: no node killed,
// re-parented or registered under an identifier by the attempt.

const Item = types.model("Item", { id: types.identifier, v: 0 })

describe("an array insertion that throws", () => {
  const Store = types.model({ items: types.array(Item) })

  test("leaves a node given twice where it was", () => {
    const store = Store.create({ items: [] })
    unprotect(store)
    const b = Item.create({ id: "b" })

    expect(() => store.items.push(b, b)).toThrow(
      "Tried to assign an object to '/items/1', but it lives already at '/items/0'"
    )

    expect(store.items.length).toBe(0)
    expect(isAlive(b)).toBe(true)
    expect(() => getParent(b)).toThrow()
    store.items.push({ id: "c" })
    detach(store.items[0]!)
    expect(getSnapshot(store.items)).toEqual([])
  })

  test("registers no identifier for the values before the refused one", () => {
    const store = Store.create({ items: [{ id: "a" }] })
    unprotect(store)

    expect(() => store.items.push({ id: "x" }, store.items[0]!)).toThrow(
      "lives already at '/items/0'"
    )

    expect(resolveIdentifier(Item, store, "x")).toBeUndefined()
    store.items.push({ id: "x" })
    expect(resolveIdentifier(Item, store, "x")).toBe(store.items[1])
  })

  test("kills the nodes it built before a later value failed", () => {
    const Strict = types
      .model("Strict", { id: types.identifier })
      .preProcessSnapshot((sn: any) => {
        if (sn.bad) {
          throw new Error("bad snapshot")
        }
        return sn
      })
    const store = types.model({ items: types.array(Strict) }).create()
    unprotect(store)

    expect(() =>
      store.items.push({ id: "y" }, { id: "z", bad: true } as any)
    ).toThrow()

    expect(store.items.length).toBe(0)
    expect(resolveIdentifier(Strict, store, "y")).toBeUndefined()
    store.items.push({ id: "y" })
    expect(resolveIdentifier(Strict, store, "y")).toBe(store.items[0])
  })

  describe("leaves an instance it adopted before a later value failed parentless", () => {
    const Strict = types
      .model("Strict", { id: types.identifier })
      .preProcessSnapshot((sn: any) => {
        if (sn.bad) {
          throw new Error("bad snapshot")
        }
        return sn
      })
    const Other = types.model("Other", { kind: types.literal("other") })
    const Wide = types.model({
      maybes: types.array(types.maybe(Item)),
      unions: types.array(types.union(Item, Other)),
      lates: types.array(types.late(() => Item)),
      items: types.array(Item),
      stricts: types.array(Strict)
    })

    function expectUntouched(store: typeof Wide.Type, root: typeof Item.Type) {
      expect(() => getParent(root)).toThrow()
      expect(resolveIdentifier(Item, store, "r")).toBeUndefined()
      store.items.push(root)
      expect(resolveIdentifier(Item, store, "r")).toBe(root)
    }

    test.each(["maybes", "unions", "lates"] as const)(
      "when %s is given it twice",
      key => {
        const store = Wide.create()
        unprotect(store)
        const root = Item.create({ id: "r" })

        expect(() => store[key].push(root, root)).toThrow("lives already at")

        expect(store[key].length).toBe(0)
        expectUntouched(store, root)
      }
    )

    test("pairing the afterAttach it fired with a beforeDetach", () => {
      const calls: string[] = []
      const Hooked = types
        .model("Hooked", { id: types.identifier })
        .actions(self => ({
          afterAttach() {
            calls.push(`attach ${self.id}`)
          },
          beforeDetach() {
            calls.push(`detach ${self.id}`)
          }
        }))
      const store = types
        .model({ items: types.array(types.maybe(Hooked)) })
        .create()
      unprotect(store)
      const root = Hooked.create({ id: "h" })

      expect(() => store.items.push(root, root)).toThrow("lives already at")

      expect(calls).toEqual(["attach h", "detach h"])
      expect(() => getParent(root)).toThrow()
    })

    test("restoring the environment it had", () => {
      const env = { name: "own" }
      const store = Wide.create()
      unprotect(store)
      const root = Item.create({ id: "r" }, env)

      expect(() => store.maybes.push(root, root)).toThrow()

      expect(getEnv(root)).toBe(env)
    })

    describe("without taking identifiers from the element at the slot it would have had", () => {
      const Child = types.model("Child", { id: types.identifier })
      const Parent = types.model("Parent", {
        id: types.identifier,
        kids: types.array(Child)
      })
      const Tree = types.model({
        items: types.array(Parent),
        ref: types.maybe(types.reference(Child)),
        safe: types.safeReference(Child)
      })

      test.each([
        ["unshift", (s: any, r: any, o: any) => s.items.unshift(r, o)],
        ["splice", (s: any, r: any, o: any) => s.items.splice(0, 1, r, o)],
        ["assignment", (s: any, r: any, o: any) => (s.items = [r, o])]
      ])("by %s", (_, write) => {
        const store = Tree.create({
          items: [{ id: "a", kids: [{ id: "k" }] }],
          ref: "k",
          safe: "k"
        })
        const other = Tree.create({ items: [{ id: "o" }] })
        unprotect(store)
        const root = Parent.create({ id: "r" })

        expect(() => write(store, root, other.items[0])).toThrow(
          "lives already at"
        )

        const k = store.items[0]!.kids[0]
        expect(resolveIdentifier(Child, store, "k")).toBe(k)
        expect(store.ref).toBe(k)
        expect(store.safe).toBe(k)
        expect(() => getParent(root)).toThrow()
      })
    })

    test("but not one a hook moved into another tree meanwhile", () => {
      const elsewhere = types
        .model({ items: types.array(Item) })
        .create({ items: [{ id: "e" }] })
      unprotect(elsewhere)
      const root = Item.create({ id: "r" })
      const Mover = types
        .model("Mover", { id: types.identifier, mover: true })
        .actions(() => ({
          afterAttach() {
            detach(root)
            elsewhere.items.push(root)
          }
        }))
      const store = types
        .model({ items: types.array(types.union(Mover, Item)) })
        .create()
      unprotect(store)
      const mover = Mover.create({ id: "m" })

      expect(() => store.items.push(root, mover, elsewhere.items[0]!)).toThrow(
        "lives already at"
      )

      expect(getParent(root)).toBe(elsewhere.items)
      expect(resolveIdentifier(Item, elsewhere, "r")).toBe(root)
    })

    test("but not one a hook put back into this array meanwhile", () => {
      const other = types
        .model({ items: types.array(Item) })
        .create({ items: [{ id: "o" }] })
      const root = Item.create({ id: "r" })
      const Mover = types
        .model("Mover", { id: types.identifier, mover: true })
        .actions(self => ({
          afterAttach() {
            const items = getParent<any>(self)
            detach(root)
            items.push(root)
          }
        }))
      const store = types
        .model({ items: types.array(types.union(Mover, Item)) })
        .create()
      unprotect(store)
      const mover = Mover.create({ id: "m" })

      expect(() => store.items.push(root, mover, other.items[0]!)).toThrow(
        "lives already at"
      )

      expect(store.items.slice()).toEqual([root])
      expect(getParent(root)).toBe(store.items)
      expect(resolveIdentifier(Item, store, "r")).toBe(root)
    })

    test("when a node from another tree follows it", () => {
      const store = Wide.create()
      const other = Wide.create({ items: [{ id: "o" }] })
      unprotect(store)
      const root = Item.create({ id: "r" })

      expect(() => store.items.push(root, other.items[0]!)).toThrow(
        "lives already at '/items/0'"
      )

      expect(store.items.length).toBe(0)
      expectUntouched(store, root)
    })

    test("when a snapshot whose preprocessor throws follows it", () => {
      const store = Wide.create()
      unprotect(store)
      const root = Strict.create({ id: "r" })

      expect(() =>
        store.stricts.push(root, { id: "z", bad: true } as any)
      ).toThrow("bad snapshot")

      expect(store.stricts.length).toBe(0)
      expect(() => getParent(root)).toThrow()
      expect(resolveIdentifier(Strict, store, "r")).toBeUndefined()
      store.stricts.push(root)
      expect(resolveIdentifier(Strict, store, "r")).toBe(root)
    })
  })
})

describe("an identified map write under the wrong key", () => {
  const Store = types.model({ map: types.map(Item) })

  test("registers no identifier when it adds a snapshot", () => {
    const store = Store.create()
    unprotect(store)

    expect(() => store.map.set("k", { id: "c" })).toThrow(
      "Trying to store key 'c', but expected: 'k'"
    )

    expect(store.map.size).toBe(0)
    expect(resolveIdentifier(Item, store, "c")).toBeUndefined()
    store.map.put({ id: "c" })
    expect(resolveIdentifier(Item, store, "c")).toBe(store.map.get("c"))
  })

  test("leaves the replaced node and the given instance alone", () => {
    const store = Store.create({ map: { a: { id: "a" }, b: { id: "b" } } })
    unprotect(store)
    const oldB = store.map.get("b")!
    const c = Item.create({ id: "c" })

    expect(() => store.map.set("b", c)).toThrow(
      "Trying to store key 'c', but expected: 'b'"
    )

    expect(isAlive(oldB)).toBe(true)
    expect(store.map.get("b")).toBe(oldB)
    expect(() => getParent(c)).toThrow()
    expect(getSnapshot(store)).toEqual({
      map: { a: { id: "a", v: 0 }, b: { id: "b", v: 0 } }
    })
  })

  test("leaves the replaced node alone when given a snapshot", () => {
    const store = Store.create({ map: { b: { id: "b" } } })
    unprotect(store)
    const oldB = store.map.get("b")!

    expect(() => store.map.set("b", { id: "c" })).toThrow(
      "Trying to store key 'c', but expected: 'b'"
    )

    expect(isAlive(oldB)).toBe(true)
    expect(store.map.get("b")).toBe(oldB)
    expect(resolveIdentifier(Item, store, "b")).toBe(oldB)
    expect(getSnapshot(store)).toEqual({ map: { b: { id: "b", v: 0 } } })
  })

  test("still lets a preprocessor rewrite the identifier a snapshot shows", () => {
    const Renamed = types
      .model("Renamed", { id: types.identifier, v: 0 })
      .preProcessSnapshot((sn: any) => ({ ...sn, id: sn.id.toLowerCase() }))
    const store = types
      .model({ map: types.map(Renamed) })
      .create({ map: { b: { id: "b" } } })
    unprotect(store)

    store.map.set("b", { id: "B", v: 2 })

    expect(getSnapshot(store.map)).toEqual({ b: { id: "b", v: 2 } })
  })

  test("accepts a union member that has no identifier", () => {
    const Bare = types.model("Bare", { kind: types.literal("bare") })
    const Mixed = types.model({ map: types.map(types.union(Item, Bare)) })
    const store = Mixed.create({ map: { k: { kind: "bare" } } })
    unprotect(store)

    store.map.set("j", { kind: "bare" })

    expect(getSnapshot(store.map)).toEqual({
      k: { kind: "bare" },
      j: { kind: "bare" }
    })
  })
})

test("assigning a node that lives elsewhere refuses before killing the current one", () => {
  const Entry = types.model("Entry", { v: 0 })
  const Store = types.model({ items: types.array(Entry), selected: Entry })
  const store = Store.create({ items: [{ v: 1 }], selected: { v: 5 } })
  unprotect(store)
  const selected = store.selected

  expect(() => {
    store.selected = store.items[0]!
  }).toThrow("but it lives already at '/items/0'")

  expect(isAlive(selected)).toBe(true)
  expect(store.selected).toBe(selected)
  expect(getSnapshot(store)).toEqual({ items: [{ v: 1 }], selected: { v: 5 } })
})

test("a detach refused by protection leaves identifiers and safe references alone", () => {
  const Store = types.model({
    items: types.array(Item),
    safe: types.safeReference(Item)
  })
  const store = Store.create({ items: [{ id: "x" }], safe: "x" })

  expect(() => detach(store.items[0]!)).toThrow("Cannot modify")

  expect(resolveIdentifier(Item, store, "x")).toBe(store.items[0])
  expect(store.safe).toBe(store.items[0])
  expect(getSnapshot(store)).toEqual({ items: [{ id: "x", v: 0 }], safe: "x" })
  destroy(store)
})

test("an array that adopts nothing still takes the same instance twice", () => {
  const Store = types.model({
    items: types.array(Item),
    refs: types.array(types.reference(Item)),
    frozen: types.array(types.frozen())
  })
  const store = Store.create({ items: [{ id: "a" }] })
  unprotect(store)
  const root = Item.create({ id: "r" })

  store.refs.push(root, root)

  expect(getSnapshot(store.refs)).toEqual(["r", "r"])
  if (process.env.NODE_ENV === "production") {
    store.frozen.push(root, root)
    expect(store.frozen.length).toBe(2)
  }
})

test("a beforeDetach hook can still unprotect the tree it leaves", () => {
  const Hooked = types
    .model("Hooked", { id: types.identifier })
    .actions(self => ({
      beforeDetach() {
        unprotect(getRoot(self))
      }
    }))
  const store = types.model({ items: types.array(Hooked) }).create({
    items: [{ id: "h" }]
  })
  const item = store.items[0]!

  detach(item)

  expect(store.items.length).toBe(0)
  expect(isAlive(item)).toBe(true)
})

describe("an array write that throws while attaching or rolling back", () => {
  test("still invalidates a safeReference into an orphan whose beforeDetach threw", () => {
    const Leaf = types.model("Leaf", { id: types.identifier })
    const Hooked = types
      .model("Hooked", { id: types.identifier, leaf: Leaf })
      .actions(self => ({
        afterAttach() {
          getRoot<any>(self).sel = self.leaf
        },
        beforeDetach() {
          throw new Error("boom")
        }
      }))
    const store = types
      .model({
        xs: types.array(types.union(Hooked, types.string)),
        sel: types.safeReference(Leaf)
      })
      .create({ xs: [] })
    unprotect(store)
    const h = Hooked.create({ id: "h", leaf: { id: "l" } })

    expect(() => store.xs.push(h, 5 as any)).toThrow()
    expect(store.sel).toBeUndefined()
  })

  test("keeps the environment of an orphan that failed before attaching", () => {
    const Node: any = types.model("Node", {
      id: types.identifier,
      kids: types.array(types.late((): any => Node))
    })
    const root = Node.create({ id: "r", kids: [{ id: "k" }] }, { e: 1 })
    unprotect(root)

    expect(() => root.kids.push(root)).toThrow()
    expect(getEnv(root)).toEqual({ e: 1 })
  })

  test("detaches an orphan whose afterAttach threw", () => {
    const Hooked = types
      .model("Hooked", { id: types.identifier })
      .actions(() => ({
        afterAttach() {
          throw new Error("boom")
        }
      }))
    const store = types.model({ xs: types.array(Hooked) }).create({ xs: [] })
    unprotect(store)
    const h = Hooked.create({ id: "h" })

    expect(() => store.xs.push(h)).toThrow("boom")
    expect(store.xs.length).toBe(0)
    expect(isAlive(h)).toBe(true)
    expect(getRoot(h)).toBe(h)
    expect(resolveIdentifier(Hooked, store, "h")).toBeUndefined()
  })

  test("detaches an orphan whose beforeDetach throws", () => {
    const Hooked = types
      .model("Hooked", { id: types.identifier })
      .actions(() => ({
        beforeDetach() {
          throw new Error("boom")
        }
      }))
    const store = types
      .model({ xs: types.array(types.union(Hooked, types.string)) })
      .create({ xs: [] })
    unprotect(store)
    const h = Hooked.create({ id: "h" })

    expect(() => store.xs.push(h, h)).toThrow("already")
    expect(store.xs.length).toBe(0)
    expect(getRoot(h)).toBe(h)
    expect(resolveIdentifier(Hooked, store, "h")).toBeUndefined()
  })
})

describe("a write of an instance whose afterAttach throws hands it back", () => {
  const calls: string[] = []
  beforeEach(() => {
    calls.length = 0
  })
  const Leaf = types.model("Leaf", { id: types.identifier })
  const Hooked = types
    .model("Hooked", { id: types.identifier, leaf: Leaf })
    .volatile(() => ({ fail: true }))
    .actions(self => ({
      setFail(fail: boolean) {
        self.fail = fail
      },
      afterAttach() {
        calls.push("attach")
        if (self.fail) {
          throw new Error("boom")
        }
      },
      beforeDetach() {
        calls.push("detach")
      }
    }))
  const Store = types.model({
    map: types.map(Hooked),
    prop: types.maybe(Hooked),
    nested: types.maybe(types.model({ hooked: Hooked, n: 0 }))
  })
  const writes: [string, (store: any, h: any) => void][] = [
    ["map.put", (store, h) => store.map.put(h)],
    ["map.set", (store, h) => store.map.set("h", h)],
    ["a property assignment", (store, h) => (store.prop = h)],
    ["a snapshot that holds it", (store, h) => (store.nested = { hooked: h })]
  ]

  test.each(writes)("from %s", (_name, write) => {
    const env = { name: "own" }
    const store = Store.create({}, env)
    unprotect(store)
    const h = Hooked.create({ id: "h", leaf: { id: "l" } }, env)

    expect(() => write(store, h)).toThrow("boom")

    expect(calls).toEqual(["attach", "detach"])
    expect(getSnapshot(store)).toEqual({
      map: {},
      prop: undefined,
      nested: undefined
    })
    expect(resolveIdentifier(Hooked, store, "h")).toBeUndefined()
    expect(resolveIdentifier(Leaf, store, "l")).toBeUndefined()
    expect(isAlive(h)).toBe(true)
    expect(getRoot(h)).toBe(h)
    expect(getEnv(h)).toBe(env)
    expect(resolveIdentifier(Leaf, h, "l")).toBe(h.leaf)

    h.setFail(false)
    write(store, h)
    expect(getRoot(h)).toBe(store)
    expect(resolveIdentifier(Hooked, store, "h")).toBe(h)
    expect(resolveIdentifier(Leaf, store, "l")).toBe(h.leaf)
  })

  test("but not one its hook stored elsewhere before throwing", () => {
    const store = types
      .model({
        map: types.map(types.late(() => Mover)),
        kept: types.array(types.late(() => Mover))
      })
      .create()
    const Mover: any = types
      .model("Mover", { id: types.identifier })
      .volatile(() => ({ moved: false }))
      .actions(self => ({
        afterAttach() {
          if (!self.moved) {
            self.moved = true
            const root = getRoot<any>(self)
            detach(self)
            root.kept.push(self)
            throw new Error("boom")
          }
        }
      }))
    unprotect(store)
    const mover = Mover.create({ id: "m" })

    expect(() => store.map.put(mover)).toThrow("boom")

    expect(store.map.size).toBe(0)
    expect(store.kept[0]).toBe(mover)
    expect(getParent(mover)).toBe(store.kept)
    expect(resolveIdentifier(Mover, store, "m")).toBe(mover)
  })
})

describe("a snapshot that fails partway through being built", () => {
  beforeEach(() => {
    setTypeChecking(false)
  })
  afterEach(() => {
    setTypeChecking(undefined)
  })

  const Target = types.model("Target", { id: types.identifier })
  const Strict = types
    .model("Strict", { v: 0 })
    .preProcessSnapshot((sn: any) => {
      if (sn?.bad) {
        throw new Error("bad snapshot")
      }
      return sn
    })
  const Entry = types.model("Entry", {
    target: Target,
    more: types.array(Target),
    byId: types.map(Target),
    x: types.optional(Strict, {})
  })
  const Store = types.model({
    items: types.array(Entry),
    map: types.map(Entry),
    prop: types.maybe(Entry),
    ref: types.maybe(types.reference(Target)),
    safe: types.safeReference(Target)
  })
  const entry = (x: any) =>
    ({
      target: { id: "a" },
      more: [{ id: "b" }],
      byId: { c: { id: "c" } },
      x
    }) as any
  const writes: [string, (store: any, value: any) => void][] = [
    ["array push", (store, value) => store.items.push(value)],
    ["map.set", (store, value) => store.map.set("k", value)],
    ["a property assignment", (store, value) => (store.prop = value)]
  ]

  test.each(writes)("by %s registers no identifier", (_name, write) => {
    const store = Store.create()
    unprotect(store)

    expect(() => write(store, entry({ bad: true }))).toThrow("bad snapshot")

    for (const id of ["a", "b", "c"]) {
      expect(resolveIdentifier(Target, store, id)).toBeUndefined()
    }

    write(store, entry({}))
    store.ref = "a" as any
    store.safe = "b" as any
    expect(store.ref!.id).toBe("a")
    expect(store.safe!.id).toBe("b")
    expect(resolveIdentifier(Target, store, "c")!.id).toBe("c")
  })

  test("hands back an instance placed in it, however deep", () => {
    const calls: string[] = []
    const Leaf = types
      .model("Leaf", { id: types.identifier })
      .actions(self => ({
        afterAttach() {
          calls.push(`attach ${self.id}`)
        },
        beforeDetach() {
          calls.push(`detach ${self.id}`)
        },
        beforeDestroy() {
          calls.push(`destroy ${self.id}`)
        }
      }))
    const Branch = types
      .model("Branch", { id: types.identifier, leaf: Leaf })
      .actions(() => ({
        afterCreate() {
          calls.push("branch created")
        }
      }))
    const Tree = types.model({
      items: types.array(
        types.model({
          leaf: Leaf,
          branch: Branch,
          x: types.optional(Strict, {})
        })
      )
    })
    const store = Tree.create()
    unprotect(store)
    const top = Leaf.create({ id: "top" })
    const deep = Leaf.create({ id: "deep" })
    const value = (x: any) =>
      ({ leaf: top, branch: { id: "branch", leaf: deep }, x }) as any

    expect(() => store.items.push(value({ bad: true }))).toThrow("bad snapshot")

    expect([...calls].sort()).toEqual([
      "attach deep",
      "attach top",
      "detach deep",
      "detach top"
    ])
    for (const leaf of [top, deep]) {
      expect(isAlive(leaf)).toBe(true)
      expect(getRoot(leaf)).toBe(leaf)
      expect(resolveIdentifier(Leaf, store, leaf.id)).toBeUndefined()
    }
    expect(resolveIdentifier(Branch, store, "branch")).toBeUndefined()

    store.items.push(value({}))
    expect(store.items[0]!.branch.leaf).toBe(deep)
    expect(resolveIdentifier(Leaf, store, "top")).toBe(top)
  })

  test("hands back an instance when the tree itself fails to build", () => {
    const Root = types.model({ target: Target, x: types.optional(Strict, {}) })
    const target = Target.create({ id: "t" })

    expect(() => Root.create({ target, x: { bad: true } } as any)).toThrow(
      "bad snapshot"
    )

    expect(getRoot(target)).toBe(target)
    expect(Root.create({ target }).target).toBe(target)
  })

  test("discards its children when its own identifier is refused", () => {
    const Parent = types.model("Parent", {
      id: types.identifier,
      kids: types.array(Target)
    })
    const store = types.model({ items: types.array(Parent) }).create()
    unprotect(store)

    expect(() =>
      store.items.push({ id: true, kids: [{ id: "k" }] } as any)
    ).toThrow("must be a string or a number")

    expect(resolveIdentifier(Target, store, "k")).toBeUndefined()
  })

  test("hands back an instance inside an earlier value of the same write", () => {
    const Holder = types.model({
      target: Target,
      x: types.optional(Strict, {})
    })
    const store = types.model({ items: types.array(Holder) }).create()
    unprotect(store)
    const target = Target.create({ id: "t" })

    expect(() =>
      store.items.push({ target }, {
        target: { id: "u" },
        x: { bad: true }
      } as any)
    ).toThrow("bad snapshot")

    expect(isAlive(target)).toBe(true)
    expect(getRoot(target)).toBe(target)
    expect(resolveIdentifier(Target, store, "t")).toBeUndefined()
    store.items.push({ target })
    expect(store.items[0]!.target).toBe(target)
  })

  test("survives a hook that reads a sibling before their parent is built", () => {
    setLivelinessChecking("error")
    try {
      const Reader = types
        .model("Reader", { id: types.identifier })
        .volatile(() => ({ read: true }))
        .actions(self => ({
          skip() {
            self.read = false
          },
          afterAttach() {
            if (self.read) {
              resolveIdentifier(Target, getRoot(self), "t")
            }
          }
        }))
      const store = types
        .model({
          items: types.array(types.model({ target: Target, reader: Reader }))
        })
        .create()
      unprotect(store)
      const reader = Reader.create({ id: "r" })

      let error: any
      try {
        store.items.push({ target: { id: "t" }, reader })
      } catch (e) {
        error = e
      }
      expect(String(error)).not.toContain("no longer part of a state tree")
      expect(error).toBeDefined()

      expect(getRoot(reader)).toBe(reader)
      expect(resolveIdentifier(Target, store, "t")).toBeUndefined()
      reader.skip()
      store.items.push({ target: { id: "t" }, reader })
      expect(store.items[0]!.reader).toBe(reader)
    } finally {
      setLivelinessChecking("warn")
    }
  })

  test("stops watching the targets of the references it built", () => {
    const invalidated: unknown[] = []
    const Holder = types.model({
      ref: types.maybe(
        types.reference(Target, {
          onInvalidated(event) {
            invalidated.push(event.invalidId)
            event.removeRef()
          }
        })
      ),
      x: types.optional(Strict, {})
    })
    const store = types
      .model({ targets: types.array(Target), holders: types.array(Holder) })
      .create({ targets: [{ id: "a" }] })
    unprotect(store)
    expect(store.targets[0]!.id).toBe("a")

    expect(() =>
      store.holders.push({ ref: "a", x: { bad: true } } as any)
    ).toThrow("bad snapshot")
    store.targets.clear()

    expect(invalidated).toEqual([])
  })
})

describe("a write that throws", () => {
  const Boom = types
    .model("Boom", { id: types.identifier, boom: types.literal(true) })
    .actions(() => ({
      afterAttach() {
        throw new Error("boom")
      }
    }))
  const boom = (id = "z") => Boom.create({ id, boom: true })

  test("leaves a slot that can be reset", () => {
    const store = types.model({ prop: types.maybe(Boom) }).create()
    unprotect(store)
    expect(() => (store.prop = boom())).toThrow("boom")
    store.prop = undefined
    expect(getSnapshot(store)).toEqual({ prop: undefined })
  })

  test("over a live value leaves a holder that can be written and removed", () => {
    const Box = types.model({
      item: types.maybe(Item),
      prop: types.maybe(types.union(Boom, Item))
    })
    const store = types
      .model({ box: types.maybe(Box) })
      .create({ box: { item: { id: "a" }, prop: { id: "p" } } })
    unprotect(store)
    const box = store.box!
    expect(box.prop!.id).toBe("p")

    expect(() => (box.prop = boom())).toThrow("boom")
    box.prop = { id: "p", v: 1 } as any
    expect(getSnapshot(store).box!.prop).toEqual({ id: "p", v: 1 })

    expect(() => (box.prop = boom("y"))).toThrow("boom")
    store.box = undefined
    expect(isAlive(box)).toBe(false)
    expect(resolveIdentifier(Item, store, "a")).toBeUndefined()
  })

  test("destroys an instance a default function made for it", () => {
    const log: string[] = []
    const Made = types
      .model("Made", { id: types.identifier })
      .actions(self => ({
        afterCreate() {
          addDisposer(self, () => log.push("dispose"))
        }
      }))
    const store = types
      .model({
        items: types.array(
          types.optional(types.union(Made, Boom), () =>
            Made.create({ id: "m" })
          )
        )
      })
      .create()
    unprotect(store)

    expect(() => store.items.push(undefined, boom())).toThrow("boom")

    expect(log).toEqual(["dispose"])
    expect(resolveIdentifier(Made, store, "m")).toBeUndefined()
  })

  test("hands back an instance with the environment it had", () => {
    const Root = types.model({ item: Item, prop: types.maybe(Boom) })
    const item = Item.create({ id: "t" })

    expect(() => Root.create({ item, prop: boom() }, { n: 1 })).toThrow("boom")

    expect(getEnv(item)).toEqual({})
    expect(Root.create({ item }, { n: 1 }).item).toBe(item)
  })

  test("leaves no watcher for a reference it did not store", () => {
    const store = types
      .model({
        items: types.array(Item),
        refs: types.array(
          types.safeReference(Item, { acceptsUndefined: false })
        )
      })
      .create({ items: [{ id: "a" }, { id: "b" }], refs: ["b"] })
    unprotect(store)

    expect(() =>
      store.refs.splice(0, 0, store.items[0]!, true as any)
    ).toThrow()
    destroy(store.items[0]!)

    expect(getSnapshot(store.refs)).toEqual(["b"])
  })

  test("while reordering an array leaves each node at its index", () => {
    const store = types
      .model({ items: types.array(types.union(Item, Boom)) })
      .create({ items: [{ id: "a" }, { id: "b" }] })
    unprotect(store)
    const [a, b] = store.items.slice()

    expect(() => store.items.replace([b!, a!, boom()])).toThrow("boom")
    detach(a!)

    expect(store.items.slice()).toEqual([b])
    expect(getRoot(a!)).toBe(a)
  })

  describe("after moving an element to another union member", () => {
    const A = types.model("A", { id: types.identifier, k: "a" })
    const B = types.model("B", { id: types.identifier, k: "b", item: Item })
    const Store = types.model({
      items: types.array(
        types.union(
          {
            dispatcher: (sn: any) => (sn.boom ? Boom : sn.k === "a" ? A : B)
          },
          A,
          B,
          Boom
        )
      )
    })
    const next = { id: "1", k: "b", item: { id: "t" } } as any

    test("registers no identifier", () => {
      const store = Store.create({ items: [{ id: "1", k: "a" }] } as any)
      unprotect(store)

      expect(() => store.items.replace([next, boom() as any])).toThrow("boom")
      store.items.replace([next])

      expect(resolveIdentifier(Item, store, "t")!.id).toBe("t")
    })

    test("or stores the new node when it succeeds", () => {
      const store = Store.create({ items: [{ id: "1", k: "a" }] } as any)
      unprotect(store)
      expect(getType(store.items[0]!)).toBe(A)

      store.items.replace([next])

      expect(isAlive(store.items[0]!)).toBe(true)
      expect(getSnapshot(store.items)).toEqual([
        { id: "1", k: "b", item: { id: "t", v: 0 } }
      ])
    })
  })

  test("reports its own error, not one from a beforeDestroy", () => {
    const Dying = types
      .model("Dying", { id: types.identifier })
      .actions(() => ({
        beforeDestroy() {
          throw new Error("in destroy")
        }
      }))
    const Reader = types
      .model("Reader", { id: types.identifier, r: types.literal(true) })
      .actions(self => ({
        afterAttach() {
          resolveIdentifier(Dying, getRoot(self), "d")
        }
      }))
    const store = types
      .model({ items: types.array(types.union(Reader, Boom, Dying)) })
      .create()
    unprotect(store)
    const reader = Reader.create({ id: "r", r: true })

    expect(() => store.items.push({ id: "d" }, reader, boom())).toThrow("boom")

    expect(getRoot(reader)).toBe(reader)
    expect(resolveIdentifier(Dying, store, "d")).toBeUndefined()
  })

  test("an instance that detaches itself inside an array being built does not empty it", () => {
    const Leaver = types
      .model("Leaver", { id: types.identifier, leaver: types.literal(true) })
      .actions(self => ({
        afterAttach() {
          detach(self)
        }
      }))
    const store = types
      .model({ lists: types.array(types.array(types.union(Leaver, Item))) })
      .create()
    unprotect(store)
    const leaver = Leaver.create({ id: "h", leaver: true })
    try {
      store.lists.push([leaver, { id: "b" }] as any)
    } catch {}
    const listed = getSnapshot(store)
      .lists.flat()
      .some(x => x.id === "b")
    expect(!!resolveIdentifier(Item, store, "b")).toBe(listed)
  })

  test("a default instance that left its map slot does not hide the key error", () => {
    const H = types.model("H", { id: types.identifier }).actions(self => ({
      afterAttach() {
        detach(self)
      }
    }))
    const store = types
      .model({ m: types.map(types.optional(H, () => H.create({ id: "h" }))) })
      .create()
    unprotect(store)
    expect(() => store.m.set("k", undefined as any)).toThrow(
      "under their own identifier"
    )
  })

  test("into a dead model still throws", () => {
    const Box = types.model({ item: types.maybe(types.model({ v: 0 })) })
    const store = types
      .model({ boxes: types.array(Box) })
      .create({ boxes: [{ item: { v: 1 } }] })
    unprotect(store)
    const box = store.boxes[0]!
    expect(box.item!.v).toBe(1)
    unprotect(store)
    store.boxes.clear()

    expect(() => (box.item = { v: 2 } as any)).toThrow()
  })
})

describe("a detach refused because its slot cannot be empty", () => {
  // with it off, the slot takes a node built from undefined
  beforeEach(() => {
    setTypeChecking(true)
  })
  afterEach(() => {
    setTypeChecking(undefined)
  })

  test("leaves identifiers and safe references alone", () => {
    const Store = types.model({ item: Item, safe: types.safeReference(Item) })
    const store = Store.create({ item: { id: "x" }, safe: "x" })
    unprotect(store)
    const { item } = store

    expect(() => detach(item)).toThrow()

    expect(store.item).toBe(item)
    expect(isAlive(item)).toBe(true)
    expect(resolveIdentifier(Item, store, "x")).toBe(item)
    expect(store.safe).toBe(item)
  })

  test("leaves identifiers alone when its beforeDetach hook ran first", () => {
    const Hooked = types
      .model("Hooked", { id: types.identifier, item: Item })
      .actions(() => ({ beforeDetach() {} }))
    const Store = types.model({ hooked: Hooked, ref: types.reference(Item) })
    const store = Store.create({
      hooked: { id: "h", item: { id: "x" } },
      ref: "x"
    })
    unprotect(store)

    expect(() => detach(store.hooked)).toThrow()

    expect(resolveIdentifier(Hooked, store, "h")).toBe(store.hooked)
    expect(store.ref).toBe(store.hooked.item)
  })
})
