import { isDeepStrictEqual } from "node:util";

import {
  isTurnProviderEntry,
  turnEntryWrittenIndexes,
} from "@alcove/connection-settings/connection";
import type {
  TurnEntry,
  TurnProviderEntry,
} from "@alcove/connection-settings/connection";

import { isMap, isNode, isSeq } from "yaml";
import type { Document, YAMLSeq } from "yaml";

import {
  configFileRefusal,
  refuseAnchoredWrite,
  refuseAnchorsWithin,
} from "./configInPlaceEdit.ts";
import type { SettingChange } from "./settingsEdit.ts";

// Changing the relays `connection.turn` lists one entry at a time, so an entry
// that states a credential keeps its values and comments while the others
// change.

const TURN = ["connection", "turn"];
const TURN_LABEL = TURN.join(".");

/** An entry that states an account to remove: its place among those entries of
 * the loaded list, counted from 0, and the url or provider the operator saw
 * there. */
export type RemovedTurnAccount = { place: number } & (
  { url: string } | { provider: TurnProviderEntry["provider"] }
);

/** The change of a file's `connection.turn` list. */
export interface TurnEntriesEdit {
  /** The urls of the entries that state no account, in order. */
  urls: readonly string[];
  removedAccounts: readonly RemovedTurnAccount[];
}

/** Whether `entry` states a credential of its own: a username and credential,
 * or a provider's key. */
export function turnEntryHasAccount(entry: TurnEntry): boolean {
  return isTurnProviderEntry(entry) || entry.credential !== undefined;
}

/** One url of the list, and the entry of the file that holds it. */
interface WrittenUrl {
  url: string;
  item: number;
}

/** The places of the longest run of urls that `written` and `urls` both hold
 * in the same order, one from each. */
function keptUrls(
  written: readonly WrittenUrl[],
  urls: readonly string[],
): Array<{ from: number; to: number }> {
  const longest = [...written, undefined].map(() =>
    new Array<number>(urls.length + 1).fill(0),
  );
  for (let from = written.length - 1; from >= 0; from -= 1)
    for (let to = urls.length - 1; to >= 0; to -= 1)
      longest[from][to] =
        written[from].url === urls[to]
          ? longest[from + 1][to + 1] + 1
          : Math.max(longest[from + 1][to], longest[from][to + 1]);
  const kept: Array<{ from: number; to: number }> = [];
  let from = 0;
  let to = 0;
  while (from < written.length && to < urls.length)
    if (written[from].url === urls[to]) {
      kept.push({ from, to });
      from += 1;
      to += 1;
    } else if (longest[from + 1][to] >= longest[from][to + 1]) from += 1;
    else to += 1;
  return kept;
}

/** One url the list is to hold: in `item`, the entry of the file that keeps
 * its place, or in an entry put there, which is `moved` where the file has
 * one. */
interface PlacedUrl {
  url: string;
  item?: number;
  moved?: number;
}

/**
 * Each of `urls` with the entry of the file that is to hold it: the entries
 * whose urls stay in order keep them ({@link keptUrls}), an entry of one url
 * moves with it, those left between two kept ones take the urls between in
 * order, and a url past the last of those has no entry.
 */
function placedUrls(
  written: readonly WrittenUrl[],
  urls: readonly string[],
): PlacedUrl[] {
  const kept = keptUrls(written, urls);
  const alone = ({ item }: WrittenUrl) =>
    written.filter((other) => other.item === item).length === 1;
  const moves = new Map<number, number>();
  const taken = new Set(kept.map(({ from }) => from));
  urls.forEach((url, index) => {
    if (kept.some(({ to }) => to === index)) return;
    const from = written.findIndex(
      (entry, place) => entry.url === url && !taken.has(place) && alone(entry),
    );
    if (from === -1) return;
    moves.set(from, index);
    taken.add(from);
  });
  let free = 0;
  return urls.map((url, index) => {
    const from = [...moves].find(([, to]) => to === index)?.[0];
    if (from !== undefined) return { url, moved: written[from].item };
    const next = kept.find(({ to }) => to >= index);
    if (next?.to === index) free = next.from;
    while (moves.has(free)) free += 1;
    if (free >= (next?.from ?? written.length) && next?.to !== index)
      return { url };
    free += 1;
    return { url, item: written[free - 1].item };
  });
}

/**
 * Hold the comment lines directly above the first entry of `list` as that
 * entry's, as every other entry's are held: the parser gives them to the list.
 * What stands above a blank line, or on the line of the list's own key, stays
 * the list's.
 */
function giveFirstEntryItsComment(source: string, list: YAMLSeq): void {
  const first = list.items[0];
  const above = list.commentBefore;
  if (above == null || list.flow === true || !isNode(first)) return;
  const linesAbove = source.slice(0, list.range?.[0]).split("\n").slice(0, -1);
  let directlyAbove = 0;
  while (
    linesAbove
      .at(-1 - directlyAbove)
      ?.trimStart()
      .startsWith("#")
  )
    directlyAbove += 1;
  if (directlyAbove === 0) return;
  const lines = above.split("\n");
  const own = lines.splice(-directlyAbove);
  list.commentBefore = lines.length > 0 ? lines.join("\n") : undefined;
  first.commentBefore = [
    ...own,
    ...(first.commentBefore == null ? [] : [first.commentBefore]),
  ].join("\n");
}

/**
 * Change the `connection.turn` list of `doc` as `edit` asks. `loaded` is that
 * list as the configuration loads, where an entry joining several urls with
 * commas reads as one for each. An entry that keeps its urls keeps its values
 * and comments, also where one of a single url moves, a changed one has its
 * `url` alone rewritten, and the list is removed with its last entry.
 * Undefined where nothing changes.
 *
 * @throws {UsageError} where the list, or an entry to change, holds a YAML
 *   anchor, alias, or merge key, or `edit` removes an account that is not at
 *   its place in the list.
 */
export function applyTurnEntriesEdit(
  configPath: string,
  doc: Document,
  source: string,
  loaded: readonly TurnEntry[],
  edit: TurnEntriesEdit,
  anchorRefusal: string,
): SettingChange | undefined {
  refuseAnchoredWrite(configPath, doc, source, TURN, anchorRefusal);
  const list: unknown = doc.getIn(TURN, true);
  const items = isSeq(list) ? list.items : [];
  const itemOf = isSeq(list)
    ? turnEntryWrittenIndexes(list.toJS(doc) as unknown[])
    : [];
  const own: WrittenUrl[] = [];
  const accounts: Array<{ url?: string; provider?: string; item: number }> = [];
  loaded.forEach((entry, index) => {
    const item = itemOf[index];
    if (isTurnProviderEntry(entry))
      accounts.push({ provider: entry.provider, item });
    else
      (turnEntryHasAccount(entry) ? accounts : own).push({
        url: entry.url,
        item,
      });
  });
  const removed = new Set<number>();
  for (const { place, ...shown } of edit.removedAccounts) {
    const account = accounts.at(place);
    if (
      account === undefined ||
      ("url" in shown
        ? account.url !== shown.url
        : account.provider !== shown.provider)
    )
      throw configFileRefusal(
        configPath,
        "was left unchanged: its relays with an account are not the ones " +
          "shown when you chose which to remove. Open the file again, then " +
          "try again.",
      );
    removed.add(place);
  }

  // What each entry of the file is to hold, a provider entry naming no url.
  const before = items.map((): Array<string | undefined> => []);
  const after = items.map((): Array<string | undefined> => []);
  const added = new Map<number, PlacedUrl[]>();
  for (const { url, item } of [...own, ...accounts]) before[item].push(url);
  accounts.forEach(({ url, item }, account) => {
    if (!removed.has(account)) after[item].push(url);
  });
  const placed = placedUrls(own, edit.urls);
  let at = own.length > 0 ? own[0].item - 1 : items.length - 1;
  placed.forEach((place, index) => {
    const { url, item } = place;
    const next = placed.slice(index).find((other) => other.item !== undefined);
    if (item === undefined && (next === undefined || next.item !== at)) {
      added.set(at, [...(added.get(at) ?? []), place]);
      return;
    }
    at = item ?? at;
    after[at].push(url);
  });

  const changed = items.flatMap((_item, index) =>
    isDeepStrictEqual(before[index], after[index]) ? [] : [index],
  );
  if (changed.length === 0 && added.size === 0) return undefined;
  for (const index of changed)
    refuseAnchorsWithin(
      configPath,
      source,
      items[index],
      TURN_LABEL,
      anchorRefusal,
    );
  if (isSeq(list)) giveFirstEntryItsComment(source, list);
  const entryFor = ({ url, moved }: PlacedUrl): unknown =>
    moved === undefined ? doc.createNode({ url }) : items[moved];
  const kept = [
    ...(added.get(-1) ?? []).map(entryFor),
    ...items.flatMap((item, index) => {
      const urls = after[index];
      if (changed.includes(index) && urls.length > 0 && isMap(item))
        item.set("url", urls.join(","));
      return [
        ...(urls.length > 0 ? [item] : []),
        ...(added.get(index) ?? []).map(entryFor),
      ];
    }),
  ];
  if (kept.length === 0) doc.deleteIn(TURN);
  else if (isSeq(list)) list.items = kept;
  else doc.setIn(TURN, doc.createNode(edit.urls.map((url) => ({ url }))));
  return {
    keyPath: TURN,
    before: own.map(({ url }) => url),
    after: [...edit.urls],
  };
}
