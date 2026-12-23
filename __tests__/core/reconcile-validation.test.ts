import { expect, test } from "vitest"
import { applySnapshot, getSnapshot, types, unprotect } from "../../src"

function setup() {
  const validated: string[] = []
  const Name = types.refinement(types.string, value => {
    validated.push(value)
    return true
  })
  const Page = types.model({ id: types.identifier, name: Name })
  const Doc = types.model({ pages: types.array(Page) })
  const doc = Doc.create({
    pages: ["a", "b", "c", "d", "e"].map(id => ({ id, name: `name ${id}` }))
  })
  unprotect(doc)
  const pages = getSnapshot(doc).pages.slice()
  return { doc, pages, validated }
}

// development typechecks the whole snapshot up front, whatever reconcile does
const production = process.env.NODE_ENV === "production"

test("moving a child by snapshot keeps every node", () => {
  const { doc, pages, validated } = setup()
  const before = doc.pages.slice()
  pages.unshift(pages.pop()!)
  validated.length = 0
  applySnapshot(doc, { pages })
  expect(doc.pages.map(p => p.id)).toEqual(["e", "a", "b", "c", "d"])
  expect(doc.pages.map(p => before.indexOf(p))).toEqual([4, 0, 1, 2, 3])
  if (production) {
    expect(validated).toEqual([])
  }
})

test("only the changed child is validated", () => {
  const { doc, pages, validated } = setup()
  const before = doc.pages.slice()
  pages[1] = { id: "b", name: "changed" }
  validated.length = 0
  applySnapshot(doc, { pages })
  expect(doc.pages[1]).toBe(before[1])
  expect(doc.pages[1]!.name).toBe("changed")
  if (production) {
    expect(new Set(validated)).toEqual(new Set(["changed"]))
  }
})

test("a stale snapshot of a child is applied", () => {
  const { doc, pages } = setup()
  const before = doc.pages.slice()
  doc.pages[2]!.name = "edited"
  applySnapshot(doc, { pages })
  expect(doc.pages[2]).toBe(before[2])
  expect(doc.pages[2]!.name).toBe("name c")
})

if (production) {
  test("one invalid element among unchanged ones still falls back to the default", () => {
    const { doc, pages } = setup()
    pages[3] = { id: "d", name: 5 } as any
    applySnapshot(doc, { pages })
    expect(getSnapshot(doc)).toEqual({ pages: [] })
  })

  test("a sparse array falls back to the default", () => {
    const { doc } = setup()
    applySnapshot(doc, { pages: new Array(2) })
    expect(getSnapshot(doc)).toEqual({ pages: [] })
  })

  test("an id that cannot be converted to a string falls back to the default", () => {
    const { doc } = setup()
    applySnapshot(doc, { pages: [{ id: { toString: 1 }, name: "x" }] } as any)
    expect(getSnapshot(doc)).toEqual({ pages: [] })
  })

  test("a repeated child snapshot is validated, as it builds a new node", () => {
    const Item = types
      .model({
        id: types.identifier,
        u: types.union(
          types.model({ a: types.string }),
          types.model({ b: types.string })
        )
      })
      .postProcessSnapshot(sn => ({ id: sn.id }) as any)
    const Doc = types.model({ items: types.array(Item) })
    const create = () => {
      const doc = Doc.create({ items: [{ id: "a", u: { a: "x" } }] })
      unprotect(doc)
      return { doc, item: getSnapshot(doc).items[0] }
    }
    for (const build of [
      ({ item }: ReturnType<typeof create>) => [item, item],
      ({ doc, item }: ReturnType<typeof create>) => [doc.items[0], item],
      ({ doc, item }: ReturnType<typeof create>) => [item, doc.items[0]]
    ]) {
      const made = create()
      applySnapshot(made.doc, { items: build(made) } as any)
      expect(getSnapshot(made.doc)).toEqual({ items: [] })
    }
  })
}

test("a preprocessor that writes the id into the snapshot keeps the node", () => {
  const Item = types
    .model({ id: types.identifier, n: 0 })
    .preProcessSnapshot((sn: any) => {
      if (sn._id) {
        sn.id = sn._id
        delete sn._id
      }
      return sn
    })
  const Doc = types.model({ items: types.array(Item) })
  const doc = Doc.create({ items: [{ id: "a", n: 1 }] })
  unprotect(doc)
  const before = doc.items[0]
  doc.items[0] = { _id: "a", n: 2 } as any
  expect(doc.items[0]).toBe(before)
  expect(doc.items[0]!.n).toBe(2)
})
