import {
  type IObjectDidChange,
  type IObjectWillChange,
  _getAdministration,
  _interceptReads,
  action,
  computed,
  defineProperty,
  getAtom,
  type IAtom,
  intercept,
  isComputedProp,
  isObservableProp,
  makeObservable,
  observable,
  observe,
  set
} from "mobx"

import {
  type AnyNode,
  type AnyObjectNode,
  ArrayType,
  ComplexType,
  EMPTY_ARRAY,
  EMPTY_OBJECT,
  type FunctionWithFlag,
  isHookName,
  type IAnyStateTreeNode,
  type IAnyType,
  type IChildNodesMap,
  type IJsonPatch,
  type IType,
  type IValidationContext,
  type IValidationResult,
  type Instance,
  MapType,
  TypeFlags,
  type _CustomOrOther,
  type _NotCustomized,
  addHiddenFinalProp,
  addHiddenWritableProp,
  assertArg,
  assertIsString,
  createActionInvoker,
  createObjectNode,
  devMode,
  escapeJsonPath,
  fail,
  freeze,
  getContextForPath,
  getPrimitiveFactoryFromValue,
  getStateTreeNode,
  isPlainObject,
  isPrimitive,
  isStateTreeNode,
  isType,
  unwrapType,
  mobxShallow,
  optional,
  shouldStripChildFromSnapshot,
  popContext,
  typeCheckFailure,
  typeCheckSuccess,
  typecheckInternal
} from "../../internal.ts"

const PRE_PROCESS_SNAPSHOT = "preProcessSnapshot"
const POST_PROCESS_SNAPSHOT = "postProcessSnapshot"

/** @internal @hidden */
export const EXTEND_INSTANCE_ACTION = "@@extendInstance"

/**
 * mobx's per-property `ObservableValue`: an atom we can `reportObserved()` plus
 * `raw()` to read the stored child node directly, bypassing the unboxing
 * interceptor installed in `finalizeNewInstance`. mobx types `getAtom` as the
 * bare `IDepTreeNode`, so the one narrowing cast lives here.
 */
type PropObservable = IAtom & {
  raw(): AnyNode | undefined
  /** the read interceptor `_interceptReads` installs; see finalizeNewInstance */
  dehancer?: (childNode: AnyNode | undefined) => AnyNode | undefined
}

function getPropObservable(storedValue: any, key: string): PropObservable {
  return getAtom(storedValue, key) as PropObservable
}

/**
 * All of an instance's per-property `ObservableValue`s in one map, or
 * `undefined` if this mobx does not expose them.
 *
 * `observable.object` returns a **Proxy**, and `getAtom(storedValue, key)`
 * probes it with four `isObservableArray/Set/Map/Object` guards plus a `$mobx`
 * read — each one a marker-property read that goes through the proxy's `get`
 * trap. Paying that per property made the trap machinery the bulk of a wide
 * model's `getSnapshot`; resolving the administration once and reading its
 * property map directly reduces the per-property cost to a `Map.get`.
 *
 * `values_` is mobx-internal, hence the undefined result: every caller keeps a
 * path built on supported API, so a mobx that drops it degrades to the old
 * speed rather than breaking. mobx's minified production builds rename it
 * (`require("mobx")` under NODE_ENV=production loads one), so when the name is
 * missing, `findValuesKey` finds the map by what it holds instead.
 *
 * The map is complete for our instances. `getAtom` falls back to
 * `materializeLazy{Computed,Observable}_` because mobx defers constructing an
 * `ObservableValue` for *decorator* annotations; `createNewInstance` builds
 * these through `observable.object`, which populates `values_` eagerly for
 * every declared property.
 */
function getPropObservables(
  storedValue: any
): Map<string, PropObservable> | undefined {
  const adm = _getAdministration(storedValue) as {
    values_?: Map<string, PropObservable>
  }
  if (adm.values_) {
    return adm.values_
  }
  minifiedValuesKey ??= findValuesKey()
  return minifiedValuesKey ? (adm as any)[minifiedValuesKey] : undefined
}

let minifiedValuesKey: string | false | undefined

function findValuesKey(): string | false {
  const probe = observable.object({ key: 0 }, EMPTY_OBJECT, mobxShallow)
  const adm = _getAdministration(probe) as Record<string, unknown>
  const atom = getAtom(probe, "key")
  for (const field of Object.keys(adm)) {
    const value = adm[field]
    if (value instanceof Map && value.get("key") === atom) {
      return field
    }
  }
  return false
}

/** @hidden */
export interface ModelProperties {
  [key: string]: IAnyType
}

/** @hidden */
export type ModelPrimitive = string | number | boolean | Date

/** @hidden */
export interface ModelPropertiesDeclaration {
  [key: string]: ModelPrimitive | IAnyType
}

/**
 * Unmaps syntax property declarations to a map of { propName: IType }
 *
 * @hidden
 */
export type ModelPropertiesDeclarationToProperties<
  T extends ModelPropertiesDeclaration
> = T extends { [k: string]: IAnyType } // optimization to reduce nesting
  ? T
  : {
      [K in keyof T]: T[K] extends IAnyType // keep IAnyType check on the top to reduce nesting
        ? T[K]
        : T[K] extends string
          ? IType<string | undefined, string, string>
          : T[K] extends number
            ? IType<number | undefined, number, number>
            : T[K] extends boolean
              ? IType<boolean | undefined, boolean, boolean>
              : T[K] extends Date
                ? IType<number | Date | undefined, number, Date>
                : never
    }

/**
 * Checks if a value is optional (undefined, any or unknown).
 * @hidden
 *
 * Examples:
 * - string = false
 * - undefined = true
 * - string | undefined = true
 * - string & undefined = false, but we don't care
 * - any = true
 * - unknown = true
 */
type IsOptionalValue<C, TV, FV> = undefined extends C ? TV : FV

// type _A = IsOptionalValue<string, true, false> // false
// type _B = IsOptionalValue<undefined, true, false> // true
// type _C = IsOptionalValue<string | undefined, true, false> // true
// type _D = IsOptionalValue<string & undefined, true, false> // false, but we don't care
// type _E = IsOptionalValue<any, true, false> // true
// type _F = IsOptionalValue<unknown, true, false> // true

/**
 * Name of the properties of an object that can't be set to undefined, any or unknown
 * @hidden
 */
type DefinablePropsNames<T> = {
  [K in keyof T]: IsOptionalValue<T[K], never, K>
}[keyof T]

// Weak brand applied to the truly-empty *creation* type so it doesn't structurally collapse to
// `{}` (which TypeScript treats as "any non-nullish value"), which would let
// `types.model().create({ anything })` through. It must be a weak type (only an optional prop) so
// it can be intersected with `Partial<PC>` in ModelCreationType without rejecting valid props.
//
// Deliberately NOT applied to the snapshot type (see ModelSnapshotType): a weak brand there is a
// "no properties in common" type that breaks substitutability of derived models with extra
// optional props onto their base (issue #2186). Exported so TypeScript can name it in declaration
// files (TS4058) when the creation type propagates into exported function signatures.
export interface $EmptyObjectBrand {
  readonly $__mstEmpty__?: never
}
type EmptyObject = $EmptyObjectBrand

/** @hidden */
export type MaybeEmpty<T> = keyof T extends never ? EmptyObject : T

/** @hidden */
export type ExtractCFromProps<P extends ModelProperties> = {
  [k in keyof P]: P[k]["CreationType"]
}

/**
 * Merge two property bags with last-wins semantics, mirroring how `compose`
 * and `.props()` override props at runtime. A plain `PA & PB` intersects the
 * value types of shared keys, which collapses overridden discriminants (e.g.
 * `types.literal("Base") & types.literal("Child")`) to `never`.
 * @hidden
 */
export type _OverrideProps<
  PA extends ModelProperties,
  PB extends ModelProperties
> = {
  // `keyof (PA & PB)`, not `keyof PA | keyof PB`: it visits a declared key
  // beside an index signature, which the union would absorb it into
  [K in keyof (PA & PB)]: K extends keyof PB
    ? PB[K]
    : K extends keyof PA
      ? PA[K]
      : never
}

/** @hidden */
export type _IsAny<T> = 0 extends 1 & T ? true : false

/**
 * Snapshot processors own only the keys they were written for and pass the
 * rest through, so a processor earlier in a model's chain also carries props
 * added after it. Added props therefore replace their keys in a customized
 * creation or snapshot type; an uncustomized one stays uncustomized.
 * @hidden
 */
export type _WithAddedKeys<Custom, Added> =
  _IsAny<Custom> extends true
    ? Custom
    : [Custom] extends [_NotCustomized]
      ? _NotCustomized
      : Omit<Custom, keyof Added> & Added

/** @hidden */
export type ModelCreationType<PC> = MaybeEmpty<{
  [P in DefinablePropsNames<PC>]: PC[P]
}> &
  Partial<PC>

/** @hidden */
export type ModelCreationType2<P extends ModelProperties, CustomC> = MaybeEmpty<
  _CustomOrOther<CustomC, ModelCreationType<ExtractCFromProps<P>>>
>

/** @hidden */
export type ModelSnapshotType<P extends ModelProperties> = {
  [K in keyof P]: P[K]["SnapshotType"]
}

/** @hidden */
export type ModelSnapshotType2<
  P extends ModelProperties,
  CustomS
> = _CustomOrOther<CustomS, ModelSnapshotType<P>>

/**
 * @hidden
 * we keep this separate from ModelInstanceType to shorten model instance types generated declarations
 */
export type ModelInstanceTypeProps<P extends ModelProperties> = {
  [K in keyof P]: P[K]["Type"]
}

/**
 * @hidden
 * do not transform this to an interface or model instance type generated declarations will be longer
 */
export type ModelInstanceType<
  P extends ModelProperties,
  O
> = ModelInstanceTypeProps<P> & O

/** @hidden */
export interface ModelActions {
  [key: string]: FunctionWithFlag
}

export interface IModelType<
  PROPS extends ModelProperties,
  OTHERS,
  CustomC = _NotCustomized,
  CustomS = _NotCustomized
> extends IType<
  ModelCreationType2<PROPS, CustomC>,
  ModelSnapshotType2<PROPS, CustomS>,
  ModelInstanceType<PROPS, OTHERS>
> {
  readonly properties: PROPS

  named(newName: string): IModelType<PROPS, OTHERS, CustomC, CustomS>

  props<PROPS2 extends ModelPropertiesDeclaration>(
    props: PROPS2
  ): IModelType<
    _OverrideProps<PROPS, ModelPropertiesDeclarationToProperties<PROPS2>>,
    OTHERS,
    _WithAddedKeys<
      CustomC,
      ModelCreationType<
        ExtractCFromProps<ModelPropertiesDeclarationToProperties<PROPS2>>
      >
    >,
    _WithAddedKeys<
      CustomS,
      ModelSnapshotType<ModelPropertiesDeclarationToProperties<PROPS2>>
    >
  >

  views<V extends object>(
    fn: (self: Instance<this>) => V
  ): IModelType<PROPS, OTHERS & V, CustomC, CustomS>

  actions<A extends ModelActions>(
    fn: (self: Instance<this>) => A
  ): IModelType<PROPS, OTHERS & A, CustomC, CustomS>

  volatile<TP extends object>(
    fn: (self: Instance<this>) => TP
  ): IModelType<PROPS, OTHERS & TP, CustomC, CustomS>

  extend<
    A extends ModelActions = {},
    V extends object = {},
    VS extends object = {}
  >(
    fn: (self: Instance<this>) => { actions?: A; views?: V; state?: VS }
  ): IModelType<PROPS, OTHERS & A & V & VS, CustomC, CustomS>

  preProcessSnapshot<NewC = ModelCreationType2<PROPS, CustomC>>(
    // The preprocessor may return the loose input snapshot (`NewC`) as well as
    // the strict creation type: migrations commonly massage an untyped record
    // and rely on the model's property defaults to fill the rest. Note the
    // result keeps `CustomC` (not `NewC`) as the creation type, so annotating
    // the preprocessor's parameter to accept legacy snapshots does not loosen
    // the type that `.create()` callers must satisfy.
    fn: (snapshot: NewC) => ModelCreationType2<PROPS, CustomC> | NewC
  ): IModelType<PROPS, OTHERS, CustomC, CustomS>

  postProcessSnapshot<NewS = ModelSnapshotType2<PROPS, CustomS>>(
    fn: (snapshot: ModelSnapshotType2<PROPS, CustomS>) => NewS
  ): IModelType<PROPS, OTHERS, CustomC, NewS>
}

/**
 * Any model type.
 */
export interface IAnyModelType extends IModelType<any, any, any, any> {}

function objectTypeToString(this: any) {
  return getStateTreeNode(this).toString()
}

type SnapshotProcessorFn = (snapshot: any) => any

/** `second` applied to `first`'s result, allocating only when both exist */
function chainProcessors(
  first: SnapshotProcessorFn | undefined,
  second: SnapshotProcessorFn | undefined
): SnapshotProcessorFn | undefined {
  return first && second
    ? snapshot => second(first(snapshot))
    : (first ?? second)
}

/**
 * @internal
 * @hidden
 */
export interface ModelTypeConfig {
  name?: string
  properties?: ModelPropertiesDeclaration
  initializers?: ReadonlyArray<(instance: any) => any>
  preProcessor?: SnapshotProcessorFn | undefined
  postProcessor?: SnapshotProcessorFn | undefined
  /**
   * @internal Set by cloneAndEnhance when a chain step (`.actions()`,
   * `.views()`, `.volatile()`, …) adds no new properties: `properties` is then
   * the parent type's already-converted + frozen ModelProperties, so the
   * constructor can skip the toPropertiesObject/freeze reprocessing pass, and
   * `propertyNames`/`identifierAttribute` below are the parent's already-derived
   * values (identical, since the property set is unchanged).
   */
  propertiesArePreProcessed?: boolean
  /** @internal Carried with `propertiesArePreProcessed`; see above. */
  propertyNames?: string[]
  /** @internal Carried with `propertiesArePreProcessed`; see above. */
  identifierAttribute?: string | undefined
  /**
   * @internal Set by cloneAndEnhance when new props are added: `properties` is
   * the parent's already-converted+frozen bag merged with the (freshly
   * converted) delta, so every value is already a type. The constructor then
   * skips the toPropertiesObject pass but still freezes + rederives
   * propertyNames/identifierAttribute, since the key set changed.
   */
  propertiesAreConverted?: boolean
}

const ANONYMOUS_MODEL_NAME = "AnonymousModel"

/**
 * A plain loop rather than a callback per property, which allocated a closure
 * and made an indirect call. This runs once per `types.model()` over every
 * declared property, and jbrowse builds a ~40-slot schema per track.
 */
function findIdentifierAttribute(
  properties: ModelProperties,
  propertyNames: string[]
): string | undefined {
  let identifierAttribute: string | undefined = undefined
  for (const propName of propertyNames) {
    if (properties[propName]!.flags & TypeFlags.Identifier) {
      if (identifierAttribute) {
        throw fail(
          `Cannot define property '${propName}' as object identifier, property '${identifierAttribute}' is already defined as identifier property`
        )
      }
      identifierAttribute = propName
    }
  }
  return identifierAttribute
}

const objectPrototypeMembers = new Set(
  Object.getOwnPropertyNames(Object.prototype)
)

function toPropertiesObject(
  declaredProps: ModelPropertiesDeclaration
): ModelProperties {
  // loop through properties and ensures that all items are types
  return Object.keys(declaredProps).reduce(
    (props, key) => {
      // warn if user intended a HOOK
      if (isHookName(key)) {
        throw fail(
          `Hook '${key}' was defined as property. Hooks should be defined as part of the actions`
        )
      }
      // mobx looks a property's annotation up with `in`, so it would read
      // Object.prototype.toString as one and refuse the instance at create
      if (objectPrototypeMembers.has(key)) {
        throw fail(
          `Property '${key}' cannot be declared: it names an Object.prototype member, which mobx cannot observe as a property`
        )
      }

      // the user intended to use a view
      const descriptor = Object.getOwnPropertyDescriptor(declaredProps, key)!
      if ("get" in descriptor) {
        throw fail(
          "Getters are not supported as properties. Please use views instead"
        )
      }
      // undefined and null are not valid
      const value = descriptor.value
      if (value === null || value === undefined) {
        throw fail(
          "The default value of an attribute cannot be null or undefined as the type cannot be inferred. Did you mean `types.maybe(someType)`?"
        )
      }
      // its a primitive, convert to its type
      else if (isPrimitive(value)) {
        props[key] = optional(getPrimitiveFactoryFromValue(value), value)
      }
      // map defaults to empty object automatically for models
      else if (value instanceof MapType) {
        props[key] = optional(value, {})
      } else if (value instanceof ArrayType) {
        props[key] = optional(value, [])
      }
      // its already a type
      else if (isType(value)) {
        // do nothing, it's already a type
      }
      // its a function, maybe the user wanted a view?
      else if (devMode() && typeof value === "function") {
        throw fail(
          `Invalid type definition for property '${key}', it looks like you passed a function. Did you forget to invoke it, or did you intend to declare a view / action?`
        )
      }
      // no other complex values
      else if (devMode() && typeof value === "object") {
        throw fail(
          `Invalid type definition for property '${key}', it looks like you passed an object. Try passing another model type or a types.frozen.`
        )
      } else {
        throw fail(
          `Invalid type definition for property '${key}', cannot infer a type from a value like '${value}' (${typeof value})`
        )
      }

      return props
    },
    // seeded with the raw declaration; every key is either replaced by its
    // converted type below, left alone because it already is one, or throws
    { ...declaredProps } as ModelProperties
  )
}

/**
 * @internal
 * @hidden
 */
export class ModelType<
  PROPS extends ModelProperties,
  OTHERS,
  CustomC,
  CustomS,
  MT extends IModelType<PROPS, OTHERS, CustomC, CustomS>
>
  extends ComplexType<
    ModelCreationType2<PROPS, CustomC>,
    ModelSnapshotType2<PROPS, CustomS>,
    ModelInstanceType<PROPS, OTHERS>
  >
  implements IModelType<PROPS, OTHERS, CustomC, CustomS>
{
  readonly flags = TypeFlags.Object

  /*
   * The original object definition
   */
  public readonly initializers: ReadonlyArray<(instance: any) => any>
  public readonly properties: PROPS

  readonly preProcessor?: SnapshotProcessorFn | undefined
  readonly postProcessor?: SnapshotProcessorFn | undefined
  readonly propertyNames: string[]
  // member/property name collisions are a property of the type, so we only need
  // to check the first instance we finalize (see finalizeNewInstance)
  private duplicateKeysChecked = false

  constructor(opts: ModelTypeConfig) {
    // `??`, not `||`: `types.model("", {})` names the model "". The old
    // `Object.assign(this, defaults, opts)` below overwrote the `||` fallback
    // with opts.name afterwards, so that only worked by accident.
    super(opts.name ?? ANONYMOUS_MODEL_NAME)
    // Every field is assigned here, unconditionally and in a fixed order,
    // rather than by `Object.assign(this, defaultObjectOptions, opts)`. `opts`
    // carries a different key set at each of the three call sites — `model()`,
    // and cloneAndEnhance's preprocessed / converted paths — so copying it
    // wholesale gave ModelType three hidden classes, making every later read of
    // `type.properties` / `type.propertyNames` (getSnapshot's inner loop, among
    // others) polymorphic. It also left the internal `propertiesArePreProcessed`
    // / `propertiesAreConverted` plumbing on the type for its whole lifetime.
    this.initializers = opts.initializers ?? EMPTY_ARRAY
    this.preProcessor = opts.preProcessor
    this.postProcessor = opts.postProcessor

    const declaredProperties = (opts.properties ?? EMPTY_OBJECT) as PROPS
    if (opts.propertiesArePreProcessed) {
      // `properties` is a parent type's already-converted + frozen output
      // (chain step with no new props), so its derived propertyNames and
      // identifierAttribute are identical to the parent's — reuse them verbatim
      // (cloneAndEnhance passed them in) instead of re-running Object.keys and
      // the per-prop identifier scan, both O(props), on every step.
      this.properties = declaredProperties
      this.propertyNames = opts.propertyNames!
      this.identifierAttribute = opts.identifierAttribute
    } else {
      // `propertiesAreConverted` (set by cloneAndEnhance when props are added)
      // means every value is already a type — the parent's converted bag merged
      // with a freshly converted delta — so skip re-converting. Only raw entry
      // points (`model()`) still need the full toPropertiesObject pass.
      const properties = (
        opts.propertiesAreConverted
          ? declaredProperties
          : toPropertiesObject(declaredProperties)
      ) as PROPS
      this.properties = properties
      freeze(properties) // make sure nobody messes with it
      const propertyNames = Object.keys(properties)
      this.propertyNames = propertyNames
      this.identifierAttribute = findIdentifierAttribute(
        properties,
        propertyNames
      )
    }
  }

  cloneAndEnhance(opts: ModelTypeConfig): IAnyModelType {
    // Fast path: a chain step that adds no new properties (.actions/.views/
    // .volatile/.named/pre-postProcessor) reuses this type's already-converted +
    // frozen properties (and their derived names/identifier) verbatim.
    const hasNewProps =
      opts.properties !== undefined && Object.keys(opts.properties).length > 0
    if (!hasNewProps) {
      return new ModelType({
        name: opts.name || this.name,
        properties: this.properties,
        propertiesArePreProcessed: true,
        // safe to share: propertyNames is never mutated after construction
        propertyNames: this.propertyNames,
        identifierAttribute: this.identifierAttribute,
        initializers: this.initializers.concat(opts.initializers || []),
        preProcessor: opts.preProcessor || this.preProcessor,
        postProcessor: opts.postProcessor || this.postProcessor
      })
    }
    // Adding props: this type's `properties` is already converted+frozen, so only
    // the delta needs conversion. compose passes already-converted props
    // (cur.properties) and flags them; `.props()` passes a raw declaration. Either
    // way the merged bag is fully converted, so the constructor skips re-converting
    // the (potentially large) inherited set — the previous hot spot in compose.
    const convertedNewProps = opts.propertiesAreConverted
      ? opts.properties!
      : toPropertiesObject(opts.properties!)
    return new ModelType({
      name: opts.name || this.name,
      properties: Object.assign({}, this.properties, convertedNewProps),
      propertiesAreConverted: true,
      initializers: this.initializers.concat(opts.initializers || []),
      preProcessor: opts.preProcessor || this.preProcessor,
      postProcessor: opts.postProcessor || this.postProcessor
    })
  }

  actions<A extends ModelActions>(fn: (self: Instance<this>) => A) {
    const actionInitializer = (self: Instance<this>) => {
      this.instantiateActions(self, fn(self))
      return self
    }
    return this.cloneAndEnhance({ initializers: [actionInitializer] })
  }

  private instantiateActions(self: this["T"], actions: ModelActions): void {
    // check if return is correct
    if (!isPlainObject(actions)) {
      throw fail(
        `actions initializer should return a plain object containing actions`
      )
    }

    const node = getStateTreeNode(self)
    // bind actions to the object created
    Object.keys(actions).forEach(name => {
      // warn if preprocessor was given
      if (name === PRE_PROCESS_SNAPSHOT) {
        throw fail(
          `Cannot define action '${PRE_PROCESS_SNAPSHOT}', it should be defined using 'type.preProcessSnapshot(fn)' instead`
        )
      }
      // warn if postprocessor was given
      if (name === POST_PROCESS_SNAPSHOT) {
        throw fail(
          `Cannot define action '${POST_PROCESS_SNAPSHOT}', it should be defined using 'type.postProcessSnapshot(fn)' instead`
        )
      }

      let action2 = actions[name]!

      // apply hook composition
      const baseAction = (self as any)[name]
      if (isHookName(name) && baseAction) {
        const specializedAction = action2
        action2 = function (...args: any[]) {
          baseAction(...args)
          specializedAction(...args)
        }
      }

      // the goal of this is to make sure actions using "this" can call themselves,
      // while still allowing the middlewares to register them
      const boundAction = action2.bind(actions)
      boundAction._isFlowAction = action2._isFlowAction ?? false
      boundAction.$mst_middleware = action2.$mst_middleware
      const actionInvoker = createActionInvoker(node, name, boundAction)
      actions[name] = actionInvoker

      // See #646, allow models to be mocked
      ;(!devMode() ? addHiddenFinalProp : addHiddenWritableProp)(
        self,
        name,
        actionInvoker
      )
    })
  }

  declare named: MT["named"]

  declare props: MT["props"]

  volatile<TP extends object>(fn: (self: Instance<this>) => TP) {
    if (typeof fn !== "function") {
      throw fail(
        `You passed an ${typeof fn} to volatile state as an argument, when function is expected`
      )
    }
    const stateInitializer = (self: Instance<this>) => {
      this.instantiateVolatileState(self, fn(self))
      return self
    }
    return this.cloneAndEnhance({ initializers: [stateInitializer] })
  }

  private instantiateVolatileState(
    self: this["T"],
    state: {
      [key: string]: any
    }
  ): void {
    // check views return
    if (!isPlainObject(state)) {
      throw fail(
        `volatile state initializer should return a plain object containing state`
      )
    }
    set(self, state)
  }

  extend<
    A extends ModelActions = {},
    V extends object = {},
    VS extends object = {}
  >(fn: (self: Instance<this>) => { actions?: A; views?: V; state?: VS }) {
    const initializer = (self: Instance<this>) => {
      this.applyExtension(self, fn(self), "The `extend` function")
      return self
    }
    return this.cloneAndEnhance({ initializers: [initializer] })
  }

  views<V extends object>(fn: (self: Instance<this>) => V) {
    const viewInitializer = (self: Instance<this>) => {
      this.instantiateViews(self, fn(self))
      return self
    }
    return this.cloneAndEnhance({ initializers: [viewInitializer] })
  }

  /**
   * @internal
   * @hidden
   * Materializes an additional actions/views/state extension onto an
   * already-created instance, using the same machinery as `.extend()` runs at
   * creation time. Powers {@link extendInstance}; callers must ensure the writes
   * are permitted (see extendInstance, which runs this in an action context).
   */
  applyExtensionToInstance(
    self: this["T"],
    extension: { actions?: ModelActions; views?: object; state?: object }
  ): void {
    // a member redefining a property throws partway through and leaves the
    // property unreadable, so refuse it before anything is installed
    for (const members of [extension.views, extension.actions]) {
      for (const key of members ? Object.getOwnPropertyNames(members) : []) {
        if (Object.prototype.hasOwnProperty.call(this.properties, key)) {
          throw fail(
            `extendInstance cannot define '${key}': it is a property of ${this.name}`
          )
        }
      }
    }
    this.applyExtension(self, extension, "extendInstance")
  }

  /**
   * Materializes an `{ actions, views, state }` bundle onto an instance. Shared
   * by `.extend()` (at creation time) and `applyExtensionToInstance` (on a live
   * instance); `subject` only names the caller in the invalid-key error.
   */
  private applyExtension(
    self: this["T"],
    extension: { actions?: ModelActions; views?: object; state?: object },
    subject: string
  ): void {
    const { actions, views, state, ...rest } = extension
    for (const key in rest) {
      throw fail(
        `${subject} should return an object with a subset of the fields 'actions', 'views' and 'state'. Found invalid key '${key}'`
      )
    }
    if (state) {
      this.instantiateVolatileState(self, state)
    }
    if (views) {
      this.instantiateViews(self, views)
    }
    if (actions) {
      this.instantiateActions(self, actions)
    }
  }

  private instantiateViews(self: this["T"], views: object): void {
    // check views return
    if (!isPlainObject(views)) {
      throw fail(
        `views initializer should return a plain object containing views`
      )
    }
    Object.getOwnPropertyNames(views).forEach(key => {
      // is this a computed property?
      const descriptor = Object.getOwnPropertyDescriptor(views, key)!
      if ("get" in descriptor) {
        defineProperty(self, key, descriptor)
        makeObservable(self, { [key]: computed } as any)
      } else if (typeof descriptor.value === "function") {
        // this is a view function, merge as is!
        // See #646, allow models to be mocked
        ;(!devMode() ? addHiddenFinalProp : addHiddenWritableProp)(
          self,
          key,
          descriptor.value
        )
      } else {
        throw fail(
          `A view member should either be a function or getter based property`
        )
      }
    })
  }

  declare preProcessSnapshot: MT["preProcessSnapshot"]

  declare postProcessSnapshot: MT["postProcessSnapshot"]

  instantiate(
    parent: AnyObjectNode | null,
    subpath: string,
    environment: any,
    initialValue: this["C"] | this["T"]
  ): this["N"] {
    const value = isStateTreeNode(initialValue)
      ? initialValue
      : this.applySnapshotPreProcessor(initialValue)
    return createObjectNode(this, parent, subpath, environment, value)
  }

  initializeChildNodes(
    objNode: this["N"],
    initialSnapshot: any = {}
  ): IChildNodesMap {
    const type = objNode.type as this
    const properties = type.properties
    const result: IChildNodesMap = {}
    for (const name of type.propertyNames) {
      result[name] = properties[name]!.instantiate(
        objNode,
        name,
        undefined,
        initialSnapshot[name]
      )
    }
    return result
  }

  createNewInstance(childNodes: IChildNodesMap): this["T"] {
    const options = { ...mobxShallow, name: this.name }
    return observable.object(childNodes, EMPTY_OBJECT, options) as any
  }

  finalizeNewInstance(node: this["N"], instance: this["T"]): void {
    addHiddenFinalProp(instance, "toString", objectTypeToString)

    // `_interceptReads(instance, name, ...)` assigns exactly this `dehancer`,
    // but reaches the ObservableValue via getAtom — several proxy-trap reads
    // per property (see getPropObservables). Resolve the map once instead.
    const observables = getPropObservables(instance)
    if (observables) {
      for (const name of this.propertyNames) {
        observables.get(name)!.dehancer = node.unbox
      }
    } else {
      for (const name of this.propertyNames) {
        _interceptReads(instance, name, node.unbox)
      }
    }

    this.initializers.reduce((self, fn) => fn(self), instance)

    // views, actions and volatile share the instance namespace with properties,
    // so a view/action reusing a property name silently clobbers that property's
    // observable value. It's a type-level mistake (identical for every instance),
    // so we check just the first one we finalize: a healthy property stays a
    // plain observable, a shadowing getter becomes a computed, and a shadowing
    // function/value stops being observable at all. The flag is only set on
    // success so a broken type keeps throwing on every create.
    if (!this.duplicateKeysChecked) {
      for (const name of this.propertyNames) {
        if (
          isComputedProp(instance, name) ||
          !isObservableProp(instance, name)
        ) {
          throw fail(`${name} property is declared twice`)
        }
      }
      this.duplicateKeysChecked = true
    }

    intercept(instance, this.willChange)
    observe(instance, this.didChange)
  }

  private willChange(change: IObjectWillChange): IObjectWillChange | null {
    const node = getStateTreeNode(change.object)
    const subpath = change.name as string
    node.assertWritable({ subpath })
    // MST's removeChild sets the property to undefined rather than deleting it,
    // so mobx only ever delivers "update"/"add" changes here, never "remove".
    if (change.type !== "remove") {
      const childType = (node.type as this).properties[subpath]
      // only properties are typed, state are stored as-is references
      if (childType) {
        typecheckInternal(childType, change.newValue)
        change.newValue = childType.reconcile(
          node.getChildNode(subpath),
          change.newValue,
          node,
          subpath
        )
      }
    }
    return change
  }

  private didChange(change: IObjectDidChange) {
    const childNode = getStateTreeNode(change.object)
    const childType = (childNode.type as this).properties[change.name as string]
    // skip volatile state (no childType) and never-actually-occurring "remove" changes
    if (childType && change.type !== "remove") {
      const oldChildValue =
        change.type === "update" ? change.oldValue.snapshot : undefined
      childNode.emitPatch(
        {
          op: "replace",
          path: escapeJsonPath(change.name as string),
          value: change.newValue.snapshot,
          oldValue: oldChildValue
        },
        childNode
      )
    }
  }

  getChildren(node: this["N"]): ReadonlyArray<AnyNode> {
    const names = this.propertyNames
    const storedValue = node.storedValue
    const observables = getPropObservables(storedValue)
    const res: AnyNode[] = new Array(names.length)
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!
      const childNode = (
        observables
          ? observables.get(name)
          : getPropObservable(storedValue, name)
      )?.raw()
      if (!childNode) {
        throw fail(`Node not available for property ${name}`)
      }
      res[i] = childNode
    }
    return res
  }

  getChildNode(node: this["N"], key: string): AnyNode {
    if (!(key in this.properties)) {
      throw fail(`Not a value property: ${key}`)
    }
    const childNode = getPropObservable(node.storedValue, key).raw()
    if (!childNode) {
      throw fail(`Node not available for property ${key}`)
    }
    return childNode
  }

  override getSnapshot(node: this["N"], applyPostProcess = true): this["S"] {
    const res = {} as any
    const storedValue = node.storedValue
    const properties = this.properties
    const observables = getPropObservables(storedValue)
    for (const name of this.propertyNames) {
      // One mobx lookup serves both purposes: reportObserved so the snapshot
      // computed recomputes when the child is reassigned (raw() below does not
      // track), and raw() to read the child node. Going through getChildNode
      // would repeat the same lookup for every property.
      const observable = observables
        ? observables.get(name)
        : getPropObservable(storedValue, name)
      observable?.reportObserved()
      const childNode = observable?.raw()
      if (!childNode) {
        throw fail(`Node not available for property ${name}`)
      }
      const snapshot = childNode.snapshot
      // strip-default optionals omit their key when equal to the default
      if (!shouldStripChildFromSnapshot(properties[name]!, snapshot)) {
        res[name] = snapshot
      }
    }
    if (applyPostProcess) {
      return this.applySnapshotPostProcessor(res)
    }
    return res
  }

  processInitialSnapshot(childNodes: IChildNodesMap): this["S"] {
    const processed = {} as any
    Object.keys(childNodes).forEach(key => {
      const snapshot = childNodes[key]!.getSnapshot()
      // strip-default optionals omit their key when equal to the default; this
      // mirrors getSnapshot for nodes serialized before they become observable
      // instances (e.g. array/map children that were never accessed)
      if (!shouldStripChildFromSnapshot(this.properties[key]!, snapshot)) {
        processed[key] = snapshot
      }
    })
    return this.applySnapshotPostProcessor(processed)
  }

  applyPatchLocally(node: this["N"], subpath: string, patch: IJsonPatch): void {
    if (!(patch.op === "replace" || patch.op === "add")) {
      throw fail(`object does not support operation ${patch.op}`)
    }
    ;(node.storedValue as any)[subpath] = patch.value
  }

  applySnapshot(node: this["N"], snapshot: this["C"]): void {
    typecheckInternal(this, snapshot)
    const preProcessedSnapshot = this.applySnapshotPreProcessor(snapshot)
    for (const name of this.propertyNames) {
      ;(node.storedValue as any)[name] = preProcessedSnapshot[name]
    }
  }

  applySnapshotPreProcessor(snapshot: any) {
    const preProcessor = this.preProcessor
    return preProcessor ? preProcessor(snapshot) : snapshot
  }

  applySnapshotPostProcessor(snapshot: any) {
    const postProcessor = this.postProcessor
    return postProcessor ? postProcessor(snapshot) : snapshot
  }

  getChildType(propertyName: string): IAnyType {
    assertIsString(propertyName, 1)

    return this.properties[propertyName]!
  }

  isValidSnapshot(
    value: this["C"],
    context: IValidationContext
  ): IValidationResult {
    const snapshot = this.applySnapshotPreProcessor(value)

    if (!isPlainObject(snapshot)) {
      return typeCheckFailure(context, snapshot, "Value is not a plain object")
    }

    for (const key of this.propertyNames) {
      const propType = this.properties[key]!
      getContextForPath(context, key, propType)
      const errors = propType.validate(snapshot[key], context)
      popContext(context)
      if (errors.length > 0) {
        return errors
      }
    }
    return typeCheckSuccess()
  }

  override describe() {
    return `{ ${this.propertyNames
      .map(key => `${key}: ${this.properties[key]!.describe()}`)
      .join("; ")} }`
  }

  getDefaultSnapshot(): this["C"] {
    return EMPTY_OBJECT as this["C"]
  }

  removeChild(node: this["N"], subpath: string) {
    ;(node.storedValue as any)[subpath] = undefined
  }
}
ModelType.prototype.applySnapshot = action(ModelType.prototype.applySnapshot)

type ModelTypeSelf = ModelType<
  ModelProperties,
  unknown,
  unknown,
  unknown,
  IAnyModelType
>

// Chain steps shared by every model type; see the field declarations in the
// class for why they are not own slots.
Object.assign(ModelType.prototype as object, {
  named(this: ModelTypeSelf, name: string) {
    return this.cloneAndEnhance({ name })
  },
  props(this: ModelTypeSelf, properties: ModelPropertiesDeclaration) {
    return this.cloneAndEnhance({ properties })
  },
  // a newly added pre-processor sees the raw snapshot first; a newly added
  // post-processor sees what the existing one produced
  preProcessSnapshot(this: ModelTypeSelf, preProcessor: SnapshotProcessorFn) {
    return this.cloneAndEnhance({
      preProcessor: chainProcessors(preProcessor, this.preProcessor)
    })
  },
  postProcessSnapshot(this: ModelTypeSelf, postProcessor: SnapshotProcessorFn) {
    return this.cloneAndEnhance({
      postProcessor: chainProcessors(this.postProcessor, postProcessor)
    })
  }
})

export function model<P extends ModelPropertiesDeclaration = {}>(
  name: string,
  properties?: P
): IModelType<ModelPropertiesDeclarationToProperties<P>, {}>
export function model<P extends ModelPropertiesDeclaration = {}>(
  properties?: P
): IModelType<ModelPropertiesDeclarationToProperties<P>, {}>
/**
 * `types.model` - Creates a new model type by providing a name, properties, volatile state and actions.
 *
 * See the [model type](/concepts/trees#creating-models) description or the [getting started](intro/getting-started.md#getting-started-1) tutorial.
 */
export function model(...args: any[]): any {
  if (devMode() && typeof args[0] !== "string" && args[1]) {
    throw fail(
      "Model creation failed. First argument must be a string when two arguments are provided"
    )
  }

  const name = typeof args[0] === "string" ? args.shift() : ANONYMOUS_MODEL_NAME
  const properties = args.shift() || {}
  return new ModelType({ name, properties })
}

/** @hidden */
export type _ComposableParts = readonly [
  IAnyModelType,
  IAnyModelType,
  ...IAnyModelType[]
]

/**
 * Props override left to right, as `compose` merges them at runtime.
 * @hidden
 */
export type _ComposedProps<
  Acc extends ModelProperties,
  Rest
> = Rest extends readonly [IModelType<infer P, any, any, any>, ...infer Tail]
  ? _ComposedProps<_OverrideProps<Acc, P>, Tail>
  : Acc

/** @hidden */
export type _ComposedOthers<Parts> = Parts extends readonly [
  IModelType<any, infer O, any, any>,
  ...infer Tail
]
  ? O & _ComposedOthers<Tail>
  : unknown

/**
 * A composed part's snapshot processors are handed the whole snapshot but own
 * only their part's keys, passing the other parts' through — the only way a
 * part can process without knowing what it is composed with. So a part with a
 * custom creation (`"C"`) or snapshot (`"S"`) type replaces its own props' keys
 * in the merged type. `_NotCustomized` when no part customizes.
 * @hidden
 */
export type _ComposedCustom<
  Parts,
  Which extends "C" | "S",
  Acc,
  Customized extends boolean = false
> = Parts extends readonly [
  IModelType<infer P, any, infer C, infer S>,
  ...infer Tail
]
  ? (Which extends "C" ? C : S) extends _NotCustomized
    ? _ComposedCustom<Tail, Which, Acc, Customized>
    : _ComposedCustom<
        Tail,
        Which,
        Omit<Acc, keyof P> & (Which extends "C" ? C : S),
        true
      >
  : Customized extends true
    ? Acc
    : _NotCustomized

/** @hidden */
export type _ComposedModel<Props extends ModelProperties, Parts> = IModelType<
  Props,
  _ComposedOthers<Parts>,
  _ComposedCustom<Parts, "C", ModelCreationType<ExtractCFromProps<Props>>>,
  _ComposedCustom<Parts, "S", ModelSnapshotType<Props>>
>

/** @hidden */
/**
 * A part typed `any` makes the composition `any`-shaped: inferring from `any`
 * would yield the parameters' constraints instead, an empty model.
 * @hidden
 */
export type _Composed<Parts extends _ComposableParts> =
  true extends _IsAny<Parts[number]>
    ? IAnyModelType
    : Parts extends readonly [IModelType<infer P, any, any, any>, ...infer Tail]
      ? _ComposedModel<_ComposedProps<P, Tail>, Parts>
      : never

export function compose<Parts extends _ComposableParts>(
  name: string,
  ...parts: Parts
): _Composed<Parts>
export function compose<Parts extends _ComposableParts>(
  ...parts: Parts
): _Composed<Parts>

/**
 * `types.compose` - Composes a new model from one or more existing model types.
 * This method can be invoked in two forms:
 * Given 2 or more model types, the types are composed into a new Type.
 * Given first parameter as a string and 2 or more model types,
 * the types are composed into a new Type with the given name
 */
export function compose(...args: any[]): any {
  const hasTypename = typeof args[0] === "string"
  const typeName: string = hasTypename ? args[0] : ANONYMOUS_MODEL_NAME
  if (hasTypename) {
    args.shift()
  }

  // exactly a model type: each part's own properties and initializers are
  // read below, and a wrapper around a model has neither
  if (devMode()) {
    args.forEach((type, i) => {
      assertArg(
        type,
        t => t instanceof ModelType,
        "mobx-state-tree model type",
        hasTypename ? i + 2 : i + 1
      )
    })
  }

  return args
    .reduce((prev, cur) =>
      prev.cloneAndEnhance({
        properties: cur.properties,
        // cur.properties is another ModelType's already-converted+frozen bag
        propertiesAreConverted: true,
        initializers: cur.initializers,
        preProcessor: chainProcessors(prev.preProcessor, cur.preProcessor),
        postProcessor: chainProcessors(prev.postProcessor, cur.postProcessor)
      })
    )
    .named(typeName)
}

/**
 * Returns if a type is a model type, or wraps or unions one. For the model
 * type itself, use {@link asModelType}.
 */
export function isModelType(type: IAnyType): boolean {
  return isType(type) && (type.flags & TypeFlags.Object) > 0
}

/**
 * The model type `type` builds its values with, seeing through the wrappers
 * {@link unwrapType} does, or `undefined` if that is not a model type.
 */
export function asModelType(type: IAnyType): IAnyModelType | undefined {
  const unwrapped = unwrapType(type)
  return unwrapped instanceof ModelType ? unwrapped : undefined
}

/**
 * `extendInstance` - attaches additional actions, views and volatile state to an
 * already-created model instance, using the same instantiation machinery as
 * `.extend()`. This enables lazily loading a model's views/actions chain: create
 * the model with only its base props (plus any critical-path members), then attach
 * the rest at runtime — e.g. from a dynamically imported module — without rebuilding
 * the type or re-hydrating the tree.
 *
 * The extension is applied inside an action context, so it works on protected trees.
 * Attached views are computeds (reactive, memoized) and attached actions get a full
 * MST action context, exactly like members declared in the original chain.
 *
 * Note: the attached members are NOT part of the instance's *static* type. If you
 * need them typed, declare the augmented shape separately (an `import type` of the
 * chain's return type is erased at build time, so it costs nothing in the bundle).
 *
 * @param instance a live model instance
 * @param fn receives the instance and returns `{ actions?, views?, state? }`
 * @returns the same instance
 */
export function extendInstance<T extends IAnyStateTreeNode>(
  instance: T,
  fn: (self: T) => { actions?: ModelActions; views?: object; state?: object }
): T {
  if (!isStateTreeNode(instance)) {
    throw fail("extendInstance expects a mobx-state-tree node")
  }
  const node = getStateTreeNode(instance)
  const type: IAnyType = node.type
  if (!(type instanceof ModelType)) {
    throw fail("extendInstance can only be used on model instances")
  }
  // Views/actions/volatile are installed via defineProperty + makeObservable — the
  // same "add" operations the initializers perform at creation, before the
  // write-protection interceptor is attached (see finalizeNewInstance). On a live
  // instance that interceptor is already active, so run the attach inside an action
  // context: isRunningAction() then short-circuits assertWritable.
  const attach = createActionInvoker(node, EXTEND_INSTANCE_ACTION, (() => {
    type.applyExtensionToInstance(instance, fn(instance))
  }) as FunctionWithFlag)
  attach()
  return instance
}
