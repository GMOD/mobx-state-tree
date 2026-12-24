import { test, expect, describe, it } from "vitest"
import {
  types,
  OnReferenceInvalidated,
  Instance,
  ReferenceIdentifier,
  IAnyStateTreeNode,
  IAnyModelType,
  unprotect,
  OnReferenceInvalidatedEvent,
  getSnapshot,
  applySnapshot,
  cast,
  clone,
  destroy,
  detach,
  getLivelinessChecking,
  getParent,
  getRoot,
  setLivelinessChecking
} from "../../src"
import { getStateTreeNode } from "../../src/internal"

const Todo = types.model({ id: types.identifier })

const createSnapshot = (partialSnapshot: any) => ({
  todos: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }],
  ...partialSnapshot
})

const createStore = (
  partialSnapshot: any,
  onInvalidated?: OnReferenceInvalidated<Instance<typeof Todo>>,
  customRef = false
) => {
  const refOptions = {
    onInvalidated,
    get(identifier: ReferenceIdentifier, parent: IAnyStateTreeNode | null) {
      return (parent as Instance<typeof Store>).todos.find(
        t => t.id === identifier
      )
    },
    set(value: Instance<typeof Todo>): ReferenceIdentifier {
      return value.id
    }
  }

  if (!customRef) {
    // @ts-ignore
    delete refOptions.get
    // @ts-ignore
    delete refOptions.set
  }

  const Store = types.model({
    todos: types.array(Todo),
    onInv: types.maybe(types.reference(Todo, refOptions as any)),
    single: types.safeReference(Todo),
    deep: types.optional(
      types.model({
        single: types.safeReference(Todo)
      }),
      {}
    ),
    arr: types.array(types.safeReference(Todo)),
    map: types.map(types.safeReference(Todo))
  })

  const s = Store.create(createSnapshot(partialSnapshot))
  unprotect(s)
  return s
}

for (const customRef of [false, true]) {
  describe(`onInvalidated - customRef: ${customRef}`, () => {
    test("from snapshot without accessing the referenced node", () => {
      let ev: OnReferenceInvalidatedEvent<Instance<typeof Todo>> | undefined
      let oldRefId!: string
      let calls = 0
      const onInv: OnReferenceInvalidated<Instance<typeof Todo>> = ev1 => {
        calls++
        oldRefId = ev1.invalidTarget!.id
        expect(ev1.invalidId).toBe(oldRefId)
        ev = ev1
        ev1.removeRef()
      }
      const store = createStore({ onInv: "1" }, onInv)

      expect(calls).toBe(0)
      store.todos.splice(0, 1)
      expect(calls).toBe(1)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("1")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()

      store.onInv = store.todos[0]
      expect(calls).toBe(1)
      store.todos.splice(0, 1)
      expect(calls).toBe(2)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("2")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()
    })

    test("applying snapshot without accesing the referenced node", () => {
      let ev: OnReferenceInvalidatedEvent<Instance<typeof Todo>> | undefined
      let oldRefId!: string
      let calls = 0
      const onInv: OnReferenceInvalidated<Instance<typeof Todo>> = ev1 => {
        calls++
        oldRefId = ev1.invalidTarget!.id
        expect(ev1.invalidId).toBe(oldRefId)
        ev = ev1
        ev1.removeRef()
      }
      const store = createStore({}, onInv)
      expect(calls).toBe(0)
      applySnapshot(store, createSnapshot({ onInv: "1" }))
      expect(calls).toBe(0)
      store.todos.splice(0, 1)
      expect(calls).toBe(1)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("1")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()

      store.onInv = store.todos[0]
      expect(calls).toBe(1)
      store.todos.splice(0, 1)
      expect(calls).toBe(2)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("2")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()
    })

    test("runtime change", () => {
      let ev: OnReferenceInvalidatedEvent<Instance<typeof Todo>> | undefined
      let oldRefId!: string
      let calls = 0
      const onInv: OnReferenceInvalidated<Instance<typeof Todo>> = ev1 => {
        calls++
        oldRefId = ev1.invalidTarget!.id
        expect(ev1.invalidId).toBe(oldRefId)
        ev = ev1
        ev1.removeRef()
      }
      const store = createStore({}, onInv)

      expect(calls).toBe(0)
      store.onInv = store.todos[1]
      expect(calls).toBe(0)
      store.onInv = store.todos[0]
      expect(calls).toBe(0)
      store.todos.remove(store.todos[0])
      expect(calls).toBe(1)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("1")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()

      store.onInv = store.todos[0]
      expect(calls).toBe(1)
      store.todos.remove(store.todos[0])
      expect(calls).toBe(2)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("2")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()
    })

    test("replacing ref", () => {
      let ev: OnReferenceInvalidatedEvent<Instance<typeof Todo>> | undefined
      let oldRefId!: string
      let calls = 0
      const onInv: OnReferenceInvalidated<Instance<typeof Todo>> = ev1 => {
        calls++
        oldRefId = ev1.invalidTarget!.id
        expect(ev1.invalidId).toBe(oldRefId)
        ev = ev1
        ev1.replaceRef(store.todos[1])
      }
      const store = createStore({}, onInv)

      expect(calls).toBe(0)
      store.onInv = store.todos[0]
      expect(calls).toBe(0)
      store.todos.remove(store.todos[0])
      expect(calls).toBe(1)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("1")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv!.id).toBe("2")
      expect(getSnapshot(store).onInv).toBe("2")
    })

    test("cloning works", () => {
      let ev: OnReferenceInvalidatedEvent<Instance<typeof Todo>> | undefined
      let oldRefId!: string
      let calls = 0
      const onInv: OnReferenceInvalidated<Instance<typeof Todo>> = ev1 => {
        calls++
        oldRefId = ev1.invalidTarget!.id
        expect(ev1.invalidId).toBe(oldRefId)
        ev = ev1
        ev1.removeRef()
      }
      const store1 = createStore({}, onInv)

      expect(calls).toBe(0)
      store1.onInv = store1.todos[0]
      expect(calls).toBe(0)

      const store = clone(store1)
      unprotect(store)
      expect(calls).toBe(0)
      store.onInv = store.todos[0]
      expect(calls).toBe(0)
      store.todos.remove(store.todos[0])
      expect(calls).toBe(1)
      expect(ev!.parent).toBe(store)
      expect(oldRefId).toBe("1")
      expect(ev!.removeRef).toBeTruthy()
      expect(ev!.replaceRef).toBeTruthy()
      expect(store.onInv).toBe(undefined)
      expect(getSnapshot(store).onInv).toBeUndefined()
      // make sure other ref stil points to the right one
      expect(store1.onInv).toBe(store1.todos[0])
    })
  })
}

describe("safeReference", () => {
  test("model property", () => {
    const store = createStore({})
    expect(store.single).toBeUndefined()
    store.single = store.todos[0]
    expect(store.single).toBe(store.todos[0])
    store.todos.remove(store.todos[0])
    expect(store.single).toBeUndefined()
  })

  test("deep model property", () => {
    const store = createStore({})
    expect(store.deep.single).toBeUndefined()
    store.deep.single = store.todos[0]
    expect(store.deep.single).toBe(store.todos[0])
    store.todos.remove(store.todos[0])
    expect(store.deep.single).toBeUndefined()
  })

  test("array child", () => {
    const store = createStore({})
    expect(store.arr.length).toBe(0)

    store.arr.push(store.todos[0])
    store.arr.push(store.todos[2])
    expect(store.arr.length).toBe(2)
    expect(store.arr[0]!.id).toBe("1")
    expect(store.arr[1]!.id).toBe("3")

    store.todos.splice(0, 1)
    expect(store.arr.length).toBe(1)
    expect(store.arr[0]!.id).toBe("3")
  })

  test("map child", () => {
    const store = createStore({})
    expect(store.map.size).toBe(0)

    store.map.set("a", store.todos[0])
    store.map.set("c", store.todos[2])
    expect(store.map.size).toBe(2)
    expect(store.map.get("a")!.id).toBe("1")
    expect(store.map.get("c")!.id).toBe("3")

    store.todos.splice(0, 1)
    expect(store.map.size).toBe(1)
    expect(store.map.get("c")!.id).toBe("3")
  })

  test("invalid references in a snapshot should be removed", () => {
    const store = createStore({
      single: "100",
      arr: ["100", "1"],
      map: { a: "100", b: "1" }
    })
    expect(store.single).toBeUndefined()
    expect(store.arr.length).toBe(1)
    expect(store.arr[0]!.id).toBe("1")
    expect(store.map.size).toBe(1)
    expect(store.map.get("b")!.id).toBe("1")

    // check reassignation still works
    store.single = store.todos[0]
    expect(store.single).toBe(store.todos[0])
    store.todos.remove(store.todos[0])
    expect(store.single).toBeUndefined()
  })

  test("setting it to an invalid id and then accessing it should still result in an error", () => {
    const store = createStore({})
    store.single = "100" as any
    expect(() => {
      const s = store.single
    }).toThrow("Failed to resolve reference")
  })
})

test("#1115 - safe reference doesn't become invalidated when the reference has never been acessed", () => {
  const MyRefModel = types.model("MyRefModel", {
    id: types.identifier
  })

  const SafeRef = types.model("SafeRef", {
    ref: types.safeReference(MyRefModel)
  })

  const RootModel = types
    .model("RootModel", {
      mapOfRef: types.map(MyRefModel),
      arrayOfSafeRef: types.array(SafeRef)
    })
    .actions(self => ({
      deleteSqr(id: string) {
        self.mapOfRef.delete(id)
      }
    }))

  const rootModel = RootModel.create({
    mapOfRef: {
      sqr1: {
        id: "sqr1"
      },
      sqr2: {
        id: "sqr2"
      }
    },
    arrayOfSafeRef: [
      {
        ref: "sqr2"
      },
      {
        ref: "sqr1"
      },
      {
        ref: "sqr2"
      }
    ]
  })

  expect(getSnapshot(rootModel.arrayOfSafeRef)).toEqual([
    {
      ref: "sqr2"
    },
    {
      ref: "sqr1"
    },
    {
      ref: "sqr2"
    }
  ])

  rootModel.deleteSqr("sqr1")
  expect(getSnapshot(rootModel.arrayOfSafeRef)).toEqual([
    {
      ref: "sqr2"
    },
    {
      ref: undefined
    },
    {
      ref: "sqr2"
    }
  ])

  rootModel.deleteSqr("sqr2")
  expect(getSnapshot(rootModel.arrayOfSafeRef)).toEqual([
    {
      ref: undefined
    },
    {
      ref: undefined
    },
    {
      ref: undefined
    }
  ])
})

describe("safeReference with acceptsUndefined: false", () => {
  const MyRefModel = types.model("MyRefModel", {
    id: types.identifier
  })

  const SafeRef = types.safeReference(MyRefModel, { acceptsUndefined: false })

  it("removes invalidates items from map/array", () => {
    const Store = types.model({
      todos: types.array(MyRefModel),
      arr: types.array(SafeRef),
      map: types.map(SafeRef)
    })

    const store = Store.create({
      todos: [{ id: "1" }, { id: "2" }],
      arr: ["1", "2"],
      map: {
        a1: "1",
        a2: "2"
      }
    })
    unprotect(store)

    // just to check TS is happy with this
    const arr: Instance<typeof MyRefModel>[] = store.arr

    store.todos.splice(0, 1)
    expect(store.arr.length).toBe(1)
    expect(store.map.size).toBe(1)
  })

  if (process.env.NODE_ENV !== "production") {
    it("throws when a model property is invalidated", () => {
      const Store = types.model({
        todos: types.array(MyRefModel),
        single: SafeRef
      })

      const store = Store.create({
        todos: [{ id: "1" }, { id: "2" }],
        single: "1"
      })
      unprotect(store)

      expect(() => {
        store.todos.splice(0, 1)
      }).toThrow("value `undefined` is not assignable to type")
    })

    it("does not accept undefined in the array", () => {
      const Store = types.model({
        todos: types.array(MyRefModel),
        arr: types.array(SafeRef)
      })

      expect(() =>
        Store.create({
          todos: [{ id: "1" }, { id: "2" }],
          arr: ["1", undefined as any]
        })
      ).toThrow("value `undefined` is not assignable to type")
    })

    it("does not accept undefined in the map", () => {
      const Store = types.model({
        todos: types.array(MyRefModel),
        map: types.map(SafeRef)
      })

      expect(() =>
        Store.create({
          todos: [{ id: "1" }, { id: "2" }],
          map: {
            a1: "1",
            a2: undefined as any
          }
        })
      ).toThrow("value `undefined` is not assignable to type")
    })
  }
})

test("#1275 - removing an object from a map should result in the snapshot of references being modified", () => {
  const Item = types.model({
    id: types.identifier
  })

  const Root = types.model({
    items: types.map(Item),
    refs: types.array(types.safeReference(Item))
  })

  const thing = Root.create({
    items: { aa: { id: "a" }, bb: { id: "b" }, cc: { id: "c" } },
    refs: ["a", "b", "c"]
  })
  unprotect(thing)

  destroy(thing.items.get("bb")!)
  expect(getSnapshot(thing.refs)).toEqual(["a", "c"])
})

describe("detaching a subtree", () => {
  const Leaf = types.model("Leaf", {
    id: types.identifier,
    branch: types.safeReference(types.late((): IAnyModelType => Branch))
  })
  const Branch = types.model("Branch", {
    id: types.identifier,
    leaves: types.array(Leaf),
    inner: types.safeReference(Leaf)
  })
  const Root = types.model({
    branches: types.array(Branch),
    outer: types.safeReference(Leaf),
    outerBranch: types.safeReference(Branch)
  })
  const create = () => {
    const root = Root.create({
      branches: [{ id: "b", leaves: [{ id: "l", branch: "b" }], inner: "l" }],
      outer: "l",
      outerBranch: "b"
    })
    unprotect(root)
    return root
  }

  test("invalidates a reference whose target leaves with an ancestor", () => {
    const root = create()
    expect(root.outer?.id).toBe("l")
    detach(root.branches[0]!)
    expect(root.outer).toBeUndefined()
    expect(getSnapshot(root).outer).toBeUndefined()
  })

  test("reports the cause as detach", () => {
    const causes: string[] = []
    const Store = types.model({
      branches: types.array(Branch),
      ref: types.maybe(
        types.reference(Leaf, {
          onInvalidated(ev) {
            causes.push(ev.cause)
            ev.removeRef()
          }
        })
      )
    })
    const store = Store.create({
      branches: [{ id: "b", leaves: [{ id: "l" }] }],
      ref: "l"
    })
    unprotect(store)
    expect(store.ref?.id).toBe("l")
    detach(store.branches[0]!)
    expect(causes).toEqual(["detach"])
    expect(store.ref).toBeUndefined()
  })

  test("reaches a target moved under a parent that was never read", () => {
    const Item = types.model("Item", { id: types.identifier })
    const Inner = types.model({ item: types.maybe(Item) })
    const Outer = types.model({ inner: types.maybe(Inner) })
    const Store = types.model({
      outer: types.maybe(Outer),
      ref: types.safeReference(Item)
    })
    const store = Store.create({})
    unprotect(store)
    const item = Item.create({ id: "1" })
    store.outer = cast({ inner: { item } })
    store.ref = item
    detach(store.outer!)
    expect(store.ref).toBeUndefined()
  })

  test("stops at nodes an invalidation handler destroyed mid-walk", () => {
    const Leaf = types.model({ n: 0 })
    const Item = types.model("Item", {
      id: types.identifier,
      leaves: types.array(Leaf)
    })
    const Store = types.model({
      group: types.maybe(types.model({ items: types.array(Item) })),
      refs: types.array(
        types.reference(Item, {
          onInvalidated(ev) {
            if (ev.cause === "detach") {
              destroy(ev.invalidTarget!)
            } else {
              ev.removeRef()
            }
          }
        })
      )
    })
    const store = Store.create({
      group: { items: [{ id: "a", leaves: [{}, {}] }, { id: "b" }] },
      refs: ["a", "b"]
    })
    unprotect(store)
    store.refs.forEach(item => item.leaves.forEach(leaf => leaf.n))
    const previous = getLivelinessChecking()
    setLivelinessChecking("error")
    try {
      expect(() => detach(store.group!)).not.toThrow()
    } finally {
      setLivelinessChecking(previous)
    }
    expect(getSnapshot(store).refs).toEqual([])
  })

  test("keeps a reference that leaves together with its target", () => {
    const root = create()
    const branch = root.branches[0]!
    const leaf = branch.leaves[0]!
    expect(branch.inner?.id).toBe("l")
    expect(leaf.branch?.id).toBe("b")
    expect(root.outerBranch?.id).toBe("b")
    detach(branch)
    expect(branch.inner?.id).toBe("l")
    expect(getSnapshot(branch).inner).toBe("l")
    expect(leaf.branch?.id).toBe("b")
    expect(root.outerBranch).toBeUndefined()
  })
})

test("an onInvalidated handler can destructure removeRef", () => {
  const Item = types.model("Item", { id: types.identifier })
  const Store = types.model({
    items: types.array(Item),
    selected: types.maybe(
      types.reference(Item, {
        onInvalidated: ({ removeRef }) => removeRef()
      })
    )
  })
  const store = Store.create({ items: [{ id: "a" }], selected: "a" })
  unprotect(store)

  store.items.clear()

  expect(store.selected).toBeUndefined()
})

test("a safeReference created in a live tree leaves nothing on the root", () => {
  const Target = types.model({ id: types.identifier })
  const Item = types.model({ ref: types.safeReference(Target) })
  const Root = types.model({
    targets: types.array(Target),
    items: types.array(Item)
  })
  const root = Root.create({ targets: [{ id: "a" }], items: [{ ref: "a" }] })
  unprotect(root)
  expect(root.items[0].ref).toBe(root.targets[0])

  root.items.push({ ref: "a" })
  expect(root.items[1].ref).toBe(root.targets[0])
  root.items.pop()

  const subscribers = (getStateTreeNode(root) as any)._hookSubscribers
  expect(
    subscribers?.hasSubscribers("afterCreationFinalization") ?? false
  ).toBe(false)

  destroy(root.targets[0])
  expect(getSnapshot(root.items)).toEqual([{ ref: undefined }])
})

describe("a reference created while its root finalizes its children", () => {
  function build(initialRef: string) {
    const events: string[] = []
    const Target = types.model({ id: types.identifier })
    const Item = types
      .model({
        ref: types.maybe(
          types.reference(Target, {
            onInvalidated(ev) {
              events.push(`${ev.cause}:${ev.invalidId}`)
              ev.removeRef()
            }
          })
        )
      })
      .actions(() => ({
        afterAttach() {
          events.push("attached")
        }
      }))
    const Child = types.model({ items: types.array(Item) }).actions(self => ({
      afterAttach() {
        self.items.push({ ref: initialRef })
      }
    }))
    const Root = types
      .model({ targets: types.array(Target), child: Child })
      .actions(self => ({
        afterCreate() {
          void self.child
        }
      }))
    const root = Root.create({ targets: [{ id: "a" }], child: { items: [] } })
    unprotect(root)
    return { root, events }
  }

  it("is watched before anything reads its holder", () => {
    const { root, events } = build("a")
    expect(events).toEqual(["attached"])
    destroy(root.targets[0])
    expect(events).toEqual(["attached", "destroy:a"])
    expect(getSnapshot(root.child)).toEqual({ items: [{ ref: undefined }] })
  })

  it("reports a target that was never there", () => {
    const { root, events } = build("missing")
    expect(events).toEqual(["attached", "invalidSnapshotReference:missing"])
    expect(getSnapshot(root.child)).toEqual({ items: [{ ref: undefined }] })
  })
})

test("a reference under a node detached while it finalizes its children is watched", () => {
  const events: string[] = []
  const Target = types.model({ id: types.identifier })
  const Item = types.model({
    ref: types.maybe(
      types.reference(Target, {
        onInvalidated(ev) {
          events.push(`${ev.cause}:${ev.invalidId}`)
          ev.removeRef()
        }
      })
    )
  })
  let middle: any
  const Leaf = types.model({}).actions(self => ({
    afterAttach() {
      middle = getParent(self)
      getRoot<any>(self).release()
      middle.addItem()
    }
  }))
  const Middle = types
    .model({
      targets: types.array(Target),
      leaf: Leaf,
      items: types.array(Item)
    })
    .actions(self => ({
      afterCreate() {
        void self.leaf
      },
      addItem() {
        self.items.push({ ref: "t" })
      },
      removeTarget() {
        destroy(self.targets[0])
      }
    }))
  const Root = types.model({ middle: types.maybe(Middle) }).actions(self => ({
    release() {
      detach(self.middle!)
    }
  }))
  const root = Root.create({
    middle: { targets: [{ id: "t" }], leaf: {}, items: [] }
  })
  void root.middle
  middle.removeTarget()
  expect(events).toEqual(["destroy:t"])
  expect(getSnapshot(middle.items)).toEqual([{ ref: undefined }])
})

describe("a reference created between a node's two finalizations", () => {
  function build(refId: string) {
    const events: string[] = []
    const Target = types.model({ id: types.identifier })
    const Item = types.model({
      ref: types.maybe(
        types.reference(Target, {
          onInvalidated(ev) {
            events.push(`${ev.cause}:${ev.invalidId}`)
            ev.removeRef()
          }
        })
      )
    })
    let entered = false
    let held: any
    const Holder = types
      .model({ targets: types.array(Target), items: types.array(Item) })
      .actions(self => ({
        afterAttach() {
          if (!entered) {
            entered = true
            held = self
            detach(self)
            const wrapper = Wrapper.create({ holder: self as any })
            unprotect(wrapper)
            detach(self)
            self.items.push({ ref: refId })
          }
        },
        removeTarget() {
          destroy(self.targets[0])
        }
      }))
    const Wrapper = types.model({ holder: types.maybe(Holder) })
    const root = Wrapper.create({
      holder: { targets: [{ id: "t" }], items: [] }
    })
    unprotect(root)
    void root.holder
    return { holder: held, events }
  }

  it("is watched", () => {
    const { holder, events } = build("t")
    holder.removeTarget()
    expect(events).toEqual(["destroy:t"])
    expect(getSnapshot(holder.items)).toEqual([{ ref: undefined }])
  })

  it("reports a target that was never there", () => {
    const { holder, events } = build("missing")
    expect(events).toEqual(["invalidSnapshotReference:missing"])
    expect(getSnapshot(holder.items)).toEqual([{ ref: undefined }])
  })
})

test("invalidId keeps the type of a numeric identifier, however the reference was set", () => {
  const Item = types.model("Item", { id: types.identifierNumber })
  const invalidIds: unknown[] = []
  const Store = types.model({
    item: types.maybe(Item),
    ref: types.maybe(
      types.reference(Item, {
        onInvalidated(event) {
          invalidIds.push(event.invalidId)
          event.removeRef()
        }
      })
    )
  })
  const fromSnapshot = Store.create({ item: { id: 1 }, ref: 1 })
  unprotect(fromSnapshot)
  const fromInstance = Store.create({ item: { id: 1 } })
  unprotect(fromInstance)
  fromInstance.ref = fromInstance.item

  fromSnapshot.item = undefined
  fromInstance.item = undefined

  expect(invalidIds).toEqual([1, 1])
})
