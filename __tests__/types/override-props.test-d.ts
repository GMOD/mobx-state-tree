// Type-only tests for how `.props()` and `types.compose` merge properties.
// Checked by `pnpm test:types`.

import { types, type Instance, type ModelProperties } from "../../src/index.ts"

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2
    ? true
    : false
function expectType<T extends true>(): T | void {}

const Overridden = types
  .model({ kept: types.string, replaced: types.string })
  .props({ replaced: types.number, added: types.boolean })
expectType<Equal<Instance<typeof Overridden>["kept"], string>>()
expectType<Equal<Instance<typeof Overridden>["replaced"], number>>()
expectType<Equal<Instance<typeof Overridden>["added"], boolean>>()

// a declared prop keeps its type beside a base typed only as ModelProperties
const base: ModelProperties = {}
const OverIndex = types.model("OverIndex", base).props({ id: types.identifier })
expectType<Equal<Instance<typeof OverIndex>["id"], string>>()

// 24 rounds of compose and props: one nested utility type per round exceeds
// TypeScript's instantiation depth limit (TS2589)
const Part = types.model({ part: 0 })
const M0 = types.model({ first: types.string })
const M1 = types.compose(M0, Part).props({ p1: 0 })
const M2 = types.compose(M1, Part).props({ p2: 0 })
const M3 = types.compose(M2, Part).props({ p3: 0 })
const M4 = types.compose(M3, Part).props({ p4: 0 })
const M5 = types.compose(M4, Part).props({ p5: 0 })
const M6 = types.compose(M5, Part).props({ p6: 0 })
const M7 = types.compose(M6, Part).props({ p7: 0 })
const M8 = types.compose(M7, Part).props({ p8: 0 })
const M9 = types.compose(M8, Part).props({ p9: 0 })
const M10 = types.compose(M9, Part).props({ p10: 0 })
const M11 = types.compose(M10, Part).props({ p11: 0 })
const M12 = types.compose(M11, Part).props({ p12: 0 })
const M13 = types.compose(M12, Part).props({ p13: 0 })
const M14 = types.compose(M13, Part).props({ p14: 0 })
const M15 = types.compose(M14, Part).props({ p15: 0 })
const M16 = types.compose(M15, Part).props({ p16: 0 })
const M17 = types.compose(M16, Part).props({ p17: 0 })
const M18 = types.compose(M17, Part).props({ p18: 0 })
const M19 = types.compose(M18, Part).props({ p19: 0 })
const M20 = types.compose(M19, Part).props({ p20: 0 })
const M21 = types.compose(M20, Part).props({ p21: 0 })
const M22 = types.compose(M21, Part).props({ p22: 0 })
const M23 = types.compose(M22, Part).props({ p23: 0 })
const M24 = types.compose(M23, Part).props({ p24: 0 })
const deep = M24.create({ first: "x" })
expectType<Equal<typeof deep.first, string>>()
expectType<Equal<typeof deep.part, number>>()
expectType<Equal<typeof deep.p24, number>>()
