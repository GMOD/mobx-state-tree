import { type IAtom, _isComputingDerivation, createAtom } from "mobx"

import {
  type AnyNode,
  type AnyObjectNode,
  type IAnyComplexType,
  ObjectNode,
  fail
} from "../../internal.ts"

let identifierCacheId = 0

interface IdentifierEntry {
  nodes: AnyObjectNode[]
  // from one counter for the whole cache, so an id that left and came back
  // never repeats a version a reference resolved against
  version: number
  // only once something tracked has asked for this id
  atom?: IAtom
}

/**
 * @internal
 * @hidden
 */
export class IdentifierCache {
  readonly cacheId = identifierCacheId++

  // n.b. in cache all identifiers are normalized to strings
  private readonly entries = new Map<string, IdentifierEntry>()
  private version = 0

  private changed(identifier: string, entry: IdentifierEntry) {
    entry.version = ++this.version
    if (entry.atom) {
      entry.atom.reportChanged()
    } else if (!entry.nodes.length) {
      this.entries.delete(identifier)
    }
  }

  private read(identifier: string): IdentifierEntry | undefined {
    let entry = this.entries.get(identifier)
    if (_isComputingDerivation()) {
      if (!entry) {
        entry = { nodes: [], version: 0 }
        this.entries.set(identifier, entry)
      }
      const observed = entry
      observed.atom ??= createAtom("identifier", undefined, () => {
        delete observed.atom
        if (!observed.nodes.length) {
          this.entries.delete(identifier)
        }
      })
      observed.atom.reportObserved()
    }
    return entry
  }

  getModificationCount(identifier: string): number {
    return this.read(identifier)?.version ?? 0
  }

  addNodeToCache(node: AnyObjectNode): void {
    if (node.identifierAttribute) {
      const identifier = node.identifier!
      let entry = this.entries.get(identifier)
      if (!entry) {
        entry = { nodes: [], version: 0 }
        this.entries.set(identifier, entry)
      }
      if (entry.nodes.includes(node)) {
        throw fail(`Already registered`)
      }
      entry.nodes.push(node)
      this.changed(identifier, entry)
    }
  }

  mergeCache(node: AnyObjectNode) {
    for (const { nodes } of node.identifierCache!.entries.values()) {
      for (const child of nodes) {
        this.addNodeToCache(child)
      }
    }
  }

  notifyDied(node: AnyObjectNode) {
    if (node.identifierAttribute) {
      const entry = this.entries.get(node.identifier!)
      if (entry) {
        const index = entry.nodes.indexOf(node)
        if (index >= 0) {
          entry.nodes.splice(index, 1)
        }
        this.changed(node.identifier!, entry)
      }
    }
  }

  splitCache(splitNode: AnyObjectNode): IdentifierCache {
    const newCache = new IdentifierCache()
    if (this.entries.size === 0) {
      return newCache
    }
    const moveSubtree = (node: AnyNode) => {
      if (!(node instanceof ObjectNode) || !node.isAlive) {
        return
      }
      if (
        node.identifierAttribute &&
        this.entries.get(node.identifier!)?.nodes.includes(node)
      ) {
        this.notifyDied(node)
        newCache.addNodeToCache(node)
      }
      node.getChildren().forEach(moveSubtree)
    }
    moveSubtree(splitNode)
    return newCache
  }

  has(type: IAnyComplexType, identifier: string): boolean {
    const nodes = this.read(identifier)?.nodes
    return !!nodes?.some(candidate => type.isAssignableFrom(candidate.type))
  }

  resolve<IT extends IAnyComplexType>(
    type: IT,
    identifier: string
  ): ObjectNode<
    IT["CreationType"],
    IT["SnapshotType"],
    IT["TypeWithoutSTN"]
  > | null {
    const nodes = this.read(identifier)?.nodes
    if (!nodes) {
      return null
    }
    const matches = nodes.filter(candidate =>
      type.isAssignableFrom(candidate.type)
    )
    switch (matches.length) {
      case 0:
        return null
      case 1:
        return matches[0]!
      default:
        throw fail(
          `Cannot resolve a reference to type '${
            type.name
          }' with id: '${identifier}' unambigously, there are multiple candidates: ${matches
            .map(n => n.path)
            .join(", ")}`
        )
    }
  }
}
