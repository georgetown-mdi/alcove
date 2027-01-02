import {
  Alias,
  type Document,
  isAlias,
  isCollection,
  isPair,
  isScalar,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

/**
 * Give every alias of `doc` the node it names, found in one walk, so resolving
 * an alias does not search the document. The library's own `resolve` still
 * counts the references and refuses too many.
 *
 * An alias names the last node before it, in document order, with its anchor.
 * The targets are of the document as it is here, so call this on a document
 * nothing edits afterwards. The walk is iterative: it cannot overflow the stack
 * on a document the library reads.
 */
export function resolveAliasesInOneWalk(doc: Document.Parsed): void {
  const anchored = new Map<string, Scalar | YAMLMap | YAMLSeq>();
  const pending: Array<unknown> = [doc.contents];
  while (pending.length > 0) {
    const node = pending.pop();
    if (isAlias(node)) {
      const target = anchored.get(node.source);
      node.resolve = (document, context) => {
        // With no context the library only looks the node up.
        if (context === undefined) return target;
        context.aliasResolveCache = target === undefined ? [] : [target];
        return Alias.prototype.resolve.call(node, document, context);
      };
    } else if (isPair(node)) {
      pending.push(node.value, node.key);
    } else if (isScalar(node) || isCollection(node)) {
      if (node.anchor) anchored.set(node.anchor, node as Scalar | YAMLMap);
      if (isCollection(node))
        for (let i = node.items.length - 1; i >= 0; i--)
          pending.push(node.items[i]);
    }
  }
}
