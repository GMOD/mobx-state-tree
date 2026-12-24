import {
  type IComputedValue,
  _allowStateChangesInsideComputed,
  action,
  computed,
  reaction
} from "mobx"

import {
  BaseNode,
  type ComplexType,
  EMPTY_OBJECT,
  EventHandlers,
  Hook,
  IdentifierCache,
  NodeLifeCycle,
  addHiddenFinalProp,
  convertChildNodesToArray,
  createActionInvoker,
  devMode,
  escapeJsonPath,
  fail,
  freeze,
  getCurrentActionContext,
  getLivelinessChecking,
  getPath,
  isPlainObject,
  normalizeIdentifier,
  resolveNodeByPathParts,
  splitJsonPath,
  splitPatch,
  toJSON,
  warnError,
  type AnyNode,
  type IAnyType,
  type IDisposer,
  type IJsonPatch,
  type IMiddleware,
  type IMiddlewareEvent,
  type IMiddlewareHandler,
  type IReversibleJsonPatch,
  type IStateTreeNode,
  type IType,
  type ReferenceIdentifier
} from "../../internal.ts"

let nextNodeId = 1

const enum ObservableInstanceLifecycle {
  // the actual observable instance has not been created yet
  UNINITIALIZED,
  // the actual observable instance is being created
  CREATING,
  // the actual observable instance has been created
  CREATED
}

const enum InternalEvents {
  Dispose = "dispose",
  Patch = "patch",
  Snapshot = "snapshot"
}

/**
 * @internal
 * @hidden
 */
export interface IChildNodesMap {
  [key: string]: AnyNode
}

// a node being finalized reads FINALIZED from before its children finalize,
// with its afterCreationFinalization still to fire
const nodesFinalizing: AnyObjectNode[] = []

const snapshotReactionOptions = {
  onError(e: any) {
    throw e
  }
}

// keepAlive lets the snapshot computed memoize its value even with no observer,
// so getSnapshot() stays referentially stable without an eager snapshot
// reaction serializing the whole tree at create time. Shared: mobx only reads it.
const snapshotComputedOptions = { keepAlive: true }

// Only plain objects and arrays compare by their entries: a postProcessor can
// return anything, and a Date or a Map has no keys to tell two apart.
function sameEntries(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }
  const comparable =
    (Array.isArray(a) && Array.isArray(b)) ||
    (isPlainObject(a) && isPlainObject(b))
  if (!comparable) {
    return false
  }
  const keysA = Object.keys(a as object)
  const keysB = Object.keys(b as object)
  return (
    keysA.length === keysB.length &&
    keysA.every(
      (key, i) => key === keysB[i] && (a as any)[key] === (b as any)[key]
    )
  )
}

// for a write that has thrown already, whose own error is the one to report
function dieQuietly(node: AnyNode): void {
  try {
    node.die()
  } catch {
    if (node.isAlive) {
      node.finalizeDeath()
    }
  }
}

function discardChildren(
  parent: AnyObjectNode,
  children: readonly AnyNode[]
): void {
  for (const child of children) {
    if (child instanceof ObjectNode) {
      child.discard(parent)
    } else {
      dieQuietly(child)
    }
  }
}

/**
 * @internal
 * @hidden
 * Undoes the nodes a write built for `parent` before it threw. None of them is
 * an instance the write was given, so one that has been a root came from a
 * default function and dies like any other.
 */
export function discardBuilt(
  parent: AnyObjectNode,
  nodes: readonly AnyNode[]
): void {
  // a hook may have moved one on, or stored it by a write that succeeded
  const stored = new Set(parent.isAlive ? parent.getChildren() : [])
  for (const node of nodes) {
    if (stored.has(node) || node.parent !== parent) {
      continue
    }
    if (node instanceof ObjectNode && !node.identifierCache) {
      node.discard(parent)
    } else {
      dieQuietly(node)
    }
  }
}

type InternalEventHandlers<S> = {
  [InternalEvents.Dispose]: IDisposer
  [InternalEvents.Patch]: (patch: IJsonPatch, reversePatch: IJsonPatch) => void
  [InternalEvents.Snapshot]: (snapshot: S) => void
}

/**
 * @internal
 * @hidden
 */
export class ObjectNode<C, S, T> extends BaseNode<C, S, T> {
  declare readonly type: ComplexType<C, S, T>
  declare storedValue: T & IStateTreeNode<IType<C, S, T>>

  readonly nodeId = ++nextNodeId
  readonly identifierAttribute?: string | undefined
  readonly identifier: string | null // Identifier is always normalized to string, even if the identifier property isn't
  readonly unnormalizedIdentifier: ReferenceIdentifier | null

  identifierCache?: IdentifierCache
  isProtectionEnabled = true
  middlewares?: IMiddleware[] | undefined
  // `type` is the inner type when a snapshotProcessor wraps this node, so
  // recreating it from its post-processed snapshot has to go through the
  // processor. Only processor-wrapped nodes carry the slot.
  declare snapshotProcessorType?: IAnyType
  // the environment this node had as a root, for a write that hands it back
  declare private _ownEnvironment?: unknown
  // an instance was placed in the snapshot this node was built from, so its
  // initial snapshot can change before anything reads it
  declare private _holdsInstance?: boolean
  declare private _postProcessor?: (snapshot: any) => any

  private _applyPatches?: (patches: ReadonlyArray<IJsonPatch>) => void

  applyPatches(patches: ReadonlyArray<IJsonPatch>): void {
    this.createObservableInstanceIfNeeded()
    this._applyPatches!(patches)
  }

  private _applySnapshot?: (snapshot: C) => void

  applySnapshot(snapshot: C): void {
    this.createObservableInstanceIfNeeded()
    this._applySnapshot!(snapshot)
  }

  private _autoUnbox = true // unboxing is disabled when reading child nodes
  _isRunningAction = false // only relevant for root
  private _snapshotReactionDisposer?: IDisposer | undefined

  private _observableInstanceState = ObservableInstanceLifecycle.UNINITIALIZED
  private _childNodes: IChildNodesMap
  private _initialSnapshot: C
  private _cachedInitialSnapshot?: S | undefined
  private _cachedInitialSnapshotCreated = false
  private _snapshotComputed: IComputedValue<S>
  // whether _snapshotComputed has ever run — see createObservableInstance
  private _snapshotComputedEvaluated = false

  constructor(
    complexType: ComplexType<C, S, T>,
    parent: AnyObjectNode | null,
    subpath: string,
    environment: any,
    initialValue: C
  ) {
    super(complexType, parent, subpath, environment)
    // keepAlive: memoize the snapshot after the first read even with no
    // observer, so getSnapshot() is referentially stable (and reconcile-by-
    // snapshot works) without eagerly serializing the whole tree at create
    // time — the previous cost, driven by the eager root reaction below.
    this._snapshotComputed = computed<S>(() => {
      this._snapshotComputedEvaluated = true
      const snapshot = freeze(this.getSnapshot())
      if (
        this._observableInstanceState !== ObservableInstanceLifecycle.CREATED ||
        !this._cachedInitialSnapshotCreated
      ) {
        return snapshot
      }
      const initial = this._cachedInitialSnapshot!
      this._cachedInitialSnapshot = undefined
      this._cachedInitialSnapshotCreated = false
      return sameEntries(snapshot, initial) ? freeze(initial) : snapshot
    }, snapshotComputedOptions)

    this.unbox = this.unbox.bind(this)

    this._initialSnapshot = freeze(initialValue)
    this.identifierAttribute = complexType.identifierAttribute

    if (!parent) {
      this.identifierCache = new IdentifierCache()
    }

    const childNodes: IChildNodesMap = {}
    try {
      complexType.initializeChildNodes(this, childNodes, this._initialSnapshot)
      this._childNodes = childNodes

      // identifier can not be changed during lifecycle of a node
      // so we safely can read it from initial snapshot
      this.identifier = null
      this.unnormalizedIdentifier = null
      if (this.identifierAttribute && this._initialSnapshot) {
        let id = (this._initialSnapshot as any)[this.identifierAttribute]
        if (id === undefined) {
          // try with the actual node if not (for optional identifiers)
          const childNode = this._childNodes[this.identifierAttribute]
          if (childNode) {
            id = childNode.value
          }
        }

        if (typeof id !== "string" && typeof id !== "number") {
          throw fail(
            `Instance identifier '${this.identifierAttribute}' for type '${this.type.name}' must be a string or a number`
          )
        }

        // normalize internal identifier to string
        this.identifier = normalizeIdentifier(id)
        this.unnormalizedIdentifier = id
      }

      // addNodeToCache no-ops without an identifier attribute, and reaching the
      // root to ask it is a walk up the whole parent chain
      if (this.identifierAttribute) {
        const cache = parent ? parent.assertAttachable() : this.identifierCache!
        cache.addNodeToCache(this)
      }
    } catch (e) {
      discardChildren(this, Object.values(childNodes))
      throw e
    }
  }

  createObservableInstanceIfNeeded(fireHooks = true): void {
    if (
      this._observableInstanceState ===
      ObservableInstanceLifecycle.UNINITIALIZED
    ) {
      this.createObservableInstance(fireHooks)
    }
  }

  createObservableInstance(fireHooks = true): void {
    const diedUncreated =
      this.state === NodeLifeCycle.DEAD &&
      this._observableInstanceState ===
        ObservableInstanceLifecycle.UNINITIALIZED
    if (devMode()) {
      if (!diedUncreated && this.state !== NodeLifeCycle.INITIALIZING) {
        // istanbul ignore next
        throw fail(
          "assertion failed: the creation of the observable instance must be done on the initializing phase"
        )
      }
    }
    if (this._holdsInstance && this._snapshotComputedEvaluated) {
      // tell the snapshots above of a change below that is still pending, which
      // refreshMemoizedSnapshot would take in without a word to them
      try {
        this._snapshotComputed.get()
      } catch {
        // they were told, and a snapshot that throws is for its reader to see
      }
    }
    this._observableInstanceState = ObservableInstanceLifecycle.CREATING

    // make sure the parent chain is created as well

    // array with parent chain from parent to child
    const parentChain = []

    let parent = this.parent
    // for performance reasons we never go back further than the most direct
    // uninitialized parent
    // this is done to avoid traversing the whole tree to the root when using
    // the same reference again
    while (
      parent?._observableInstanceState ===
      ObservableInstanceLifecycle.UNINITIALIZED
    ) {
      parentChain.unshift(parent)
      parent = parent.parent
    }

    // initialize the uninitialized parent chain from parent to child
    for (const p of parentChain) {
      // delay firing hooks until after all parents have been created
      p.createObservableInstanceIfNeeded(false)
    }

    const type = this.type

    try {
      // @ts-expect-error storedValue type mismatch during initialization
      this.storedValue = type.createNewInstance(this._childNodes)
      this.preboot()

      this._isRunningAction = true
      type.finalizeNewInstance(this, this.storedValue)
    } catch (e) {
      // short-cut to die the instance, to avoid the snapshot computed starting to throw...
      if (!diedUncreated) {
        try {
          this._snapshotUponDeath = freeze(this._getCachedInitialSnapshot())
        } catch {}
      }
      this.state = NodeLifeCycle.DEAD
      throw e
    } finally {
      this._isRunningAction = false
    }

    this._observableInstanceState = ObservableInstanceLifecycle.CREATED

    // The snapshot computed branches on the non-observable
    // "_observableInstanceState" flag we just flipped, so a value already
    // memoized from the initial snapshot is now stale (mobx can't see the
    // change) — refresh it. When it was never read there is nothing to refresh,
    // and forcing it here would serialize the whole subtree (the dominant cost
    // of creating a root) for a value nobody has asked for yet, so we skip it.
    this.refreshMemoizedSnapshot()

    // The root's snapshot reaction only drives onSnapshot; set it up lazily
    // (onSnapshot already does) rather than eagerly here, so a root nobody
    // subscribes to never pays for a full-tree snapshot at creation. keepAlive
    // on _snapshotComputed preserves snapshot referential stability without it.

    this._childNodes = EMPTY_OBJECT

    if (diedUncreated) {
      // a node read before death ran these at death, which this one is past.
      // They now run with the parent gone, which a disposer may not expect,
      // and a read must not fail over cleanup
      try {
        this._internalEvents?.emit(InternalEvents.Dispose)
      } catch (e) {
        warnError(
          `a disposer of ${this} threw while it was built after its death: ${e}`
        )
      } finally {
        this._internalEvents?.clear(InternalEvents.Dispose)
      }
      return
    }

    this.state = NodeLifeCycle.CREATED

    if (fireHooks) {
      this.fireHook(Hook.afterCreate)
      // Note that the parent might not be finalized at this point
      // so afterAttach won't be called until later in that case
      this.finalizeCreation()

      // fire the hooks of the parents that we created
      for (const p of parentChain.reverse()) {
        p.fireHook(Hook.afterCreate)
        // This will call afterAttach on the child if necessary
        p.finalizeCreation()
      }
    }
  }

  get root(): AnyObjectNode {
    const parent = this.parent
    return parent ? parent.root : this
  }

  /**
   * @internal
   * @hidden
   * The parent, with the instance it needs to give up a child. Building one
   * runs hooks that can move this node, so nothing may read its subpath first.
   */
  builtParent(): AnyObjectNode | null {
    // unless it is still under construction
    if (this.parent?._childNodes) {
      this.parent.createObservableInstanceIfNeeded()
    }
    return this.parent
  }

  // `removeFromParent` false: the parent never stored this node, since the
  // write that attached it threw, so it is only handed back its own root
  clearParent(removeFromParent = true): void {
    if (!this.parent) {
      return
    }
    // removeChild below makes the same check, but only after the hooks have
    // run and the identifier cache has been split. The node's own
    // beforeDetach runs first and may still change the outcome, so a node
    // with one keeps the old order
    if (
      removeFromParent &&
      typeof (this.storedValue as any)?.[Hook.beforeDetach] !== "function"
    ) {
      this.parent.assertWritable({ subpath: this.subpath })
      this.parent.type.assertRemovable(this.subpath)
    }

    if (removeFromParent) {
      if (!this.builtParent()) {
        return // a hook of the parent took it out
      }
      this.fireHook(Hook.beforeDetach)
      this.notifyChildrenOfDetach(this)
    } else {
      try {
        this.fireHook(Hook.beforeDetach)
      } catch {
        // the failed write's own error is the one to report
      }
      try {
        this.notifyChildrenOfDetach(this)
      } catch {
        // the failed write's own error is the one to report
      }
    }
    const previousState = this.state
    this.state = NodeLifeCycle.DETACHING

    try {
      const root = this.root
      const newEnv = root.environment
      const rootIdCache = root.identifierCache!
      const newIdCache = rootIdCache.splitCache(this)

      if (removeFromParent) {
        const { parent } = this
        try {
          parent.removeChild(this.subpath)
        } catch (e) {
          if (parent.getChildren().includes(this)) {
            rootIdCache.mergeCache(newIdCache)
          }
          throw e
        }
      }
      this.baseSetParent(null, "")
      this.environment = newEnv
      this.identifierCache = newIdCache
    } finally {
      this.state = previousState
    }
  }

  override notifyDetachOf(subject: AnyObjectNode): void {
    super.notifyDetachOf(subject)
    this.notifyChildrenOfDetach(subject)
  }

  private notifyChildrenOfDetach(subject: AnyObjectNode): void {
    // a handler notified earlier in the walk may have destroyed this node.
    // A node never read still has to be walked: an instance created elsewhere
    // can have been moved under it, subscribers and all.
    if (!this.isAlive) {
      return
    }
    for (const child of this.getChildren()) {
      child.notifyDetachOf(subject)
    }
  }

  /**
   * @internal
   * @hidden
   * A node that died inside a tree is its own root and has no identifier
   * cache, so attaching it, or attaching anything to it, cannot work.
   */
  assertAttachable(): IdentifierCache {
    const cache = this.root.identifierCache
    if (!cache) {
      throw fail(
        `'${this}' is no longer part of a state tree, so it cannot be attached to one or have nodes attached to it.`
      )
    }
    return cache
  }

  setParent(newParent: AnyObjectNode, subpath: string): void {
    const parentChanged = newParent !== this.parent
    const subpathChanged = subpath !== this.subpath

    if (!parentChanged && !subpathChanged) {
      return
    }

    if (devMode()) {
      if (!subpath) {
        // istanbul ignore next
        throw fail("assertion failed: subpath expected")
      }
      if (!newParent) {
        // istanbul ignore next
        throw fail("assertion failed: new parent expected")
      }

      if (this.parent && parentChanged) {
        throw fail(
          `A node cannot exists twice in the state tree. Failed to add ${this} to path '${newParent.path}/${subpath}'.`
        )
      }
      if (!this.parent && newParent.root === this) {
        throw fail(
          `A state tree is not allowed to contain itself. Cannot assign ${this} to path '${newParent.path}/${subpath}'`
        )
      }
      if (
        !this.parent &&
        !!this.environment &&
        this.environment !== newParent.root.environment
      ) {
        throw fail(
          `A state tree cannot be made part of another state tree as long as their environments are different.`
        )
      }
    }

    if (parentChanged) {
      this.assertAttachable()
      this._ownEnvironment = this.environment
      try {
        this.environment = undefined // will use root's
        newParent.assertAttachable().mergeCache(this.identifierCache!)
        this.baseSetParent(newParent, subpath)
        // a parent still being built, and so are the ones above it
        for (
          let building: AnyObjectNode | null = newParent;
          building && !building._childNodes;
          building = building.parent
        ) {
          building._holdsInstance = true
        }
        this.fireHook(Hook.afterAttach)
      } catch (e) {
        if (this.parent) {
          this.undoAttach(newParent)
        } else {
          this.environment = this._ownEnvironment
        }
        throw e
      }
    } else if (subpathChanged) {
      // moving to a new subpath on the same parent
      this.baseSetParent(this.parent, subpath)
    }
  }

  /**
   * @internal
   * @hidden
   * Makes this node its own root again, with the environment it had, when the
   * write that attached it to `parent` throws before `parent` stores it.
   */
  undoAttach(parent: AnyObjectNode): void {
    try {
      // a hook may have moved it on, or stored it here by a write that succeeded
      const stored = parent.isAlive && parent.getChildren().includes(this)
      if (this.parent === parent && !stored) {
        this.clearParent(false)
        this.environment = this._ownEnvironment
      }
    } catch {
      // the write's own error is the one to report
    }
  }

  /**
   * @internal
   * @hidden
   * Undoes a node built for `parent`, which is not going to store it. One that
   * nothing has read dies without hooks. An instance the snapshot held has been
   * a root, unlike a node built from the snapshot, and is handed back.
   */
  discard(parent: AnyObjectNode): void {
    if (this.parent !== parent) {
      return // a hook moved it on
    }
    if (this.identifierCache) {
      try {
        this.clearParent(false)
        this.environment = this._ownEnvironment
      } catch {
        // the write's own error is the one to report
      }
      return
    }
    if (this._observableInstanceState === ObservableInstanceLifecycle.CREATED) {
      dieQuietly(this)
      return
    }
    discardChildren(this, Object.values(this._childNodes))
    this.root.identifierCache?.notifyDied(this)
    this.baseFinalizeDeath()
  }

  protected fireHook(name: Hook): void {
    this.fireInternalHook(name)

    const fn =
      this.storedValue &&
      typeof this.storedValue === "object" &&
      (this.storedValue as any)[name]
    if (typeof fn === "function") {
      _allowStateChangesInsideComputed(() => {
        fn.apply(this.storedValue)
      })
    }
  }

  private _snapshotUponDeath?: S

  // advantage of using computed for a snapshot is that nicely respects transactions etc.
  get snapshot(): S {
    return this._snapshotComputed.get()
  }

  /**
   * @internal
   * @hidden
   * Recompute+retrack the keepAlive snapshot computed if it has already run.
   * Needed whenever something changes what the snapshot would produce without
   * an observable mobx would track: flipping the (non-observable) observable-
   * instance state, or a snapshotProcessor adding its postProcessor after
   * construction. If it never ran, there is nothing cached to go stale, so this
   * is a no-op.
   */
  refreshMemoizedSnapshot(): void {
    if (this._snapshotComputedEvaluated) {
      ;(this._snapshotComputed as any).trackAndCompute()
    }
  }

  // what a parent without an instance serializes this node as. One that has or
  // holds an instance can change, so it is read from its memoized snapshot
  override get initialSnapshot(): S {
    const changes =
      this._holdsInstance ||
      this._observableInstanceState === ObservableInstanceLifecycle.CREATED
    return changes && this.isAlive ? this.snapshot : this.getSnapshot()
  }

  // NOTE: we use this method to get snapshot without creating @computed overhead
  getSnapshot(): S {
    if (!this.isAlive) {
      return this._snapshotUponDeath!
    }
    return this._observableInstanceState === ObservableInstanceLifecycle.CREATED
      ? this._postProcess(this.type.getSnapshot(this))
      : this._getCachedInitialSnapshot()
  }

  /**
   * @internal
   * @hidden
   * Runs `postProcessor` over this node's snapshots, after any it already has.
   * The snapshots the node caches, the one kept at death included, are
   * post-processed ones, so no snapshot goes through a processor twice.
   */
  addPostProcessor(postProcessor: (snapshot: any) => any): void {
    const inner = this._postProcessor
    this._postProcessor = inner
      ? snapshot => postProcessor(inner(snapshot))
      : postProcessor
    // the node may have been serialized before it moved under this processor
    this._cachedInitialSnapshot = undefined
    this._cachedInitialSnapshotCreated = false
    this.refreshMemoizedSnapshot()
  }

  private _postProcess(snapshot: S): S {
    const postProcessor = this._postProcessor
    return postProcessor ? postProcessor(snapshot) : snapshot
  }

  private _getCachedInitialSnapshot(): S {
    // A postProcessor can read observables and can change its argument, so it
    // runs on every read and on a fresh snapshot. A live instance below can
    // change too.
    if (
      !this._cachedInitialSnapshotCreated ||
      this._postProcessor ||
      this._holdsInstance
    ) {
      const snapshot = this._postProcess(
        this.type.processInitialSnapshot(this._childNodes)
      )
      if (
        !this._cachedInitialSnapshotCreated ||
        !sameEntries(snapshot, this._cachedInitialSnapshot)
      ) {
        this._cachedInitialSnapshot = snapshot
        this._cachedInitialSnapshotCreated = true
      }
    }

    return this._cachedInitialSnapshot!
  }

  private isRunningAction(): boolean {
    if (this._isRunningAction) {
      return true
    }
    if (this.isRoot) {
      return false
    }
    return this.parent!.isRunningAction()
  }

  assertAlive(context: AssertAliveContext): void {
    const livelinessChecking = getLivelinessChecking()
    if (!this.isAlive && livelinessChecking !== "ignore") {
      const error = this._getAssertAliveError(context)
      switch (livelinessChecking) {
        case "error":
          throw fail(error)
        case "warn":
          warnError(error)
      }
    }
  }

  private _getAssertAliveError(context: AssertAliveContext): string {
    const escapedPath = this.getEscapedPath(false) || this.pathUponDeath || ""
    const subpath = (context.subpath && escapeJsonPath(context.subpath)) || ""

    let actionContext = context.actionContext || getCurrentActionContext()

    // try to use a real action context if possible since it includes the action name
    if (
      actionContext &&
      actionContext.type !== "action" &&
      actionContext.parentActionEvent
    ) {
      actionContext = actionContext.parentActionEvent
    }

    let actionFullPath = ""
    if (actionContext?.name != null) {
      // try to use the context, and if it not available use the node one
      const actionPath =
        (actionContext.context && getPath(actionContext.context)) || escapedPath
      actionFullPath = `${actionPath}.${actionContext.name}()`
    }

    return `You are trying to read or write to an object that is no longer part of a state tree. (Object type: '${this.type.name}', Path upon death: '${escapedPath}', Subpath: '${subpath}', Action: '${actionFullPath}'). Either detach nodes first, or don't use objects after removing / replacing them in the tree.`
  }

  getChildNode(subpath: string): AnyNode {
    this.assertAlive({
      subpath
    })
    this._autoUnbox = false
    try {
      return this._observableInstanceState ===
        ObservableInstanceLifecycle.CREATED
        ? this.type.getChildNode(this, subpath)
        : this._childNodes[subpath]!
    } finally {
      this._autoUnbox = true
    }
  }

  getChildren(): ReadonlyArray<AnyNode> {
    this.assertAlive(EMPTY_OBJECT)
    this._autoUnbox = false
    try {
      return this._observableInstanceState ===
        ObservableInstanceLifecycle.CREATED
        ? this.type.getChildren(this)
        : convertChildNodesToArray(this._childNodes)
    } finally {
      this._autoUnbox = true
    }
  }

  getChildType(propertyName?: string): IAnyType {
    return this.type.getChildType(propertyName)
  }

  get isProtected(): boolean {
    return this.root.isProtectionEnabled
  }

  assertWritable(context: AssertAliveContext): void {
    this.assertAlive(context)
    if (!this.isRunningAction() && this.isProtected) {
      throw fail(
        `Cannot modify '${this}', the object is protected and can only be modified by using an action.`
      )
    }
  }

  removeChild(subpath: string): void {
    this.type.removeChild(this, subpath)
  }

  // bound on the constructor
  unbox(childNode: AnyNode | undefined): AnyNode | undefined {
    if (!childNode) {
      return childNode
    }

    this.assertAlive({
      subpath: childNode.subpath || childNode.subpathUponDeath
    })
    return this._autoUnbox ? childNode.value : childNode
  }

  override toString(): string {
    const path = (this.isAlive ? this.path : this.pathUponDeath) || "<root>"
    const identifier = this.identifier ? `(id: ${this.identifier})` : ""
    return `${this.type.name}@${path}${identifier}${this.isAlive ? "" : " [dead]"}`
  }

  get awaitsCreationFinalization(): boolean {
    return (
      this.state !== NodeLifeCycle.FINALIZED || nodesFinalizing.includes(this)
    )
  }

  finalizeCreation(): void {
    const tracked = this.state === NodeLifeCycle.CREATED
    if (tracked) {
      nodesFinalizing.push(this)
    }
    try {
      this.baseFinalizeCreation(() => {
        for (const child of this.getChildren()) {
          child.finalizeCreation()
        }

        this.fireInternalHook(Hook.afterCreationFinalization)
        // an afterAttach that re-parents its own node finalizes it a second
        // time inside the first, and the outer pass fires the hook again
        if (
          nodesFinalizing.indexOf(this) === nodesFinalizing.lastIndexOf(this)
        ) {
          this.dropHookSubscribers(Hook.afterCreationFinalization)
        }
      })
    } finally {
      if (tracked) {
        nodesFinalizing.pop()
      }
    }
  }

  detach(): void {
    if (!this.isAlive) {
      throw fail(`Error while detaching, node is not alive.`)
    }

    this.clearParent()
  }

  private preboot(): void {
    this._applyPatches = createActionInvoker(
      this,
      "@APPLY_PATCHES",
      (patches: ReadonlyArray<IJsonPatch>) => {
        patches.forEach(patch => {
          if (!patch.path) {
            this.type.applySnapshot(this, patch.value)
            return
          }
          const parts = splitJsonPath(patch.path)
          const node = resolveNodeByPathParts(
            this,
            parts.slice(0, -1)
          ) as AnyObjectNode
          node.applyPatchLocally(parts[parts.length - 1]!, patch)
        })
      }
    )
    this._applySnapshot = createActionInvoker(
      this,
      "@APPLY_SNAPSHOT",
      (snapshot: C) => {
        // the current snapshot needs no reconcile
        if (snapshot === (this.snapshot as any)) {
          return
        }
        this.type.applySnapshot(this, snapshot)
      }
    )

    addHiddenFinalProp(this.storedValue, "$treenode", this)
    addHiddenFinalProp(this.storedValue, "toJSON", toJSON)
  }

  aboutToDie(): void {
    const wasUninitialized =
      this._observableInstanceState ===
      ObservableInstanceLifecycle.UNINITIALIZED
    const children = this.getChildren()
    if (
      wasUninitialized &&
      children.some(
        child =>
          child instanceof ObjectNode &&
          child._observableInstanceState !==
            ObservableInstanceLifecycle.UNINITIALIZED
      )
    ) {
      this.createObservableInstanceIfNeeded()
    }

    for (const node of children) {
      if (node.isAlive) {
        node.aboutToDie()
      }
    }

    if (
      this._observableInstanceState ===
      ObservableInstanceLifecycle.UNINITIALIZED
    ) {
      return
    }

    if (wasUninitialized) {
      const walked = new Set(children)
      for (const node of this.getChildren()) {
        if (node.isAlive && !walked.has(node)) {
          node.aboutToDie()
        }
      }
    }

    // beforeDestroy should run before the disposers since else we could end up in a situation where
    // a disposer added with addDisposer at this stage (beforeDestroy) is actually never released
    this.baseAboutToDie()

    this._internalEvents?.emit(InternalEvents.Dispose)
    this._internalEvents?.clear(InternalEvents.Dispose)
  }

  finalizeDeath(): void {
    // invariant: not called directly but from "die"
    this.getChildren().forEach(node => {
      // a replacement that failed leaves the node it killed in its slot
      if (node.isAlive) {
        node.finalizeDeath()
      }
    })
    this.root.identifierCache!.notifyDied(this)

    // "kill" the computed prop and just store the last snapshot
    try {
      this._snapshotUponDeath = this.snapshot
    } catch (e) {
      // the children are dead already, so stopping here would leave this node
      // alive over them
      warnError(`${this} died without a snapshot, which threw: ${e}`)
    }

    this._internalEvents?.clearAll()

    this.baseFinalizeDeath()
  }

  onSnapshot(onChange: (snapshot: S) => void): IDisposer {
    this._addSnapshotReaction()
    const unregister = this.internalEvents().register(
      InternalEvents.Snapshot,
      onChange
    )
    return () => {
      unregister()
      // The reaction re-serializes the whole subtree on every change, so leaving
      // it running once the last listener is gone would keep charging the node
      // for a snapshot nobody receives. Referential stability of getSnapshot()
      // does not depend on it — that comes from keepAlive on _snapshotComputed.
      if (!this._internalEvents?.hasSubscribers(InternalEvents.Snapshot)) {
        this._removeSnapshotReaction()
      }
    }
  }

  protected emitSnapshot(snapshot: S): void {
    this._internalEvents?.emit(InternalEvents.Snapshot, snapshot)
  }

  onPatch(
    handler: (patch: IJsonPatch, reversePatch: IJsonPatch) => void
  ): IDisposer {
    return this.internalEvents().register(InternalEvents.Patch, handler)
  }

  emitPatch(basePatch: IReversibleJsonPatch, source: AnyNode): void {
    if (this._internalEvents?.hasSubscribers(InternalEvents.Patch)) {
      const localizedPatch: IReversibleJsonPatch = {
        ...basePatch,
        path: `${source.untrackedPath.slice(this.untrackedPath.length)}/${basePatch.path}` // calculate the relative path of the patch
      }
      const [patch, reversePatch] = splitPatch(localizedPatch)
      this._internalEvents?.emit(InternalEvents.Patch, patch, reversePatch)
    }
    if (this.parent) {
      this.parent.emitPatch(basePatch, source)
    }
  }

  hasDisposer(disposer: () => void): boolean {
    return !!this._internalEvents?.has(InternalEvents.Dispose, disposer)
  }

  addDisposer(disposer: () => void): void {
    if (!this.hasDisposer(disposer)) {
      this.internalEvents().register(InternalEvents.Dispose, disposer, true)
      return
    }
    throw fail(
      "cannot add a disposer when it is already registered for execution"
    )
  }

  removeDisposer(disposer: () => void): void {
    if (!this._internalEvents?.has(InternalEvents.Dispose, disposer)) {
      throw fail(
        "cannot remove a disposer which was never registered for execution"
      )
    }
    this._internalEvents?.unregister(InternalEvents.Dispose, disposer)
  }

  // copy-on-write: an action running its middlewares holds this array, and a
  // middleware disposing itself mid-run must not shift the ones after it
  private removeMiddleware(middleware: IMiddleware): void {
    const rest = this.middlewares?.filter(m => m !== middleware)
    this.middlewares = rest?.length ? rest : undefined
  }

  addMiddleWare(handler: IMiddlewareHandler, includeHooks = true): IDisposer {
    const middleware = { handler, includeHooks }
    this.middlewares = this.middlewares
      ? [...this.middlewares, middleware]
      : [middleware]

    return () => {
      this.removeMiddleware(middleware)
    }
  }

  applyPatchLocally(subpath: string, patch: IJsonPatch): void {
    this.assertWritable({
      subpath
    })
    this.createObservableInstanceIfNeeded()
    this.type.applyPatchLocally(this, subpath, patch)
  }

  private _addSnapshotReaction(): void {
    if (!this._snapshotReactionDisposer) {
      const snapshotDisposer = reaction(
        () => this.snapshot,
        snapshot => this.emitSnapshot(snapshot),
        snapshotReactionOptions
      )
      this.addDisposer(snapshotDisposer)
      this._snapshotReactionDisposer = snapshotDisposer
    }
  }

  private _removeSnapshotReaction(): void {
    const disposer = this._snapshotReactionDisposer
    if (!disposer) {
      return
    }
    this._snapshotReactionDisposer = undefined
    // not removeDisposer(), which throws when the registration is already gone —
    // the last listener can be disposed from within a disposer, i.e. after
    // aboutToDie has cleared them
    this._internalEvents?.unregister(InternalEvents.Dispose, disposer)
    disposer()
  }

  // created on first registration: most nodes never get a listener
  private _internalEvents?: EventHandlers<InternalEventHandlers<S>>

  private internalEvents(): EventHandlers<InternalEventHandlers<S>> {
    return (this._internalEvents ??= new EventHandlers())
  }
}
ObjectNode.prototype.createObservableInstance = action(
  ObjectNode.prototype.createObservableInstance
)
ObjectNode.prototype.detach = action(ObjectNode.prototype.detach)

/**
 * @internal
 * @hidden
 */
export type AnyObjectNode = ObjectNode<any, any, any>

/**
 * @internal
 * @hidden
 */
export interface AssertAliveContext {
  subpath?: string | undefined
  actionContext?: IMiddlewareEvent | undefined
}
