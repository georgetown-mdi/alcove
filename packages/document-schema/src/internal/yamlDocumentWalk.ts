import {
  Alias,
  type Document,
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  isSeq,
  type ParsedNode,
  YAMLMap,
  YAMLParseError,
  YAMLSeq,
} from "yaml";

type AliasTarget = NonNullable<ReturnType<Alias["resolve"]>>;

/** What a refused node is, and what to do about it where that is not plain
 * from its kind: both fixed text. */
interface Refusal {
  readonly kind: string;
  readonly correction?: string;
}

const COLLECTION_KEY: Refusal = { kind: "a list or map used as a key" };
const MERGE_KEY: Refusal = {
  kind: "a merge key (<<)",
  correction: "Write out the settings it adds",
};

/** A node the library reads and Alcove refuses. */
export class RefusedNodeError extends YAMLParseError {
  readonly kind: string;
  readonly correction: string | undefined;

  constructor(start: number, { kind, correction }: Refusal) {
    super([start, start + 1], "NON_STRING_KEY", kind);
    this.kind = kind;
    this.correction = correction;
  }
}

/** What one walk of a parsed document finds. */
export interface YamlDocumentWalk {
  /** The first key that is a list or a map, or an alias of one, or, with
   * `jsonValuesOnly`, a merge key or a value JSON does not have. */
  readonly refusedNode: RefusedNodeError | undefined;
  /**
   * Give every alias the node it names, so resolving it does not search the
   * document. The library's own `resolve` still counts the references and
   * refuses too many. Nothing may edit the document afterwards.
   */
  readonly bindAliases: () => void;
}

/** What the library reads `node` as where JSON has no such value: a set or an
 * ordered map, whose nodes are subclasses, a date, or binary data. */
function valueJsonLacks(node: unknown): string | undefined {
  if (isMap(node)) return node.constructor === YAMLMap ? undefined : "a set";
  if (isSeq(node))
    return node.constructor === YAMLSeq ? undefined : "an ordered map";
  if (
    !isScalar(node) ||
    node.value === null ||
    ["string", "number", "boolean"].includes(typeof node.value)
  )
    return undefined;
  if (node.value instanceof Date) return "a date";
  return node.value instanceof Uint8Array ? "binary data" : "a special value";
}

/** The start of `from`, as the library starts a block map at its first colon. */
function startOf(from: ParsedNode): number {
  let node = from;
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
export function walkYamlDocument(
  doc: Document.Parsed,
  jsonValuesOnly: boolean,
): YamlDocumentWalk {
  const anchored = new Map<string, AliasTarget>();
  // Under `undefined`, the aliases that name no anchor before them.
  const aliasesOf = new Map<AliasTarget | undefined, Array<Alias>>([
    [undefined, []],
  ]);
  let refusedNode: RefusedNodeError | undefined;
  const plainMerges = doc.schema.tags.some(
    (tag) => tag.tag === "tag:yaml.org,2002:merge" && tag.default,
  );
  // The library merges a key its merge tag made, and, where that tag is on by
  // default, any other unquoted `<<`.
  const isMerge = (key: unknown): boolean =>
    isScalar(key) &&
    (key.addToJSMap !== undefined ||
      (plainMerges && key.type === "PLAIN" && key.value === "<<"));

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
    let refused: unknown = node;
    let refusal: Refusal | undefined;
    const lacking = jsonValuesOnly ? valueJsonLacks(node) : undefined;
    if (lacking !== undefined)
      refusal = {
        kind: lacking,
        correction: "Write it as text in quotes, a list or a map, with no tag",
      };
    if (isCollection(node)) children = node.items;
    else if (isPair(node)) {
      children = [node.key, node.value];
      const key = isAlias(node.key) ? anchored.get(node.key.source) : node.key;
      refused = node.key;
      if (isCollection(key)) refusal = COLLECTION_KEY;
      else if (jsonValuesOnly && isMerge(node.key)) refusal = MERGE_KEY;
    } else markWeighted(node);
    if (refusal !== undefined)
      refusedNode ??= new RefusedNodeError(
        startOf(refused as ParsedNode),
        refusal,
      );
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
    refusedNode,
    bindAliases: () => {
      for (const [target, aliases] of aliasesOf) {
        const resolve = resolverOf(target);
        for (const alias of aliases) alias.resolve = resolve;
      }
    },
  };
}
