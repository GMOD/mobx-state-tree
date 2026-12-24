import {
  type IInterceptor,
  type IKeyValueMap,
  type IMapDidChange,
  type IMapWillChange,
  type Lambda,
  ObservableMap,
  _interceptReads,
  action,
  intercept,
  isObservableMap,
  observe,
  values
} from "mobx"

import {
  type AnyNode,
  type AnyObjectNode,
  ComplexType,
  EMPTY_OBJECT,
  type ExtractCSTWithSTN,
  type HookInitializers,
  type IAnyModelType,
  type IAnyStateTreeNode,
  type IAnyType,
  type IChildNodesMap,
  type IHooksGetter,
  type IJsonPatch,
  type IType,
  type IValidationContext,
  type IValidationResult,
  BaseIdentifierType,
  ModelType,
  NO_HOOK_INITIALIZERS,
  ObjectNode,
  TypeFlags,
  appendHookInitializer,
  asArray,
  assertIsType,
  cannotDetermineSubtype,
  createObjectNode,
  discardBuilt,
  devMode,
  escapeJsonPath,
  fail,
  getContextForPath,
  getStateTreeNode,
  installHookInitializers,
  isMutable,
  isPlainObject,
  isStateTreeNode,
  isType,
  unwrapType,
  isValidIdentifier,
  normalizeIdentifier,
  popContext,
  typeCheckFailure,
  typeCheckSuccess,
  typecheckInternal
} from "../../internal.ts"

/** @hidden */
export interface IMapType<IT extends IAnyType> extends IType<
  IKeyValueMap<IT["CreationType"]> | undefined,
  IKeyValueMap<IT["SnapshotType"]>,
  IMSTMap<IT>
> {
  hooks(hooks: IHooksGetter<IMSTMap<IT>>): IMapType<IT>
  /** the value type of the map */
  getChildType(): IT
}

/**
 * The forms `merge` and `replace` accept, mirroring mobx's
 * `IObservableMapInitialValues` with MST's snapshot-or-instance value type.
 */
type IMSTMapInitialValues<IT extends IAnyType> =
  | IMSTMap<IType<any, any, IT["TypeWithoutSTN"]>>
  | IKeyValueMap<ExtractCSTWithSTN<IT>>
  | Map<string | number, ExtractCSTWithSTN<IT>>
  | readonly (readonly [string | number, ExtractCSTWithSTN<IT>])[]

/** @hidden */
export interface IMSTMap<IT extends IAnyType> {
  // bases on ObservableMap, but fine tuned to the auto snapshot conversion of MST

  clear(): void
  delete(key: string | number): boolean
  forEach(
    callbackfn: (value: IT["Type"], key: string, map: this) => void,
    thisArg?: any
  ): void
  get(key: string | number): IT["Type"] | undefined
  has(key: string | number): boolean
  set(key: string | number, value: ExtractCSTWithSTN<IT>): this
  readonly size: number
  put(value: ExtractCSTWithSTN<IT>): IT["Type"]
  keys(): IterableIterator<string>
  values(): IterableIterator<IT["Type"]>
  entries(): IterableIterator<[string, IT["Type"]]>
  [Symbol.iterator](): IterableIterator<[string, IT["Type"]]>
  /** Merge another object into this map, returns self. */
  merge(other?: IMSTMapInitialValues<IT>): this
  replace(values: IMSTMapInitialValues<IT>): this

  toJSON(): IKeyValueMap<IT["SnapshotType"]>

  toString(): string
  [Symbol.toStringTag]: "Map"

  /**
   * Observes this object. Triggers for the events 'add', 'update' and 'delete'.
   * See: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Object/observe
   * for callback details
   */
  observe(
    listener: (changes: IMapDidChange<string, IT["Type"]>) => void,
    fireImmediately?: boolean
  ): Lambda
  intercept(handler: IInterceptor<IMapWillChange<string, IT["Type"]>>): Lambda
}

const needsIdentifierError = `Map.put can only be used to store complex values that have an identifier type attribute`

const mismatchedKeyError = (identifier: string, expected: string) =>
  `A map of objects containing an identifier should always store the object under their own identifier. Trying to store key '${identifier}', but expected: '${expected}'`

function setOwn(target: Record<string, unknown>, key: string, value: unknown) {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  } else {
    target[key] = value
  }
}

function tryCollectModelTypes(
  type: IAnyType,
  modelTypes: Array<IAnyModelType>
): boolean {
  const subtypes = type.getSubTypes()
  if (subtypes === cannotDetermineSubtype) {
    return false
  }
  if (subtypes) {
    const subtypesArray = asArray(subtypes)
    for (const subtype of subtypesArray) {
      if (!tryCollectModelTypes(subtype, modelTypes)) {
        return false
      }
    }
  }
  if (type instanceof ModelType) {
    modelTypes.push(type)
  }
  return true
}

/**
 * @internal
 * @hidden
 */
export enum MapIdentifierMode {
  UNKNOWN,
  YES,
  NO
}

class MSTMap<IT extends IAnyType> extends ObservableMap<string, any> {
  override get(key: string): IT["Type"] | undefined {
    // maybe this is over-enthousiastic? normalize numeric keys to strings
    return super.get(`${key}`)
  }

  override has(key: string) {
    return super.has(`${key}`)
  }

  override delete(key: string | number) {
    return super.delete(`${key}`)
  }

  override set(key: string, value: ExtractCSTWithSTN<IT>): this {
    return super.set(`${key}`, value)
  }

  // mobx looks each key it was given up again after set(), so a numeric key,
  // which is stored as a string, would be dropped from the result
  override replace(values: any): this {
    const isEntries =
      Array.isArray(values) || values instanceof Map || isObservableMap(values)
    super.replace(
      isEntries
        ? new Map(Array.from(values, ([key, value]) => [`${key}`, value]))
        : values
    )
    return this
  }

  put(value: ExtractCSTWithSTN<IT>): IT["Type"] {
    if (!value) {
      throw fail(`Map.put cannot be used to set empty values`)
    }
    if (isStateTreeNode(value)) {
      const node = getStateTreeNode(value)
      if (devMode()) {
        if (!node.identifierAttribute) {
          throw fail(needsIdentifierError)
        }
      }
      if (node.identifier === null) {
        throw fail(needsIdentifierError)
      }
      this.set(node.identifier, value)
      return value
    } else if (!isMutable(value)) {
      throw fail(`Map.put can only be used to store complex values`)
    } else {
      const mapNode = getStateTreeNode(this)
      const mapType = mapNode.type as MapType<any>

      if (mapType.identifierMode !== MapIdentifierMode.YES) {
        throw fail(needsIdentifierError)
      }

      const idAttr = mapType.mapIdentifierAttribute!
      const id = (value as any)[idAttr]
      if (!isValidIdentifier(id)) {
        // try again but this time after creating a node for the value
        // since it might be an optional identifier
        return this.put(
          mapType.getChildType().create(value, mapNode.root.environment)
        )
      }
      const key = normalizeIdentifier(id)
      this.set(key, value)
      return this.get(key)
    }
  }
}

/**
 * @internal
 * @hidden
 */
export class MapType<IT extends IAnyType> extends ComplexType<
  IKeyValueMap<IT["CreationType"]> | undefined,
  IKeyValueMap<IT["SnapshotType"]>,
  IMSTMap<IT>
> {
  identifierMode: MapIdentifierMode = MapIdentifierMode.UNKNOWN
  mapIdentifierAttribute: string | undefined = undefined
  readonly flags = TypeFlags.Map

  constructor(
    private readonly _subType: IT,
    private readonly hookInitializers: HookInitializers<
      IMSTMap<IT>
    > = NO_HOOK_INITIALIZERS
  ) {
    super()
    this._determineIdentifierMode()
  }

  protected override computeName(): string {
    return `Map<string, ${this._subType.name}>`
  }

  hooks(hooks: IHooksGetter<IMSTMap<IT>>) {
    return new MapType(
      this._subType,
      appendHookInitializer(this.hookInitializers, hooks)
    )
  }

  instantiate(
    parent: AnyObjectNode | null,
    subpath: string,
    environment: any,
    initialValue: this["C"] | this["T"]
  ): this["N"] {
    this._determineIdentifierMode()
    return createObjectNode(this, parent, subpath, environment, initialValue)
  }

  private _determineIdentifierMode() {
    if (this.identifierMode !== MapIdentifierMode.UNKNOWN) {
      return
    }

    const modelTypes: IAnyModelType[] = []
    if (tryCollectModelTypes(this._subType, modelTypes)) {
      const identifierAttribute: string | undefined = modelTypes.reduce(
        (current: IAnyModelType["identifierAttribute"], type) => {
          if (!type.identifierAttribute) {
            return current
          }
          if (current && current !== type.identifierAttribute) {
            throw fail(
              `The objects in a map should all have the same identifier attribute, expected '${current}', but child of type '${type.name}' declared attribute '${type.identifierAttribute}' as identifier`
            )
          }
          return type.identifierAttribute
        },
        undefined as IAnyModelType["identifierAttribute"]
      )

      if (identifierAttribute) {
        this.identifierMode = MapIdentifierMode.YES
        this.mapIdentifierAttribute = identifierAttribute
      } else {
        this.identifierMode = MapIdentifierMode.NO
      }
    }
  }

  initializeChildNodes(
    objNode: this["N"],
    childNodes: IChildNodesMap,
    initialSnapshot: this["C"] = {}
  ): void {
    const subType = (objNode.type as this)._subType
    Object.keys(initialSnapshot).forEach(name => {
      setOwn(
        childNodes,
        name,
        subType.instantiate(objNode, name, undefined, initialSnapshot[name])
      )
    })
  }

  createNewInstance(childNodes: IChildNodesMap): this["T"] {
    // undefined is mobx's enhancer argument, left at its deep default
    return new MSTMap(childNodes, undefined, this.name) as any
  }

  finalizeNewInstance(
    node: this["N"],
    instance: ObservableMap<string, any>
  ): void {
    _interceptReads(instance, node.unbox)

    installHookInitializers(
      (node.type as this).hookInitializers,
      node,
      instance as unknown as IMSTMap<IT>
    )

    intercept(instance, this.willChange)
    observe(instance, this.didChange)
  }

  getChildren(node: this["N"]): ReadonlyArray<AnyNode> {
    // return (node.storedValue as ObservableMap<any>).values()
    return values(node.storedValue)
  }

  getChildNode(node: this["N"], key: string): AnyNode {
    const childNode = node.storedValue.get(`${key}`)
    if (!childNode) {
      throw fail(`Not a child ${key}`)
    }
    return childNode
  }

  willChange(
    change: IMapWillChange<string, AnyNode>
  ): IMapWillChange<string, AnyNode> | null {
    const node = getStateTreeNode(change.object as IAnyStateTreeNode)
    const key = change.name
    node.assertWritable({ subpath: key })
    const mapType = node.type as this
    const subType = mapType._subType

    switch (change.type) {
      case "update":
        {
          const { newValue } = change
          const oldValue = change.object.get(key)
          if (newValue === oldValue) {
            return null
          }
          typecheckInternal(subType, newValue)
          mapType.assertStorableUnder(key, newValue)
          const current = node.getChildNode(key)
          const reconciled = subType.reconcile(current, newValue, node, key)
          mapType.processIdentifier(
            node,
            key,
            reconciled,
            reconciled !== current && !isStateTreeNode(newValue)
          )
          change.newValue = reconciled
        }
        break
      case "add":
        {
          const { newValue } = change
          typecheckInternal(subType, newValue)
          mapType.assertStorableUnder(key, newValue)
          change.newValue = subType.instantiate(node, key, undefined, newValue)
          mapType.processIdentifier(
            node,
            key,
            change.newValue,
            !isStateTreeNode(newValue)
          )
        }
        break
    }
    return change
  }

  // an instance's identifier is fixed, and so is a snapshot's when no
  // processor stands between it and a plain identifier, so a mismatch is
  // refused before the write kills the node it replaces or adopts this one
  private assertStorableUnder(key: string, value: unknown): void {
    if (this.identifierMode !== MapIdentifierMode.YES) {
      return
    }
    const identifier = isStateTreeNode(value)
      ? getStateTreeNode(value).identifier
      : this.fixedSnapshotIdentifier(value)
    if (identifier != null && identifier !== key) {
      throw fail(mismatchedKeyError(identifier, key))
    }
  }

  private fixedSnapshotIdentifier(value: unknown): string | undefined {
    const subType = this._subType
    if (
      subType instanceof ModelType &&
      !subType.preProcessor &&
      subType.identifierAttribute &&
      isPlainObject(value)
    ) {
      const id = value[subType.identifierAttribute]
      if (
        (typeof id === "string" || typeof id === "number") &&
        subType.properties[subType.identifierAttribute] instanceof
          BaseIdentifierType
      ) {
        return normalizeIdentifier(id)
      }
    }
    return undefined
  }

  // `built`: the node was made from a snapshot for this write, and nothing can
  // reach it once the write is refused
  private processIdentifier(
    mapNode: this["N"],
    expected: string,
    node: AnyNode,
    built: boolean
  ): void {
    if (
      this.identifierMode === MapIdentifierMode.YES &&
      node instanceof ObjectNode
    ) {
      const identifier = node.identifier
      if (identifier !== null && identifier !== expected) {
        if (built) {
          discardBuilt(mapNode, [node])
        }
        throw fail(mismatchedKeyError(identifier, expected))
      }
    }
  }

  override getSnapshot(node: this["N"]): this["S"] {
    const res: any = {}
    node.getChildren().forEach(childNode => {
      // the death snapshot is taken after the children died and lost their path
      const key = childNode.subpathUponDeath ?? childNode.subpath
      setOwn(res, key, childNode.snapshot)
    })
    return res
  }

  processInitialSnapshot(childNodes: IChildNodesMap): this["S"] {
    const processed: any = {}
    Object.keys(childNodes).forEach(key => {
      setOwn(processed, key, childNodes[key]!.initialSnapshot)
    })
    return processed
  }

  didChange(change: IMapDidChange<string, AnyNode>): void {
    const node = getStateTreeNode(change.object as IAnyStateTreeNode)
    switch (change.type) {
      case "update":
        return void node.emitPatch(
          {
            op: "replace",
            path: escapeJsonPath(change.name),
            value: change.newValue.snapshot,
            oldValue: change.oldValue ? change.oldValue.snapshot : undefined
          },
          node
        )
      case "add":
        return void node.emitPatch(
          {
            op: "add",
            path: escapeJsonPath(change.name),
            value: change.newValue.snapshot,
            oldValue: undefined
          },
          node
        )
      case "delete":
        // a node got deleted, get the old snapshot and make the node die
        const oldSnapshot = change.oldValue.snapshot
        change.oldValue.die()
        // emit the patch
        return void node.emitPatch(
          {
            op: "remove",
            path: escapeJsonPath(change.name),
            oldValue: oldSnapshot
          },
          node
        )
    }
  }

  applyPatchLocally(node: this["N"], subpath: string, patch: IJsonPatch): void {
    const target = node.storedValue
    switch (patch.op) {
      case "add":
      case "replace":
        target.set(subpath, patch.value)
        break
      case "remove":
        target.delete(subpath)
        break
    }
  }

  applySnapshot(node: this["N"], snapshot: this["C"]): void {
    typecheckInternal(this, snapshot)
    const target = node.storedValue
    // keys present before the apply, minus the ones the snapshot (re)sets — what
    // remains has to be deleted. A Set rather than a plain object: it needs no
    // sentinel values, no second pass to find the survivors, and it can hold keys
    // like "__proto__", which an object literal silently swallows.
    const staleKeys = new Set(target.keys())
    if (snapshot) {
      // Don't use target.replace, as it will throw away all existing items first
      for (const key in snapshot) {
        target.set(key, snapshot[key])
        staleKeys.delete(key)
      }
    }
    for (const key of staleKeys) {
      target.delete(key)
    }
  }

  getChildType(): IT {
    return this._subType
  }

  isValidSnapshot(
    value: this["C"],
    context: IValidationContext
  ): IValidationResult {
    if (!isPlainObject(value)) {
      return typeCheckFailure(context, value, "Value is not a plain object")
    }

    for (const key of Object.keys(value)) {
      getContextForPath(context, key, this._subType)
      const errors = this._subType.validate(value[key], context)
      popContext(context)
      if (errors.length > 0) {
        return errors
      }
    }
    return typeCheckSuccess()
  }

  getDefaultSnapshot(): this["C"] {
    return EMPTY_OBJECT
  }

  removeChild(node: this["N"], subpath: string) {
    node.storedValue.delete(subpath)
  }
}
MapType.prototype.applySnapshot = action(MapType.prototype.applySnapshot)

/**
 * `types.map` - Creates a key based collection type who's children are all of a uniform declared type.
 * If the type stored in a map has an identifier, it is mandatory to store the child under that identifier in the map.
 *
 * This type will always produce [observable maps](https://mobx.js.org/api.html#observablemap)
 *
 * Example:
 * ```ts
 * const Todo = types.model({
 *   id: types.identifier,
 *   task: types.string
 * })
 *
 * const TodoStore = types.model({
 *   todos: types.map(Todo)
 * })
 *
 * const s = TodoStore.create({ todos: {} })
 * unprotect(s)
 * s.todos.set(17, { task: "Grab coffee", id: 17 })
 * s.todos.put({ task: "Grab cookie", id: 18 }) // put will infer key from the identifier
 * console.log(s.todos.get(17).task) // prints: "Grab coffee"
 * ```
 *
 * @param subtype
 * @returns
 */
export function map<IT extends IAnyType>(subtype: IT): IMapType<IT> {
  assertIsType(subtype, 1)
  return new MapType<IT>(subtype)
}

/**
 * Returns if a type is a map type, or wraps or unions one. For the map type
 * itself, use {@link asMapType}.
 */
export function isMapType(type: IAnyType): boolean {
  return isType(type) && (type.flags & TypeFlags.Map) > 0
}

/**
 * The map type `type` builds its values with, seeing through the wrappers
 * {@link unwrapType} does, or `undefined` if that is not a map type.
 */
export function asMapType(type: IAnyType): IMapType<IAnyType> | undefined {
  const unwrapped = unwrapType(type)
  return unwrapped instanceof MapType ? unwrapped : undefined
}
