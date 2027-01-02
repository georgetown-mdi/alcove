import {
  Alias,
  type Document,
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  type ParsedNode,
} from "yaml";

type AliasTarget = NonNullable<ReturnType<Alias["resolve"]>>;

/** What one walk of a parsed document finds. */
export interface YamlDocumentWalk {
  /** Where the first key that is a list or a map, or an alias of one, starts. */
  readonly collectionKeyStart: number | undefined;
  /**
   * Give every alias the node it names, so resolving it does not search the
   * document. The library's own `resolve` still counts the references and
   * refuses too many. Nothing may edit the document afterwards.
   */
  readonly bindAliases: () => void;
}

/** The start of `key`, as the library starts a block map at its first colon. */
function startOf(key: ParsedNode): number {
  let node = key;
  let start = node.range[0];
  while (isMap(node) && node.items.length > 0) {
    node = node.items[0].key;
    start = Math.min(start, node.range[0]);
  }
  return start;
}

/**
 * Walk `doc` once, in document order. An alias names the last node before it
 * with its anchor. The walk is iterative, so it cannot overflow the stack on a
 * document the library reads.
 */
export function walkYamlDocument(doc: Document.Parsed): YamlDocumentWalk {
  const anchored = new Map<string, AliasTarget>();
  // Under `undefined`, the aliases that name no anchor before them.
  const aliasesOf = new Map<AliasTarget | undefined, Array<Alias>>([
    [undefined, []],
  ]);
  let collectionKeyStart: number | undefined;

  // The library weighs an anchored node by its contents at each reference
  // until the weight is above zero. `weighted` holds the nodes where it is:
  // those containing a scalar, or an alias of a node weighed above zero.
  const parents = new Map<unknown, unknown>();
  const weighted = new Set<unknown>();
  const markWeighted = (from: unknown): void => {
    for (let node = from; node && !weighted.has(node); node = parents.get(node))
      weighted.add(node);
  };

  const pending: Array<unknown> = [doc.contents];
  while (pending.length > 0) {
    const node = pending.pop();
    if (isAlias(node)) {
      aliasesOf.get(anchored.get(node.source))?.push(node);
      continue;
    }
    if ((isScalar(node) || isCollection(node)) && node.anchor) {
      anchored.set(node.anchor, node as AliasTarget);
      aliasesOf.set(node as AliasTarget, []);
    }
    let children: ReadonlyArray<unknown> = [];
    if (isCollection(node)) children = node.items;
    else if (isPair(node)) {
      children = [node.key, node.value];
      const key = isAlias(node.key) ? anchored.get(node.key.source) : node.key;
      if (isCollection(key))
        collectionKeyStart ??= startOf(node.key as ParsedNode);
    } else markWeighted(node);
    for (let i = children.length - 1; i >= 0; i--) {
      if (children[i] === null) markWeighted(node);
      else parents.set(children[i], node);
      pending.push(children[i]);
    }
  }

  const resolverOf = (target: AliasTarget | undefined): Alias["resolve"] =>
    function (this: Alias, document, context) {
      // With no context the library only looks the node up.
      if (target === undefined || context === undefined) return target;
      const references = context.anchors.get(target);
      if (references?.res !== undefined && !weighted.has(target)) {
        references.count += 1;
        return target;
      }
      context.aliasResolveCache = [target];
      const resolved = Alias.prototype.resolve.call(this, document, context);
      if (weighted.has(target))
        aliasesOf.get(target)?.splice(0).forEach(markWeighted);
      return resolved;
    };
  return {
    collectionKeyStart,
    bindAliases: () => {
      for (const [target, aliases] of aliasesOf) {
        const resolve = resolverOf(target);
        for (const alias of aliases) alias.resolve = resolve;
      }
    },
  };
}
