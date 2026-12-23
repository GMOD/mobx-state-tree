import { afterEach, describe, expect, test } from "vitest"
import {
  applySnapshot,
  destroy,
  detach,
  getSnapshot,
  isAlive,
  onSnapshot,
  resolveIdentifier,
  types,
  unprotect
} from "../../src"

describe("snapshot identity across lazy instantiation", () => {
  test("reading a child for the first time keeps the snapshot objects", () => {
    const Item = types.model("Item", {
      id: types.identifier,
      value: types.number
    })
    const Store = types.model("Store", { items: types.array(Item) })
    const store = Store.create({ items: [{ id: "a", value: 1 }] })
    const before = getSnapshot(store)

    expect(store.items[0]!.value).toBe(1)

    expect(getSnapshot(store.items[0]!)).toBe(before.items[0])
    expect(getSnapshot(store)).toBe(before)
  })

  test("a snapshot taken before instantiation matches the unchanged children after it", () => {
    const Item = types
      .model("Item", { id: types.identifier, value: types.number })
      .actions(self => ({
        setValue(value: number) {
          self.value = value
        }
      }))
    const Store = types.model("Store", { items: types.array(Item) })
    const store = Store.create({
      items: [
        { id: "a", value: 1 },
        { id: "b", value: 2 }
      ]
    })
    const initial = getSnapshot(store)
    const b = store.items[1]!
    store.items.forEach(item => item.value)
    store.items[0]!.setValue(3)

    applySnapshot(store, initial)

    expect(getSnapshot(store)).toEqual(initial)
    expect(getSnapshot(b)).toBe(initial.items[1])
    expect(store.items[1]).toBe(b)
  })

  const Child = types.model("Child", { value: types.number }).actions(self => ({
    setValue(value: number) {
      self.value = value
    }
  }))

  test("an initializer that mutates a child is reflected in the node's snapshot", () => {
    const Parent = types.model("Parent", { child: Child }).extend(self => {
      self.child.setValue(2)
      return {}
    })
    const Store = types.model("Store", { parents: types.array(Parent) })
    const store = Store.create({ parents: [{ child: { value: 1 } }] })
    getSnapshot(store)

    expect(store.parents[0]!.child.value).toBe(2)

    expect(getSnapshot(store.parents[0]!.child)).toEqual({ value: 2 })
    expect(getSnapshot(store.parents[0]!)).toEqual({ child: { value: 2 } })
  })

  test("an initializer that only reads keeps the snapshot objects", () => {
    const Parent = types
      .model("Parent", { child: Child })
      .volatile(self => ({ initialValue: self.child.value }))
    const Store = types.model("Store", { parents: types.array(Parent) })
    const store = Store.create({ parents: [{ child: { value: 1 } }] })
    const before = getSnapshot(store)

    expect(store.parents[0]!.initialValue).toBe(1)

    expect(getSnapshot(store.parents[0]!)).toBe(before.parents[0])
    expect(getSnapshot(store.parents[0]!.child)).toBe(before.parents[0]!.child)
  })
})

describe("the snapshot a node keeps across lazy instantiation", () => {
  test("follows a map's key order after an initializer reorders it", () => {
    const Parent = types
      .model("Parent", { m: types.map(types.number) })
      .extend(self => {
        self.m.delete("a")
        self.m.set("a", 1)
        return {}
      })
    const Store = types.model("Store", { parents: types.array(Parent) })
    const store = Store.create({ parents: [{ m: { a: 1, b: 2 } }] })
    getSnapshot(store)
    const parent = store.parents[0]!

    expect([...parent.m.keys()]).toEqual(["b", "a"])
    expect(Object.keys(getSnapshot(parent.m))).toEqual(["b", "a"])
  })

  test("does not alias a Date inside frozen", () => {
    const Child = types.model("Child", { f: types.frozen<Date>() })
    const Parent = types
      .model("Parent", { child: Child })
      .volatile(self => ({ seen: self.child.f }))
    const Store = types.model("Store", { parents: types.array(Parent) })
    const when = new Date(0)
    const store = Store.create({ parents: [{ child: { f: when } }] })
    getSnapshot(store)
    const child = store.parents[0]!.child

    expect(getSnapshot(child).f).toBe(child.f)
  })

  test.runIf(process.env.NODE_ENV !== "production")(
    "returns a frozen snapshot in dev",
    () => {
      const Child = types.model("Child", { value: types.number })
      const Parent = types
        .model("Parent", { child: Child })
        .volatile(self => ({ seen: self.child.value }))
      const Store = types.model("Store", { parents: types.array(Parent) })
      const store = Store.create({ parents: [{ child: { value: 1 } }] })
      getSnapshot(store)

      expect(Object.isFrozen(getSnapshot(store.parents[0]!.child))).toBe(true)
    }
  )
})

describe("an instance placed in a snapshot that nothing has read", () => {
  const Item = types.model("Item", { id: types.identifier, v: 0 })
  const Store = types.model({
    boxes: types.array(types.model({ inner: types.model({ item: Item }) }))
  })
  const setup = () => {
    const store = Store.create()
    unprotect(store)
    const item = Item.create({ id: "i" })
    unprotect(item)
    store.boxes.push({ inner: { item } })
    return { store, item }
  }

  test("still updates the snapshots above it", () => {
    const { store, item } = setup()
    const seen: number[] = []
    onSnapshot(store, sn => seen.push(sn.boxes[0]!.inner.item.v))
    expect(getSnapshot(store).boxes[0]!.inner.item.v).toBe(0)

    item.v = 5
    expect(getSnapshot(store).boxes[0]!.inner.item.v).toBe(5)
    expect(seen).toEqual([5])

    expect(store.boxes[0]!.inner.item).toBe(item)
    item.v = 6
    expect(getSnapshot(store).boxes[0]!.inner.item.v).toBe(6)
    expect(seen).toEqual([5, 6])
  })

  test.each([
    ["detached", detach],
    ["destroyed", destroy]
  ] as const)("can be %s", (_name, remove) => {
    const Holder = types.model({ item: types.maybe(Item) })
    const store = types.model({ holders: types.array(Holder) }).create()
    unprotect(store)
    const item = Item.create({ id: "i" })
    store.holders.push({ item })

    remove(item as any)

    expect(getSnapshot(store)).toEqual({ holders: [{ item: undefined }] })
    expect(resolveIdentifier(Item, store, "i")).toBeUndefined()
    expect(isAlive(item)).toBe(remove === detach)
  })

  test("a change is not lost when its holder is read before the next getSnapshot", () => {
    const { store, item } = setup()
    getSnapshot(store)
    item.v = 5
    expect(store.boxes[0]!.inner.item.v).toBe(5)
    expect(getSnapshot(store).boxes[0]!.inner.item.v).toBe(5)
  })

  test("onSnapshot fires when one batch changes an instance and reads its holder", () => {
    const S = types
      .model({ boxes: types.array(types.model({ item: Item })) })
      .volatile(() => ({ item: undefined as any }))
      .actions(self => ({
        add(item: any) {
          self.item = item
          self.boxes.push({ item })
        },
        bump() {
          self.item.v = 5
          return self.boxes[0]!.item.v
        }
      }))
    const s = S.create()
    const item = Item.create({ id: "i" })
    s.add(item)
    const seen: number[] = []
    onSnapshot(s, sn => seen.push(sn.boxes[0]!.item.v))
    s.bump()
    expect(seen).toEqual([5])
  })

  test.each([
    ["detach", detach],
    ["destroy", destroy]
  ] as const)(
    "%s removes the right element when the never-read parent's afterCreate moves it",
    (_name, remove) => {
      const List = types.model({ xs: types.array(Item) }).actions(self => ({
        afterCreate() {
          self.xs.unshift({ id: "first" })
        }
      }))
      const store = types.model({ list: types.maybe(List) }).create()
      unprotect(store)
      const t = Item.create({ id: "t" })
      store.list = { xs: [t, { id: "u" }] } as any
      remove(t as any)
      expect(store.list!.xs.map(x => x.id)).toEqual(["first", "u"])
      expect(isAlive(t)).toBe(remove === detach)
    }
  )

  test("a detach keeps the instance's identifiers when the parent's afterCreate needs them", () => {
    const Pair = types
      .model({ t: types.maybe(Item), ref: types.maybe(types.reference(Item)) })
      .volatile(() => ({ seen: "" }))
      .actions(self => ({
        afterCreate() {
          self.seen = self.ref!.id
        }
      }))
    const store = types.model({ pair: types.maybe(Pair) }).create()
    unprotect(store)
    const t = Item.create({ id: "t" })
    store.pair = { t, ref: "t" } as any
    detach(t)
    expect(resolveIdentifier(Item, t, "t")).toBe(t)
  })
})

describe("a postProcessor over a node that nothing has read", () => {
  let bad = false
  afterEach(() => {
    bad = false
  })
  const Leaf = types.snapshotProcessor(types.model("Leaf", { v: 0 }), {
    postProcessor(sn) {
      if (bad) {
        throw new Error("post")
      }
      return { ...sn }
    }
  })
  const Box = types.model("Box", {
    inner: types.model("Inner", { leaf: Leaf }),
    n: 1
  })

  describe("a snapshot that throws does not stop", () => {
    const setup = () => {
      const store = types.model({ box: types.maybe(Box), other: 0 }).create()
      unprotect(store)
      const leaf = Leaf.create({})
      unprotect(leaf)
      store.box = { inner: { leaf } } as any
      getSnapshot(store)
      bad = true
      leaf.v = 1
      return store
    }
    test("a read of the never-read node that holds the instance", () => {
      expect(setup().box!.n).toBe(1)
    })
    test("the death of its tree", () => {
      const store = setup()
      destroy(store)
      expect(isAlive(store)).toBe(false)
    })
  })
  test("clearing an array over a never-read child whose snapshot throws", () => {
    const store = types
      .model({ xs: types.array(Box) })
      .create({ xs: [{ inner: { leaf: {} } }] })
    unprotect(store)
    bad = true
    store.xs.clear()
    expect(store.xs.length).toBe(0)
  })
  test("a processor may read the never-read node it serializes", () => {
    let root: any
    const Item = types.model("Item", { v: 0 })
    const Holder = types.snapshotProcessor(
      types.model("Holder", { item: Item, k: 3 }),
      {
        postProcessor: sn => ({ ...sn, k2: root ? root.xs[0].k : 0 })
      }
    )
    const store = types.model({ xs: types.array(Holder) }).create()
    unprotect(store)
    const item = Item.create()
    unprotect(item)
    store.xs.push({ item })
    getSnapshot(store)
    root = store
    item.v = 5
    expect((getSnapshot(store).xs[0] as any).k2).toBe(3)
  })

  test("may edit the snapshot of a processed child in place", () => {
    const Child = types.snapshotProcessor(types.model({ v: 0 }), {
      postProcessor: sn => ({ ...sn }) as { v: number; tag?: string }
    })
    const Parent = types.snapshotProcessor(types.model({ child: Child }), {
      postProcessor(sn: any) {
        sn.child.tag = "edited"
        return sn
      }
    })
    const store = types
      .model({ xs: types.array(types.model({ parent: Parent })) })
      .create({ xs: [{ parent: { child: { v: 1 } } }] })
    expect(getSnapshot(store)).toEqual({
      xs: [{ parent: { child: { v: 1, tag: "edited" } } }]
    })
  })
})

test("detaching from a protected tree refuses before any hook of the parent runs", () => {
  const log: string[] = []
  const Item = types.model("Item", { v: 0 })
  const Holder = types.model({ item: types.maybe(Item) }).actions(() => ({
    afterCreate() {
      log.push("created")
    }
  }))
  const store = types
    .model({ holders: types.array(Holder) })
    .actions(self => ({
      add(item: any) {
        self.holders.push({ item })
      }
    }))
    .create()
  const item = Item.create()
  store.add(item)

  expect(() => detach(item)).toThrow("Cannot modify")
  expect(log).toEqual([])
  expect(getSnapshot(store)).toEqual({ holders: [{ item: { v: 0 } }] })
})
