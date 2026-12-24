import { action } from "mobx"

import {
  type BaseNode,
  assertArg,
  devMode,
  fail,
  getStateTreeNode,
  getStateTreeNodeSafe,
  getType,
  isMutable,
  isStateTreeNode,
  normalizeIdentifier,
  typeCheckFailure,
  typeCheckSuccess,
  typecheckInternal,
  type AnyNode,
  type AnyObjectNode,
  type IChildNodesMap,
  type IJsonPatch,
  type IStateTreeNode,
  type IValidationContext,
  type IValidationResult,
  type ModelPrimitive,
  type ObjectNode,
  type ScalarNode
} from "../../internal.ts"

/**
 * @internal
 * @hidden
 */
export enum TypeFlags {
  String = 1,
  Number = 1 << 1,
  Boolean = 1 << 2,
  Date = 1 << 3,
  Literal = 1 << 4,
  Array = 1 << 5,
  Map = 1 << 6,
  Object = 1 << 7,
  Frozen = 1 << 8,
  Optional = 1 << 9,
  Reference = 1 << 10,
  Identifier = 1 << 11,
  Late = 1 << 12,
  Refinement = 1 << 13,
  Union = 1 << 14,
  Null = 1 << 15,
  Undefined = 1 << 16,
  Integer = 1 << 17,
  SnapshotProcessor = 1 << 19,
  Finite = 1 << 21,
  Float = 1 << 22
}

/**
 * The value `getSubTypes()` returns when a type cannot report its subtype,
 * which is distinct from reporting that it has none (`null`).
 */
export const cannotDetermineSubtype = "cannotDetermine"

/**
 * A state tree node value.
 * @hidden
 */
export type STNValue<T, IT extends IAnyType> = T extends object
  ? T & IStateTreeNode<IT>
  : T

/** @hidden */
const $type: unique symbol = Symbol("$type")

/**
 * A type, either complex or simple.
 */
export interface IType<C, S, T> {
  // fake, will never be present, just for typing
  /** @hidden */
  readonly [$type]: undefined

  /**
   * Friendly type name. Read-only: types are shared (unions built from the
   * same members are the same object), so renaming one renames it everywhere.
   * Name a type where it is built instead — `types.model(name, ...)`,
   * `.named()`, or the `name` option of `union`/`snapshotProcessor`.
   */
  readonly name: string

  /**
   * Name of the identifier attribute or null if none.
   */
  readonly identifierAttribute?: string | undefined

  /**
   * Creates an instance for the type given an snapshot input.
   *
   * The snapshot argument is required only when leaving it out would be a
   * runtime error: the creation type has a required member (`{} extends C` is
   * false) and does not admit `undefined`, which is what a type supplying its
   * own default snapshot — an array, a map, anything `optional` — does. So
   * `types.model({ a: types.string }).create()` is a compile error rather than
   * a runtime throw, while `types.model().create()`,
   * `types.array(types.string).create()` and
   * `types.optional(types.string, "x").create()` stay valid.
   *
   * @returns An instance of that type.
   */
  create(
    ...args: {} extends C
      ? [snapshot?: C, env?: any]
      : undefined extends C
        ? [snapshot?: C, env?: any]
        : [snapshot: C, env?: any]
  ): this["Type"]

  /**
   * Checks if a given snapshot / instance is of the given type.
   *
   * @param thing Snapshot or instance to be checked.
   * @returns true if the value is of the current type, false otherwise.
   */
  is(thing: unknown): thing is C | this["Type"]

  /**
   * Run's the type's typechecker on the given value with the given validation context.
   *
   * @param thing Value to be checked, either a snapshot or an instance.
   * @param context Validation context, an array of { subpaths, subtypes } that should be validated
   * @returns The validation result, an array with the list of validation errors.
   */
  validate(thing: C, context: IValidationContext): IValidationResult

  /**
   * Gets the textual representation of the type as a string.
   */
  describe(): string

  /**
   * @deprecated use `Instance<typeof MyType>` instead.
   * @hidden
   */
  readonly Type: STNValue<T, this>

  /**
   * @deprecated do not use.
   * @hidden
   */
  readonly TypeWithoutSTN: T

  /**
   * @deprecated use `SnapshotOut<typeof MyType>` instead.
   * @hidden
   */
  readonly SnapshotType: S

  /**
   * @deprecated use `SnapshotIn<typeof MyType>` instead.
   * @hidden
   */
  readonly CreationType: C

  // Internal api's

  /**
   * @internal
   * @hidden
   */
  flags: TypeFlags
  /**
   * @internal
   * @hidden
   */
  isType: true
  /**
   * @internal
   * @hidden
   */
  instantiate(
    parent: AnyObjectNode | null,
    subpath: string,
    environment: any,
    initialValue: C | T
  ): BaseNode<C, S, T>
  /**
   * @internal
   * @hidden
   */
  reconcile(
    current: BaseNode<C, S, T>,
    newValue: C | T,
    parent: AnyObjectNode,
    subpath: string
  ): BaseNode<C, S, T>
  /**
   * @internal
   * @hidden
   */
  getSnapshot(node: BaseNode<C, S, T>, applyPostProcess?: boolean): S
  /**
   * @internal
   * @hidden
   */
  isAssignableFrom(type: IAnyType): boolean
  /**
   * @internal
   * @hidden
   */
  getSubTypes(): IAnyType[] | IAnyType | null | typeof cannotDetermineSubtype
}

/**
 * Any kind of type.
 */
export interface IAnyType extends IType<any, any, any> {}

/**
 * A simple type, this is, a type where the instance and the snapshot representation are the same.
 */
export interface ISimpleType<T> extends IType<T, T, T> {}

/** @hidden */
export type Primitives = ModelPrimitive | null | undefined

/**
 * A complex type.
 * @deprecated just for compatibility with old versions, could be deprecated on the next major version
 * @hidden
 */
export interface IComplexType<C, S, T> extends IType<C, S, T & object> {}

/**
 * Any kind of complex type.
 */
export interface IAnyComplexType extends IType<any, any, object> {}

/** @hidden */
export type ExtractCSTWithSTN<
  IT extends {
    [$type]: undefined
    CreationType: any
    SnapshotType: any
    Type: any
  }
> = IT["CreationType"] | IT["SnapshotType"] | IT["Type"]

/**
 * The instance representation of a given type.
 */
export type Instance<T> = T extends { [$type]: undefined; Type: any }
  ? T["Type"]
  : T

/**
 * The input (creation) snapshot representation of a given type.
 */
export type SnapshotIn<T> = T extends { [$type]: undefined; CreationType: any }
  ? T["CreationType"]
  : T extends IStateTreeNode<infer IT>
    ? IT["CreationType"]
    : T

/**
 * The output snapshot representation of a given type.
 */
export type SnapshotOut<T> = T extends { [$type]: undefined; SnapshotType: any }
  ? T["SnapshotType"]
  : T extends IStateTreeNode<infer IT>
    ? IT["SnapshotType"]
    : T

/**
 * A type which is equivalent to the union of SnapshotIn and Instance types of a given typeof TYPE or typeof VARIABLE.
 * For primitives it defaults to the primitive itself.
 *
 * For example:
 * - `SnapshotOrInstance<typeof ModelA> = SnapshotIn<typeof ModelA> | Instance<typeof ModelA>`
 * - `SnapshotOrInstance<typeof self.a (where self.a is a ModelA)> = SnapshotIn<typeof ModelA> | Instance<typeof ModelA>`
 *
 * Usually you might want to use this when your model has a setter action that sets a property.
 *
 * Example:
 * ```ts
 * const ModelA = types.model({
 *   n: types.number
 * })
 *
 * const ModelB = types.model({
 *   innerModel: ModelA
 * }).actions(self => ({
 *   // this will accept as property both the snapshot and the instance, whichever is preferred
 *   setInnerModel(m: SnapshotOrInstance<typeof self.innerModel>) {
 *     self.innerModel = cast(m)
 *   }
 * }))
 * ```
 */
export type SnapshotOrInstance<T> = SnapshotIn<T> | Instance<T>

/**
 * A base type produces a MST node (Node in the state tree)
 *
 * @internal
 * @hidden
 */
export abstract class BaseType<
  C,
  S,
  T,
  N extends BaseNode<any, any, any> = BaseNode<C, S, T>
> implements IType<C, S, T> {
  // `declare`, not a definite-assignment `!`: none of these five exist at
  // runtime — `$type` is the nominal brand and C/S/T/N only make the inner
  // types available to subclasses as `this["C"]` etc. Under
  // useDefineForClassFields a `!` field is still *emitted*, so every type
  // object in the process was materializing five own slots it never reads.
  declare readonly [$type]: undefined

  // these are just to make inner types avaialable to inherited classes
  declare readonly C: C
  declare readonly S: S
  declare readonly T: T
  declare readonly N: N

  // on the prototype, not on every instance: it is the same `true` for every
  // type ever built, and an own slot per type is exactly the kind of per-type
  // charge ADR 0003 is about. Assigned below the class body.
  declare readonly isType: true

  // `undefined` on the prototype rather than an own slot per type: the
  // composite types leave the name unset (see `name` below), so for a union or
  // an optional this field only ever held `undefined`. The own slot appears
  // when a name is actually assigned, which is the same trick as `isType`.
  declare private _name?: string

  /**
   * Builds the name of a type that does not get one handed to it. Composite
   * types (`union`, `array`, `map`, `reference`, ...) override this to fold
   * their members' names; see {@link name}. It runs after construction, so
   * unlike a `super(...)` argument it can read the subclass's own fields.
   */
  protected computeName(): string {
    // istanbul ignore next
    throw fail(`${this.constructor.name} has neither a name nor a computeName`)
  }

  /**
   * Friendly type name.
   *
   * A composite type folds its members' names, which for a union is a map +
   * join over every member — and the result is read only by error messages and
   * `describe()`. So those types leave it unset and it is built on first read
   * and cached: a union that never fails a typecheck never builds one, and
   * jbrowse builds a union per config slot, tens of thousands per session load.
   *
   * Deliberately not a lambda passed to the constructor: that allocated a
   * closure per type (the very cost being avoided) and made two separately
   * built but equivalent types compare unequal, since the closures differ.
   */
  get name(): string {
    return (this._name ??= this.computeName())
  }

  set name(value: string) {
    this._name = value
  }

  constructor(name?: string) {
    if (name !== undefined) {
      this._name = name
    }
  }

  create(snapshot?: C, environment?: any) {
    typecheckInternal(this, snapshot)
    return this.instantiate(null, "", environment, snapshot!).value
  }

  getSnapshot(_node: N, _applyPostProcess?: boolean): S {
    // istanbul ignore next
    throw fail("unimplemented method")
  }

  abstract reconcile(
    current: N,
    newValue: C | T,
    parent: AnyObjectNode,
    subpath: string
  ): N

  abstract instantiate(
    parent: AnyObjectNode | null,
    subpath: string,
    environment: any,
    initialValue: C | T
  ): N

  declare abstract flags: TypeFlags

  describe(): string {
    return this.name
  }

  abstract isValidSnapshot(
    value: C,
    context: IValidationContext
  ): IValidationResult

  isAssignableFrom(type: IAnyType): boolean {
    return type === this
  }

  validate(value: C | T, context: IValidationContext): IValidationResult {
    const node = getStateTreeNodeSafe(value)
    if (node) {
      const valueType = getType(value)
      return this.isAssignableFrom(valueType)
        ? typeCheckSuccess()
        : typeCheckFailure(context, value)
      // it is tempting to compare snapshots, but in that case we should always clone on assignments...
    }

    return this.isValidSnapshot(value as C, context)
  }

  is(thing: unknown): thing is any {
    return this.validate(thing as C, [{ path: "", type: this }]).length === 0
  }

  get Type(): any {
    // istanbul ignore next
    throw fail(
      "Factory.Type should not be actually called. It is just a Type signature that can be used at compile time with Typescript, by using `typeof type.Type`"
    )
  }
  get TypeWithoutSTN(): any {
    // istanbul ignore next
    throw fail(
      "Factory.TypeWithoutSTN should not be actually called. It is just a Type signature that can be used at compile time with Typescript, by using `typeof type.TypeWithoutSTN`"
    )
  }
  get SnapshotType(): any {
    // istanbul ignore next
    throw fail(
      "Factory.SnapshotType should not be actually called. It is just a Type signature that can be used at compile time with Typescript, by using `typeof type.SnapshotType`"
    )
  }
  get CreationType(): any {
    // istanbul ignore next
    throw fail(
      "Factory.CreationType should not be actually called. It is just a Type signature that can be used at compile time with Typescript, by using `typeof type.CreationType`"
    )
  }

  abstract getSubTypes():
    IAnyType[] | IAnyType | null | typeof cannotDetermineSubtype
}
BaseType.prototype.create = action(BaseType.prototype.create)
// Defaults that every type shares, kept off the individual type objects. See
// `isType` and `_name` in the class body.
Object.assign(BaseType.prototype as object, { isType: true, _name: undefined })

/**
 * @internal
 * @hidden
 */
export type ExtractNodeType<IT extends IAnyType> =
  IT extends BaseType<any, any, any, infer N> ? N : never

/**
 * A complex type produces a MST node (Node in the state tree)
 *
 * @internal
 * @hidden
 */
export abstract class ComplexType<C, S, T> extends BaseType<
  C,
  S,
  T,
  ObjectNode<C, S, T>
> {
  identifierAttribute?: string | undefined

  override create(snapshot: C = this.getDefaultSnapshot(), environment?: any) {
    return super.create(snapshot, environment)
  }

  getValue(node: this["N"]): T {
    node.createObservableInstanceIfNeeded()
    return node.storedValue
  }

  abstract getDefaultSnapshot(): C

  abstract createNewInstance(childNodes: IChildNodesMap): T
  abstract finalizeNewInstance(node: this["N"], instance: any): void

  abstract applySnapshot(node: this["N"], snapshot: C): void
  abstract applyPatchLocally(
    node: this["N"],
    subpath: string,
    patch: IJsonPatch
  ): void
  abstract processInitialSnapshot(childNodes: IChildNodesMap): S

  abstract getChildren(node: this["N"]): ReadonlyArray<AnyNode>
  abstract getChildNode(node: this["N"], key: string): AnyNode
  abstract getChildType(propertyName?: string): IAnyType
  // fills `childNodes` in as it goes, so the children built before one throws
  // can be discarded
  abstract initializeChildNodes(
    node: this["N"],
    childNodes: IChildNodesMap,
    snapshot: any
  ): void
  abstract removeChild(node: this["N"], subpath: string): void

  // throws if removeChild would be refused because the slot cannot be empty
  assertRemovable(_subpath: string): void {}

  isMatchingSnapshotId(current: this["N"], snapshot: C): boolean {
    return (
      !current.identifierAttribute ||
      current.identifier ===
        normalizeIdentifier((snapshot as any)[current.identifierAttribute])
    )
  }

  private tryToReconcileNode(
    current: this["N"],
    newValue: C | T,
    parent: AnyObjectNode
  ) {
    // a replacement that failed leaves the node it killed in a live parent
    if (current.isDetaching || (!current.isAlive && parent.isAlive)) {
      return false
    }
    if ((current.snapshot as any) === newValue) {
      // newValue is the current snapshot of the node, noop
      return true
    }
    if (isStateTreeNode(newValue) && getStateTreeNode(newValue) === current) {
      // the current node is the same as the new one
      return true
    }
    if (
      current.type === this &&
      isMutable(newValue) &&
      !isStateTreeNode(newValue) &&
      this.isMatchingSnapshotId(current, newValue as any)
    ) {
      // the newValue has no node, so can be treated like a snapshot
      // we can reconcile
      current.applySnapshot(newValue as C)
      return true
    }
    return false
  }

  reconcile(
    current: this["N"],
    newValue: C | T,
    parent: AnyObjectNode,
    subpath: string
  ): this["N"] {
    const nodeReconciled = this.tryToReconcileNode(current, newValue, parent)
    if (nodeReconciled) {
      current.setParent(parent, subpath)
      return current
    }

    const newNode = getStateTreeNodeSafe(newValue)
    if (newNode) {
      newNode.assertAttachable()
      if (!current.isDetaching && newNode.isWithin(current)) {
        throw fail(
          `Cannot assign ${newNode} to '${parent.path}/${subpath}': it is part of ${current}, which it would replace.`
        )
      }
      // refused before current dies, in exactly the cases the attach below
      // refuses after it: setParent's dev assertion, createObjectNode for a
      // node this type cannot adopt, and production's mergeCache, which only
      // gets past a node holding a stale cache of its own
      if (
        newNode.parent &&
        newNode.parent !== parent &&
        (devMode() ||
          !newNode.identifierCache ||
          !this.isAssignableFrom(newNode.type))
      ) {
        throw fail(
          `Cannot add an object to a state tree if it is already part of the same or another state tree. Tried to assign an object to '${parent.path}/${subpath}', but it lives already at '${newNode.path}'`
        )
      }
    }
    // current node cannot be recycled in any way
    current.die() // noop if detaching
    if (newNode && this.isAssignableFrom(newNode.type)) {
      newNode.setParent(parent, subpath)
      return newNode
    }
    // nothing to do, we have to create a new node
    return this.instantiate(parent, subpath, undefined, newValue)
  }

  getSubTypes() {
    return null
  }
}

/**
 * @internal
 * @hidden
 */
export abstract class SimpleType<C, S, T> extends BaseType<
  C,
  S,
  T,
  ScalarNode<C, S, T>
> {
  abstract override instantiate(
    parent: AnyObjectNode | null,
    subpath: string,
    environment: any,
    initialValue: C
  ): this["N"]

  createNewInstance(snapshot: C): T {
    return snapshot as any
  }

  getValue(node: this["N"]): T {
    return node.storedValue
  }

  override getSnapshot(node: this["N"]): S {
    return node.storedValue
  }

  reconcile(
    current: this["N"],
    newValue: C,
    parent: AnyObjectNode,
    subpath: string
  ): this["N"] {
    // reconcile only if type and value are still the same, and only if the node is not detaching
    if (
      !current.isDetaching &&
      current.type === this &&
      (current.storedValue === newValue ||
        // the timestamp of the Date it holds
        (this.getSnapshot(current) as unknown) === newValue ||
        // NaN over NaN is unchanged too. Not Object.is, which tells 0 from -0
        (Number.isNaN(newValue) && Number.isNaN(current.storedValue)))
    ) {
      return current
    }
    const res = this.instantiate(parent, subpath, undefined, newValue)
    current.die() // noop if detaching
    return res
  }

  getSubTypes() {
    return null
  }
}

/**
 * Returns if a given value represents a type.
 *
 * @param value Value to check.
 * @returns `true` if the value is a type.
 */
export function isType(value: unknown): value is IAnyType {
  return (
    typeof value === "object" && (value as IAnyType | null)?.isType === true
  )
}

/**
 * The one type a wrapper hands everything to: what an `optional`,
 * `stripDefault`, `refinement`, `snapshotProcessor` or (resolved) `late`
 * wraps. `undefined` for any other type, including a union, which picks a type
 * per value.
 *
 * Resolves a `late` type's definition if it has not been read yet.
 */
export function getWrappedType(type: IAnyType): IAnyType | undefined {
  const subtype = type.getSubTypes()
  return isType(subtype) ? subtype : undefined
}

/**
 * Strips every wrapper {@link getWrappedType} sees through, down to the type
 * that actually builds the value: for a complex type `T`,
 * `getType(T.create(snapshot)) === unwrapType(T)`.
 *
 * `types.model({ xs: types.array(X) }).properties.xs`, for instance, is an
 * `optional` whose unwrapped type is the array type.
 */
export function unwrapType(type: IAnyType): IAnyType {
  const wrapped = getWrappedType(type)
  return wrapped ? unwrapType(wrapped) : type
}

/**
 * @internal
 * @hidden
 */
export function assertIsType(type: IAnyType, argNumber: number | number[]) {
  assertArg(type, isType, "mobx-state-tree type", argNumber)
}
