import { vi, test, expect, describe } from "vitest"
import { observable, runInAction } from "mobx"
import {
  addDisposer,
  types,
  getSnapshot,
  unprotect,
  cast,
  detach,
  clone,
  SnapshotIn,
  getNodeId,
  Instance,
  getType,
  onSnapshot,
  destroy,
  isAlive,
  applySnapshot,
  IAnyType
} from "../../src"

describe("snapshotProcessor", () => {
  describe("over a model type", () => {
    const M = types.model({
      x: types.string
    })

    test("no processors", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {})
      })
      const model = Model.create({ m: { x: "hi" } })
      unprotect(model)
      expect(model.m.x).toBe("hi")
      expect(getSnapshot(model).m.x).toBe("hi")
      // reconciliation
      model.m = { x: "ho" }
      expect(model.m.x).toBe("ho")
      expect(getSnapshot(model).m.x).toBe("ho")
    })

    test("pre processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: { x: number }) {
            return {
              ...sn,
              x: String(sn.x)
            }
          }
        })
      })
      const model = Model.create({ m: { x: 5 } })
      unprotect(model)
      expect(model.m.x).toBe("5")
      expect(getSnapshot(model).m.x).toBe("5")
      // reconciliation
      model.m = cast({ x: 6 })
      expect(model.m.x).toBe("6")
      expect(getSnapshot(model).m.x).toBe("6")
    })

    test("post processor", () => {
      let model: Instance<typeof Model>
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          postProcessor(sn): { x: number; val?: string } {
            return {
              ...sn,
              x: Number(sn.x),
              val: sn.x
            }
          }
        })
      })
      model = Model.create({
        m: { x: "5" }
      })
      unprotect(model)
      expect(model.m.x).toBe("5")
      expect(getSnapshot(model).m.x).toBe(5)
      expect(getSnapshot(model).m.val).toBe("5")
      // reconciliation
      model.m = cast({ x: "6" })
      expect(model.m.x).toBe("6")
      expect(getSnapshot(model).m.x).toBe(6)
      expect(getSnapshot(model).m.val).toBe("6")
    })

    test("post processor that observes other observables recomputes when they change", () => {
      let model: Instance<typeof Model>
      const atom = observable.box("foo")

      const Model = types.model({
        m: types.snapshotProcessor(M, {
          postProcessor(sn): { x: number; val: string } {
            return {
              ...sn,
              x: Number(sn.x),
              val: atom.get()
            }
          }
        })
      })
      model = Model.create({
        m: { x: "5" }
      })
      const newSnapshot = vi.fn()
      onSnapshot(model, newSnapshot)
      expect(getSnapshot(model).m.val).toBe("foo")
      atom.set("bar")
      expect(getSnapshot(model).m.val).toBe("bar")
      expect(newSnapshot).toHaveBeenCalledTimes(1)
    })

    test("pre and post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: { x: number }) {
            return {
              ...sn,
              x: String(sn.x)
            }
          },
          postProcessor(sn): { x: number } {
            return {
              ...sn,
              x: Number(sn.x)
            }
          }
        })
      })
      const model = Model.create({
        m: { x: 5 }
      })
      unprotect(model)
      expect(model.m.x).toBe("5")
      expect(getSnapshot(model).m.x).toBe(5)
      // reconciliation
      model.m = cast({ x: 6 })
      expect(model.m.x).toBe("6")
      expect(getSnapshot(model).m.x).toBe(6)
      // cloning
      expect(getSnapshot(clone(model.m)).x).toBe(6)
    })
  })

  describe("over a literal type", () => {
    const M = types.string

    test("no processors", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {})
      })
      const model = Model.create({ m: "hi" })
      unprotect(model)
      expect(model.m).toBe("hi")
      expect(getSnapshot(model).m).toBe("hi")
      // reconciliation
      model.m = "ho"
      expect(model.m).toBe("ho")
      expect(getSnapshot(model).m).toBe("ho")
    })

    test("pre processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: number) {
            return String(sn)
          }
        })
      })
      const model = Model.create({ m: 5 })
      unprotect(model)
      expect(model.m).toBe("5")
      expect(getSnapshot(model).m).toBe("5")
      // reconciliation
      model.m = 6 as any
      expect(model.m).toBe("6")
      expect(getSnapshot(model).m).toBe("6")
    })

    test("post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          postProcessor(sn): number {
            return Number(sn)
          }
        })
      })
      const model = Model.create({
        m: "5"
      })
      unprotect(model)
      expect(model.m).toBe("5")
      expect(getSnapshot(model).m).toBe(5)
      // reconciliation
      model.m = "6"
      expect(model.m).toBe("6")
      expect(getSnapshot(model).m).toBe(6)
    })

    test("pre and post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: number) {
            return String(sn)
          },
          postProcessor(sn): number {
            return Number(sn)
          }
        })
      })
      const model = Model.create({
        m: 5
      })
      unprotect(model)
      expect(model.m).toBe("5")
      expect(getSnapshot(model).m).toBe(5)
      // reconciliation
      model.m = "6"
      expect(model.m).toBe("6")
      expect(getSnapshot(model).m).toBe(6)
      // cloning
      expect(getSnapshot(clone(model)).m).toBe(6)
    })
  })

  describe("over an array type", () => {
    const M = types.array(types.string)

    test("no processors", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {})
      })
      const model = Model.create({ m: ["hi"] })
      unprotect(model)
      expect(model.m[0]).toBe("hi")
      expect(getSnapshot(model).m[0]).toBe("hi")
      // reconciliation
      model.m = cast(["ho"])
      expect(model.m[0]).toBe("ho")
      expect(getSnapshot(model).m[0]).toBe("ho")
    })

    test("pre processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: number[]) {
            return sn.map(n => String(n))
          }
        })
      })
      const model = Model.create({ m: [5] })
      unprotect(model)
      expect(model.m[0]).toBe("5")
      expect(getSnapshot(model).m[0]).toBe("5")
      // reconciliation
      model.m = cast([6])
      expect(model.m[0]).toBe("6")
      expect(getSnapshot(model).m[0]).toBe("6")
    })

    test("post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          postProcessor(sn): number[] {
            return sn.map(n => Number(n))
          }
        })
      })
      const model = Model.create({
        m: ["5"]
      })
      unprotect(model)
      expect(model.m[0]).toBe("5")
      expect(getSnapshot(model).m[0]).toBe(5)
      // reconciliation
      model.m = cast(["6"])
      expect(model.m[0]).toBe("6")
      expect(getSnapshot(model).m[0]).toBe(6)
    })

    test("pre and post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: number[]) {
            return sn.map(n => String(n))
          },
          postProcessor(sn): number[] {
            return sn.map(n => Number(n))
          }
        })
      })
      const model = Model.create({
        m: [5]
      })
      unprotect(model)
      expect(model.m[0]).toBe("5")
      expect(getSnapshot(model).m[0]).toBe(5)
      // reconciliation
      model.m = cast([6])
      expect(model.m[0]).toBe("6")
      expect(getSnapshot(model).m[0]).toBe(6)
      // cloning
      expect(getSnapshot(clone(model.m))[0]).toBe(6)
    })
  })

  describe("over a map type", () => {
    const M = types.map(types.string)

    test("no processors", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {})
      })
      const model = Model.create({ m: { x: "hi" } })
      unprotect(model)
      expect(model.m.get("x")).toBe("hi")
      expect(getSnapshot(model).m.x).toBe("hi")
      // reconciliation
      model.m.set("x", "ho")
      expect(model.m.get("x")).toBe("ho")
      expect(getSnapshot(model).m.x).toBe("ho")
    })

    test("pre processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: { x: number }) {
            return {
              ...sn,
              x: String(sn.x)
            }
          }
        })
      })
      const model = Model.create({ m: { x: 5 } })
      unprotect(model)
      expect(model.m.get("x")).toBe("5")
      expect(getSnapshot(model).m.x).toBe("5")
      // reconciliation
      model.m = cast({ x: 6 })
      expect(model.m.get("x")).toBe("6")
      expect(getSnapshot(model).m.x).toBe("6")
    })

    test("post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          postProcessor(sn): { x: number } {
            return {
              ...sn,
              x: Number(sn.x)
            }
          }
        })
      })
      const model = Model.create({
        m: { x: "5" }
      })
      unprotect(model)
      expect(model.m.get("x")).toBe("5")
      expect(getSnapshot(model).m.x).toBe(5)
      // reconciliation
      model.m = cast({ x: "6" })
      expect(model.m.get("x")).toBe("6")
      expect(getSnapshot(model).m.x).toBe(6)
    })

    test("pre and post processor", () => {
      const Model = types.model({
        m: types.snapshotProcessor(M, {
          preProcessor(sn: { x: number }) {
            return {
              ...sn,
              x: String(sn.x)
            }
          },
          postProcessor(sn): { x: number } {
            return {
              ...sn,
              x: Number(sn.x)
            }
          }
        })
      })
      const model = Model.create({
        m: { x: 5 }
      })
      unprotect(model)
      expect(model.m.get("x")).toBe("5")
      expect(getSnapshot(model).m.x).toBe(5)
      // reconciliation
      model.m = cast({ x: 6 })
      expect(model.m.get("x")).toBe("6")
      expect(getSnapshot(model).m.x).toBe(6)
      // cloning
      expect(getSnapshot(clone(model.m)).x).toBe(6)
    })
  })

  test("chained transforms", () => {
    const TL = types.snapshotProcessor(types.string, {
      preProcessor(sn: string) {
        return sn.trimLeft()
      },
      postProcessor(sn): string {
        return "_" + sn
      }
    })
    const TB = types.snapshotProcessor(TL, {
      preProcessor(sn: string) {
        return sn.trimRight()
      },
      postProcessor(sn): string {
        return sn + "_"
      }
    })
    const M = types.model({
      name: TB
    })

    const t = TB.create(" hello ")
    expect(t).toBe("hello")

    const m = M.create({
      name: " hello "
    })
    expect(m.name).toBe("hello")
    expect(getSnapshot(m).name).toBe("_hello_")
  })

  describe("moving nodes around with a pre-processor", () => {
    const Task = types.model("Task", { x: types.number })
    const Store = types.model({
      a: types.array(
        types.snapshotProcessor(
          Task,
          {
            preProcessor(sn: { x: string }) {
              return {
                x: Number(sn.x)
              }
            }
          },
          "PTask"
        )
      ),
      b: types.array(Task)
    })

    test("moving from a to b", () => {
      const s = Store.create({
        a: [{ x: "1" }]
      })
      unprotect(s)
      const n = s.a[0]
      detach(n)
      expect(s.a.length).toBe(0)
      expect(getSnapshot(n)).toEqual({ x: 1 })

      s.b.push(n)
      expect(s.b.length).toBe(1)
      expect(getSnapshot(s.b)).toEqual([{ x: 1 }])
    })

    test("moving from b to a", () => {
      const s = Store.create({
        b: [{ x: 1 }]
      })
      unprotect(s)
      const n = s.b[0]
      detach(n)
      expect(s.b.length).toBe(0)
      expect(getSnapshot(n)).toEqual({ x: 1 })

      s.a.push(n)
      expect(s.a.length).toBe(1)
      expect(getSnapshot(s.a)).toEqual([{ x: 1 }])
    })
  })

  describe("moving nodes around with a post-processor", () => {
    const Task = types.model({ x: types.number })
    const Store = types.model({
      a: types.array(
        types.snapshotProcessor(Task, {
          postProcessor(sn): { x: string } {
            return {
              x: String(sn.x)
            }
          }
        })
      ),
      b: types.array(Task)
    })

    test("moving from a to b", () => {
      const s = Store.create({
        a: [{ x: 1 }]
      })
      unprotect(s)
      const n = s.a[0]
      detach(n)
      expect(s.a.length).toBe(0)
      expect(getSnapshot(n)).toEqual({ x: "1" })

      s.b.push(n)
      expect(s.b.length).toBe(1)
      expect(getSnapshot(s.b)).toEqual([{ x: "1" }])
    })

    test("moving from b to a", () => {
      const s = Store.create({
        b: [{ x: 1 }]
      })
      unprotect(s)
      const n = s.b[0]
      detach(n)
      expect(s.b.length).toBe(0)
      expect(getSnapshot(n)).toEqual({ x: 1 })

      s.a.push(n)
      expect(s.a.length).toBe(1)
      expect(getSnapshot(s.a)).toEqual([{ x: "1" }])
    })
  })

  describe("assigning instances works", () => {
    const Todo = types.model("Todo", {
      id: types.identifier
    })

    const TodoWithProcessor = types.snapshotProcessor(Todo, {
      preProcessor(snapshot: { id: string }) {
        return snapshot
      }
    })

    const Store = types
      .model("TodoStore", {
        todos: types.map(TodoWithProcessor),
        instance: types.optional(TodoWithProcessor, { id: "new" })
      })
      .actions(self => ({
        addTodo(todo: { id: string }) {
          self.todos.put(todo)
        },
        setInstance(next: { id: string }) {
          self.instance = next
        }
      }))

    test("using instances in maps work", () => {
      const store = Store.create()
      const todo = TodoWithProcessor.create({ id: "map" })

      store.addTodo(todo)

      expect(store.todos.size).toBe(1)
      expect(getSnapshot(store.todos)).toEqual({ map: { id: "map" } })
    })

    test("using instances as values works", () => {
      const store = Store.create()
      const todo = TodoWithProcessor.create({ id: "map" })

      store.setInstance(todo)

      expect(store.instance).toBe(todo)
    })

    test("using the non processed type in place of the processed one works", () => {
      const store = Store.create()
      const todo = Todo.create({ id: "map" })

      store.setInstance(todo)

      expect(store.instance).toBe(todo)
    })

    test("using the processed type in place of the non processed one works", () => {
      const store = types
        .model("Store", { instance: Todo })
        .actions(self => ({
          setInstance(next: { id: string }) {
            self.instance = next
          }
        }))
        .create({ instance: { id: "new" } })

      const todo = TodoWithProcessor.create({ id: "map" })

      store.setInstance(todo)

      expect(store.instance).toBe(todo)
    })
  })

  test("cached initial snapshots are ok", () => {
    const M2 = types.snapshotProcessor(types.model({ x: types.number }), {
      preProcessor(sn: { x: number }) {
        return { ...sn, x: 0 }
      }
    })
    const M1 = types.model({ m2: M2 })
    const M = types.model({ m1: M1 })

    const m = M.create({ m1: { m2: { x: 10 } } })
    expect(getSnapshot(m)).toEqual({
      m1: { m2: { x: 0 } }
    })
  })

  test("works with IType.is", () => {
    const Model = types.model({ x: types.number })
    const model = Model.create({ x: 1 })
    expect(Model.is(model)).toBe(true)
    expect(Model.is({ x: 1 })).toBe(true)

    const ProcessedModel = types.snapshotProcessor(Model, {
      preProcessor(sn: { y: number }) {
        const copy = { ...sn, x: sn.y }
        // @ts-ignore
        delete copy.y
        return copy
      },
      postProcessor(sn: { x: number }) {
        const copy = { ...sn, y: sn.x }
        // @ts-ignore
        delete copy.x
        return copy
      }
    })

    const processedModel = ProcessedModel.create({ y: 1 })
    expect(ProcessedModel.is(processedModel)).toBe(true)
    expect(ProcessedModel.is({ y: 1 })).toBe(true)
    expect(ProcessedModel.is(Model)).toBe(false)
  })

  describe("1776 - reconciliation in an array", () => {
    test("model with transformed property is reconciled", () => {
      const SP = types.snapshotProcessor(
        types.model({
          id: types.identifier,
          x: types.number
        }),
        {
          preProcessor(sn: { id: string; y: number }) {
            if ("x" in sn) {
              // Ensure snapshot don't run through preprocessor twice
              throw new Error("sn has already been preprocessed")
            }
            return { id: sn.id, x: sn.y }
          }
        }
      )
      const Store = types.model({ items: types.array(SP) }).actions(self => ({
        setItems(items: SnapshotIn<typeof SP>[]) {
          self.items = cast(items)
        }
      }))
      const store = Store.create({ items: [{ id: "1", y: 0 }] })
      const oldNodeId = getNodeId(store.items[0])
      store.setItems([{ id: "1", y: 1 }])
      expect(getNodeId(store.items[0])).toBe(oldNodeId)
    })

    test("model with transformed identifier attribute is reconciled", () => {
      const SP = types.snapshotProcessor(
        types.model({
          id: types.identifier
        }),
        {
          preProcessor(sn: { foo: string }) {
            return { id: sn.foo }
          }
        }
      )
      const Store = types.model({ items: types.array(SP) }).actions(self => ({
        setItems(items: SnapshotIn<typeof SP>[]) {
          self.items = cast(items)
        }
      }))
      const store = Store.create({ items: [{ foo: "1" }] })
      const oldNodeId = getNodeId(store.items[0])
      store.setItems([{ foo: "1" }])
      expect(getNodeId(store.items[0])).toBe(oldNodeId)
    })
  })

  describe("single node reconcilication", () => {
    test("model with transformed property is reconciled", () => {
      const SP = types.snapshotProcessor(
        types.model({
          id: types.identifier,
          x: types.number
        }),
        {
          preProcessor(sn: { id: string; y: number }) {
            if ("x" in sn) {
              // Ensure snapshot don't run through preprocessor twice
              throw new Error("sn has already been preprocessed")
            }
            return { id: sn.id, x: sn.y }
          }
        }
      )
      const Store = types.model({ item: SP }).actions(self => ({
        setItem(item: SnapshotIn<typeof SP>) {
          self.item = cast(item)
        }
      }))
      const store = Store.create({ item: { id: "1", y: 0 } })
      const oldNodeId = getNodeId(store.item)
      store.setItem({ id: "1", y: 1 })
      expect(getNodeId(store.item)).toBe(oldNodeId)
      expect(store.item.x).toBe(1)
    })

    test("model with transformed identifier property is reconciled", () => {
      const SP = types.snapshotProcessor(
        types.model({
          id: types.identifier
        }),
        {
          preProcessor(sn: { foo: string }) {
            return { id: sn.foo }
          }
        }
      )
      const Store = types.model({ item: SP }).actions(self => ({
        setItem(item: SnapshotIn<typeof SP>) {
          self.item = cast(item)
        }
      }))
      const store = Store.create({ item: { foo: "1" } })
      const oldNodeId = getNodeId(store.item)
      store.setItem({ foo: "1" })
      expect(getNodeId(store.item)).toBe(oldNodeId)
      expect(store.item.id).toBe("1")
    })

    test("1791 - model wrapped with maybe is reconciled", () => {
      const SP = types.snapshotProcessor(
        types.model({
          id: types.identifier,
          x: types.number
        }),
        {
          preProcessor(sn: { id: string; y: number }) {
            return { id: sn.id, x: sn.y }
          }
        }
      )
      const Store = types.model({ item: types.maybe(SP) }).actions(self => ({
        setItem(item: SnapshotIn<typeof SP>) {
          self.item = cast(item)
        }
      }))
      const store = Store.create({ item: { id: "1", y: 0 } })
      const oldNodeId = getNodeId(store.item!)
      store.setItem({ id: "1", y: 1 })
      expect(getNodeId(store.item!)).toBe(oldNodeId)
      expect(store.item?.x).toBe(1)
    })

    test("model wrapped with optional is reconciled", () => {
      const SP = types.snapshotProcessor(
        types.model({
          id: types.identifier,
          x: types.number
        }),
        {
          preProcessor(sn: { id: string; y: number }) {
            return { id: sn.id, x: sn.y }
          }
        }
      )
      const Store = types
        .model({ item: types.optional(SP, { id: "1", y: 0 }) })
        .actions(self => ({
          setItem(item?: SnapshotIn<typeof SP>) {
            self.item = cast(item)
          }
        }))
      const store = Store.create()
      const oldNodeId = getNodeId(store.item!)
      expect(store.item?.x).toBe(0)
      store.setItem({ id: "1", y: 1 })
      expect(getNodeId(store.item!)).toBe(oldNodeId)
      expect(store.item?.x).toBe(1)
      store.setItem(undefined)
      expect(getNodeId(store.item!)).toBe(oldNodeId)
      expect(store.item?.x).toBe(0)
    })
  })

  test("1777 - preProcessor wrapped in maybe accepts undefined", () => {
    const SP = types.snapshotProcessor(
      types.model({
        id: types.identifier,
        x: types.number
      }),
      {
        preProcessor(sn: { id: string; y: number }) {
          return { id: sn.id, x: sn.y }
        }
      }
    )
    const Store = types.model({ item: types.maybe(SP) }).actions(self => ({
      setItem(item?: SnapshotIn<typeof SP>) {
        self.item = cast(item)
      }
    }))
    const store = Store.create()
    expect(store.item).toBeUndefined()
    store.setItem({ id: "1", y: 1 })
    expect(store.item?.x).toBe(1)
    store.setItem(undefined)
    expect(store.item).toBeUndefined()
  })

  test("1849 - Wrapped unions don't cause infinite recursion", () => {
    const Store = types
      .model({
        prop: types.optional(
          types.snapshotProcessor(
            types.union(types.literal("a"), types.literal("b")),
            {}
          ),
          "a"
        )
      })
      .actions(self => ({
        setProp(prop: typeof self.prop) {
          self.prop = prop
        }
      }))

    const store = Store.create()
    expect(store.prop).toBe("a")
    expect(() => store.setProp("b")).not.toThrow()
    expect(store.prop).toBe("b")
  })

  test("instantiating it leaves the wrapped type's create alone", () => {
    const M = types.model({ x: types.number })
    const Scaled = types.snapshotProcessor(M, {
      preProcessor: (sn: { x: number }) => ({ x: sn.x * 10 })
    })
    const Upper = types.snapshotProcessor(types.string, {
      preProcessor: (sn: string) => sn.toUpperCase()
    })
    Scaled.create({ x: 1 })
    types.model({ s: Upper }).create({ s: "a" })

    expect(M.create({ x: 1 }).x).toBe(1)
    expect(types.string.create("a")).toBe("a")
    expect(Object.hasOwn(M, "create")).toBe(false)
    expect(Object.hasOwn(types.string, "create")).toBe(false)
  })

  // jbrowse's config schemas nest processors this way. Only the outermost
  // processor decides whether the node is created for its post-processor,
  // and here that keeps a never-read child from being created mid-destroy.
  test("destroying a never-read child under nested processors", () => {
    const M = types.model({ id: types.identifier, x: 1 })
    const Inner = types.snapshotProcessor(M, { postProcessor: sn => sn })
    const Outer = types.snapshotProcessor(Inner, { preProcessor: sn => sn })
    const root = types
      .model({ items: types.array(Outer) })
      .create({ items: [{ id: "a" }] })
    expect(() => destroy(root)).not.toThrow()
  })

  test("clone goes through the outermost processor", () => {
    const M = types.model({ x: types.string })
    const Inner = types.snapshotProcessor(M, {
      preProcessor: (sn: { x: number }) => ({ x: String(sn.x) }),
      postProcessor: (sn): { x: number } => ({ x: Number(sn.x) })
    })
    const Outer = types.snapshotProcessor(Inner, {
      preProcessor: (sn: { y: number }) => ({ x: sn.y }),
      postProcessor: (sn): { y: number } => ({ y: sn.x })
    })
    const instance = Outer.create({ y: 3 })
    const copy = clone(instance)
    expect(copy.x).toBe("3")
    expect(getSnapshot(copy)).toEqual({ y: 3 })
  })

  test("it names itself after its subtype unless given a name", () => {
    const M = types.model("Todo", { a: types.string })
    expect(types.snapshotProcessor(M, {}).name).toBe("Todo")
    expect(types.snapshotProcessor(M, {}, "Wrapped").name).toBe("Wrapped")
    // an empty name is not a name: it falls through to the subtype's
    expect(types.snapshotProcessor(M, {}, "").name).toBe("Todo")
  })

  if (process.env.NODE_ENV !== "production") {
    test("it should fail if given incorrect processor", () => {
      expect(() => {
        types.model({
          m: types.snapshotProcessor(types.number, {
            postProcessor: {} as any
          })
        })
      }).toThrowError(
        "[mobx-state-tree] postSnapshotProcessor must be a function"
      )
    })
  }
})

test("serializing or destroying a never-read post-processed child runs no hooks", () => {
  const events: string[] = []
  const Inner = types.model("Inner", { x: 1 }).actions(() => ({
    afterCreate() {
      events.push("afterCreate")
    },
    afterAttach() {
      events.push("afterAttach")
    },
    beforeDestroy() {
      events.push("beforeDestroy")
    }
  }))
  const Processed = types.snapshotProcessor(Inner, {
    postProcessor: sn => ({ ...sn, label: `x is ${sn.x}` })
  })
  const Outer = types.model("Outer", { p: types.optional(Processed, {}) })
  const outer = Outer.create()
  const snapshot = { p: { x: 1, label: "x is 1" } }
  expect(getSnapshot(outer)).toEqual(snapshot)
  destroy(outer)
  expect(events).toEqual([])
  expect(getSnapshot(outer)).toEqual(snapshot)
})

test("post-processes an instance attached under it once", () => {
  const Counter = types.snapshotProcessor(types.model("Counter", { n: 0 }), {
    postProcessor: (sn: { n: number }) => ({ ...sn, n: sn.n + 1 })
  })
  const store = types.model({ list: types.array(Counter) }).create()
  unprotect(store)

  store.list.push(Counter.create({ n: 0 }))
  expect(getSnapshot(store)).toEqual({ list: [{ n: 1 }] })

  store.list.push(detach(store.list[0]!))
  expect(getSnapshot(store)).toEqual({ list: [{ n: 1 }] })
  expect(getSnapshot(clone(store))).toEqual({ list: [{ n: 2 }] })
})

test("a union hands an instance to its own type, not to a processor of a same-shaped one", () => {
  const A = types.model("A", { x: types.number })
  const B = types.model("B", { x: types.number })
  const ProcessedA = types.snapshotProcessor(A, {
    postProcessor: sn => ({ ...sn, viaA: true })
  })
  const store = types
    .model({ item: types.maybe(types.union(ProcessedA, B)) })
    .create()
  unprotect(store)

  store.item = B.create({ x: 1 })
  expect(getType(store.item)).toBe(B)
  expect(getSnapshot(store)).toEqual({ item: { x: 1 } })

  store.item = B.create({ x: 2 })
  expect(getSnapshot(store)).toEqual({ item: { x: 2 } })

  store.item = A.create({ x: 3 })
  expect(getSnapshot(store)).toEqual({ item: { x: 3, viaA: true } })
})

test.runIf(process.env.NODE_ENV === "production")(
  "a union member that throws while matching an instance counts as a refusal",
  () => {
    const B = types.model("B", { x: types.number })
    const Boom = types.late((): typeof B => {
      throw new Error("boom")
    })
    const store = types
      .model({ item: types.union(Boom, B) })
      .create({ item: B.create({ x: 0 }) })
    unprotect(store)

    store.item = B.create({ x: 1 })
    expect(getType(store.item)).toBe(B)
    expect(store.item.x).toBe(1)
  }
)

describe("array elements under a processor keep their node across applySnapshot", () => {
  const Item = types.model("Item", { id: types.identifier, n: 0 })
  const wrapped: [string, IAnyType][] = [
    ["a model", Item],
    ["an optional", types.optional(Item, { id: "default" })],
    ["a refinement", types.refinement(Item, () => true)],
    ["a late type", types.late(() => Item)]
  ]
  test.each(wrapped)("over %s", (_name, type) => {
    const Store = types.model({
      items: types.array(types.snapshotProcessor(type, {}))
    })
    const store = Store.create({ items: [{ id: "a" }, { id: "b" }] })
    const b = store.items[1]
    applySnapshot(store, { items: [{ id: "b", n: 1 }] })
    expect(store.items[0]).toBe(b)
    expect(b.n).toBe(1)
  })
})

test.each([undefined, null])(
  "an array element whose preprocessor returns %s takes the default",
  empty => {
    const Item = types.model("Item", { id: types.identifier, n: 0 })
    const Element = types.snapshotProcessor(
      types.optional(Item, { id: "default" }, [undefined, null]),
      {
        preProcessor: (snapshot: any) => (snapshot.id ? snapshot : empty)
      }
    )
    const Store = types.model({ items: types.array(Element) })
    const store = Store.create({ items: [{ id: "a" }] })
    expect(store.items[0]!.id).toBe("a")
    applySnapshot(store, { items: [{ id: "" }] })
    expect(getSnapshot(store)).toEqual({ items: [{ id: "default", n: 0 }] })
  }
)

describe("a postProcessor sees each snapshot once", () => {
  const Joined = types.snapshotProcessor(
    types.model({ tags: types.array(types.string) }),
    { postProcessor: sn => ({ tags: sn.tags.join(",") }) }
  )

  test("when a never-read child dies with its parent", () => {
    const Parent = types.model({ items: types.array(Joined) })
    const store = types
      .model({ parent: types.maybe(Parent) })
      .create({ parent: { items: [{ tags: ["a", "b"] }] } })
    unprotect(store)
    const parent = store.parent!
    store.parent = undefined
    expect(getSnapshot(parent)).toEqual({ items: [{ tags: "a,b" }] })
  })

  test("when the root is destroyed", () => {
    const root = types
      .model({ items: types.array(Joined) })
      .create({ items: [{ tags: ["a", "b"] }] })
    destroy(root)
    expect(isAlive(root)).toBe(false)
    expect(getSnapshot(root)).toEqual({ items: [{ tags: "a,b" }] })
  })

  test("when it changes its argument", () => {
    const Doubled = types.snapshotProcessor(types.model({ n: 1 }), {
      postProcessor(sn) {
        const draft = sn as { n: number }
        draft.n *= 2
        return draft
      }
    })
    const Parent = types.model({ item: types.optional(Doubled, {}) })
    const store = types
      .model({ parent: types.optional(Parent, {}), other: 0 })
      .create({ parent: { item: { n: 3 } } })
    unprotect(store)
    const expected = { parent: { item: { n: 6 } } }
    expect(getSnapshot(store)).toEqual({ ...expected, other: 0 })
    expect(getSnapshot(store.parent)).toEqual(expected.parent)
    expect(store.parent.item.n).toBe(3)
    store.other = 1
    expect(getSnapshot(store)).toEqual({ ...expected, other: 1 })
  })
})

test("an empty map keeps its post-processed form once it is read", () => {
  const Values = types.snapshotProcessor(types.map(types.number), {
    postProcessor: sn => Object.values(sn)
  })
  const store = types
    .model({ values: types.optional(Values, {}), other: 0 })
    .create()
  unprotect(store)
  expect(getSnapshot(store)).toEqual({ values: [], other: 0 })
  expect(store.values.size).toBe(0)
  store.other = 1
  expect(getSnapshot(store)).toEqual({ values: [], other: 1 })
})

test("a post-processed snapshot without keys to compare is not mistaken for the last one", () => {
  const AsDate = types.snapshotProcessor(types.model({ ms: 0 }), {
    postProcessor: sn => new Date(sn.ms)
  })
  const Parent = types.model({ at: types.optional(AsDate, {}) })
  const store = types.model({ parent: types.optional(Parent, {}) }).create()
  unprotect(store)
  expect(getSnapshot(store).parent.at.getTime()).toBe(0)
  store.parent.at.ms = 5
  expect(getSnapshot(store).parent.at.getTime()).toBe(5)
})

test("a never-read node is post-processed again when an observable its postProcessor reads changes", () => {
  const suffix = observable.box("a")
  const Item = types.snapshotProcessor(types.model({ x: "" }), {
    postProcessor: sn => ({ x: sn.x + suffix.get() })
  })
  const store = types
    .model({ item: types.optional(Item, {}) })
    .create({ item: { x: "1" } })
  expect(getSnapshot(store)).toEqual({ item: { x: "1a" } })
  runInAction(() => {
    suffix.set("b")
  })
  expect(getSnapshot(store)).toEqual({ item: { x: "1b" } })
})

test("reading a post-processed node leaves its snapshot the same object", () => {
  const Item = types.snapshotProcessor(types.model({ x: 1 }), {
    postProcessor: sn => ({ y: sn.x })
  })
  const store = types.model({ items: types.array(Item) }).create({
    items: [{}]
  })
  const before = getSnapshot(store)
  expect(store.items[0]!.x).toBe(1)
  expect(getSnapshot(store.items[0]!)).toBe(before.items[0])
  expect(getSnapshot(store)).toBe(before)
})

test("a tree dies even when a postProcessor throws on its last snapshot", () => {
  const Item = types.snapshotProcessor(
    types.model({ label: types.maybe(types.string) }).actions(self => ({
      afterCreate() {
        self.label = "x"
      }
    })),
    { postProcessor: sn => ({ label: sn.label!.toUpperCase() }) }
  )
  const root = types.model({ item: types.optional(Item, {}) }).create()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  try {
    destroy(root)
    expect(isAlive(root)).toBe(false)
    expect(warn).toHaveBeenCalled()
  } finally {
    warn.mockRestore()
  }
})
