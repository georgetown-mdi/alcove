// The board items a merged pull request delivers, read from its body's
// Implements line (`.github/PULL_REQUEST_TEMPLATE.md`), and with `partOf` its
// Part of lines too: the fallback for an item whose body has no
// `Delivered by:` line, which the follow-ups pass writes only for the PRs
// merged in its own window.

const IMPLEMENTS = /^Implements\b/i;
const IMPLEMENTS_OR_PART_OF = /^(?:Implements|Part of)\b/i;
const ITEM_LINK = /(?:projects\/(\d+)\/[^\s)]*?)?[?&]itemId=(\d+)/g;

/**
 * The items `body`'s Implements lines name, and its Part of lines when
 * `partOf` is set, as `<board>/<itemId>`, the board `*` where the link names
 * none.
 */
export function implementedItems(body, { partOf = false } = {}) {
  const lineRe = partOf ? IMPLEMENTS_OR_PART_OF : IMPLEMENTS;
  const refs = [];
  for (const line of (body || "").split(/\r?\n/)) {
    if (!lineRe.test(line.trim())) continue;
    for (const m of line.matchAll(ITEM_LINK)) {
      refs.push(`${m[1] ?? "*"}/${m[2]}`);
    }
  }
  return refs;
}

/**
 * Item ref to the merged PRs whose Implements line (or, with `partOf`, Part
 * of line) names it, from `prs` (`{ number, body, state?, mergedAt? }`, as
 * `gh pr list --json` writes them; a row whose `state` or `mergedAt` shows it
 * unmerged is left out). Look an item up with `implementersOf`.
 */
export function implementingPrs(prs, { partOf = false } = {}) {
  const byItem = new Map();
  for (const p of prs ?? []) {
    if (p.state !== undefined && p.state !== "MERGED") continue;
    if (p.mergedAt === null) continue;
    for (const ref of implementedItems(p.body, { partOf })) {
      if (!byItem.has(ref)) byItem.set(ref, new Set());
      byItem.get(ref).add(p.number);
    }
  }
  return byItem;
}

/** The merged PRs, ascending, `implementingPrs`'s map names for `ref`. */
export function implementersOf(byItem, ref) {
  const id = ref.split("/")[1];
  return [
    ...new Set([...(byItem.get(ref) ?? []), ...(byItem.get(`*/${id}`) ?? [])]),
  ].sort((a, b) => a - b);
}
