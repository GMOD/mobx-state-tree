import {
  type IAnyStateTreeNode,
  type IDisposer,
  addMiddleware,
  assertIsStateTreeNode,
  devMode,
  getRelativePathBetweenNodes,
  getStateTreeNode,
  getType,
  isArray,
  isPlainObject,
  isPrimitive,
  isProtected,
  isRoot,
  isStateTreeNode,
  warnError
} from "../internal.ts"

export interface ISerializedActionCall {
  name: string
  path?: string
  args?: any[]
}

function serializeArgument(arg: any): any {
  if (arg instanceof Date) {
    return { $MST_DATE: arg.getTime() }
  }
  if (isPrimitive(arg)) {
    return arg
  }
  // We should not serialize MST nodes, even if we can, because we don't know if the receiving party can handle a raw snapshot instead of an
  // MST type instance. So if one wants to serialize a MST node that was pass in, either explitly pass: 1: an id, 2: a (relative) path, 3: a snapshot
  if (isStateTreeNode(arg)) {
    return serializeTheUnserializable(`[MSTNode: ${getType(arg).name}]`)
  }
  if (typeof arg === "function") {
    return serializeTheUnserializable(`[function]`)
  }
  if (typeof arg === "object" && !isPlainObject(arg) && !isArray(arg)) {
    return serializeTheUnserializable(
      `[object ${arg?.constructor?.name || "Complex Object"}]`
    )
  }
  try {
    // Check if serializable, cycle free etc...
    // MWE: there must be a better way....
    JSON.stringify(arg) // or throws
    return arg
  } catch (e) {
    return serializeTheUnserializable(`${e}`)
  }
}

function serializeTheUnserializable(baseType: string) {
  return {
    $MST_UNSERIALIZABLE: true,
    type: baseType
  }
}

/**
 * Registers a function that will be invoked for each action that is called on the provided model instance, or to any of its children.
 * See [actions](https://github.com/mobxjs/mobx-state-tree#actions) for more details. onAction events are emitted only for the outermost called action in the stack.
 * Action can also be intercepted by middleware using addMiddleware to change the function call before it will be run.
 *
 * Not all action arguments might be serializable. For unserializable arguments, a struct like `{ $MST_UNSERIALIZABLE: true, type: "someType" }` will be generated.
 * MST Nodes are considered non-serializable as well (they could be serialized as there snapshot, but it is uncertain whether an replaying party will be able to handle such a non-instantiated snapshot).
 * Rather, when using `onAction` middleware, one should consider in passing arguments which are 1: an id, 2: a (relative) path, or 3: a snapshot. Instead of a real MST node.
 *
 * Example:
 * ```ts
 * const Todo = types.model({
 *   task: types.string
 * })
 *
 * const TodoStore = types.model({
 *   todos: types.array(Todo)
 * }).actions(self => ({
 *   add(todo) {
 *     self.todos.push(todo);
 *   }
 * }))
 *
 * const s = TodoStore.create({ todos: [] })
 *
 * let disposer = onAction(s, (call) => {
 *   console.log(call);
 * })
 *
 * s.add({ task: "Grab a coffee" })
 * // Logs: { name: "add", path: "", args: [{ task: "Grab a coffee" }] }
 * ```
 *
 * @param target
 * @param listener
 * @param attachAfter (default false) fires the listener *after* the action has executed instead of before.
 * @returns
 */
export function onAction(
  target: IAnyStateTreeNode,
  listener: (call: ISerializedActionCall) => void,
  attachAfter = false
): IDisposer {
  // check all arguments
  assertIsStateTreeNode(target, 1)
  if (devMode()) {
    if (!isRoot(target)) {
      warnError(
        "Warning: Attaching onAction listeners to non root nodes is dangerous: No events will be emitted for actions initiated higher up in the tree."
      )
    }
    if (!isProtected(target)) {
      warnError(
        "Warning: Attaching onAction listeners to non protected nodes is dangerous: No events will be emitted for direct modifications without action."
      )
    }
  }

  return addMiddleware(target, function handler(rawCall, next) {
    if (rawCall.type === "action" && rawCall.id === rawCall.rootId) {
      const sourceNode = getStateTreeNode(rawCall.context)
      const info = {
        name: rawCall.name,
        path: getRelativePathBetweenNodes(getStateTreeNode(target), sourceNode),
        args: rawCall.args.map(serializeArgument)
      }
      if (attachAfter) {
        const res = next(rawCall)
        listener(info)
        return res
      } else {
        listener(info)
        return next(rawCall)
      }
    } else {
      return next(rawCall)
    }
  })
}
