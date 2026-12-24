// A/B for operations whose cost grows differently with size in the two builds.
// Each scenario runs at several sizes, so the ratio is read against n.
//
// Usage: node scripts/ab-scaling.mjs <baselineDistDir> <newDistDir> [rounds] [scenario]
process.env.NODE_ENV = "production"
Object.defineProperty(process, "env", { value: { ...process.env } })

const [, , baseDir, newDir, roundsArg, only] = process.argv
const ROUNDS = Number(roundsArg || 5)

const SIZES = {
  push: [1000, 4000],
  pop: [1000, 4000],
  assignOne: [1000, 4000],
  replaceAll: [1000, 4000],
  replaceAllUnidentified: [1000, 4000],
  reverseStrings: [1000, 4000],
  createIdentified: [1000, 4000],
  createWideUnion: [50, 200]
}

const time = fn => {
  const t = performance.now()
  fn()
  return performance.now() - t
}

async function load(distDir) {
  const mst = await import(
    new URL(`${distDir}/mobx-state-tree.mjs`, `file://${process.cwd()}/`).href
  )
  const { types, applySnapshot, unprotect } = mst

  const Item = types.model("Item", {
    id: types.identifier,
    x: 0,
    y: 0,
    name: ""
  })
  const Plain = types.model("Plain", { x: 0, y: 0, name: "" })
  const items = (n, prefix) =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, x: i }))
  const readArray = (type, snapshot) => {
    const array = types.array(type).create(snapshot)
    unprotect(array)
    for (const child of array) {
      void child
    }
    return array
  }

  return {
    // n pushes, one at a time
    push(n) {
      const array = readArray(Item, [])
      const next = items(n, "a")
      return time(() => {
        for (const item of next) {
          array.push(item)
        }
      })
    },
    // n pops, one at a time
    pop(n) {
      const array = readArray(Item, items(n, "a"))
      return time(() => {
        for (let i = 0; i < n; i++) {
          array.pop()
        }
      })
    },
    // 100 writes of one element in an array of n
    assignOne(n) {
      const array = readArray(Item, items(n, "a"))
      const next = items(100, "b")
      return time(() => {
        for (const item of next) {
          array[n >> 1] = item
        }
      })
    },
    // applySnapshot where every id is new
    replaceAll(n) {
      const array = readArray(Item, items(n, "a"))
      const next = items(n, "b")
      return time(() => applySnapshot(array, next))
    },
    // the same for models with no identifier, in reverse order
    replaceAllUnidentified(n) {
      const array = readArray(
        Plain,
        Array.from({ length: n }, (_, x) => ({ x }))
      )
      const next = Array.from({ length: n }, (_, i) => ({ x: n - i }))
      return time(() => applySnapshot(array, next))
    },
    reverseStrings(n) {
      const strings = Array.from({ length: n }, (_, i) => `s${i}`)
      const array = readArray(types.string, strings)
      const next = strings.slice().reverse()
      return time(() => applySnapshot(array, next))
    },
    createIdentified(n) {
      const next = items(n, "a")
      return time(() => readArray(Item, next))
    },
    // 2,000 elements of a union with n members told apart by a literal `type`
    createWideUnion(n) {
      const members = Array.from({ length: n }, (_, i) =>
        types.model(`M${i}`, { type: types.literal(`t${i}`), x: 0 })
      )
      const Union = types.union(...members)
      const next = Array.from({ length: 2000 }, (_, i) => ({
        type: `t${i % n}`,
        x: i
      }))
      return time(() => readArray(Union, next))
    }
  }
}

const median = xs => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const ms = x => x.toFixed(2).padStart(10)

const A = await load(baseDir)
const B = await load(newDir)
for (const [name, sizes] of Object.entries(SIZES)) {
  if (!only || only === name) {
    for (const n of sizes) {
      A[name](n)
      B[name](n)
      const a = []
      const b = []
      for (let r = 0; r < ROUNDS; r++) {
        if (r % 2) {
          b.push(B[name](n))
          a.push(A[name](n))
        } else {
          a.push(A[name](n))
          b.push(B[name](n))
        }
      }
      const ma = median(a)
      const mb = median(b)
      console.log(
        `${name.padEnd(23)} n=${String(n).padEnd(6)} base ${ms(ma)} ms   new ${ms(mb)} ms   ${(ma / mb).toFixed(1)}x`
      )
    }
  }
}
