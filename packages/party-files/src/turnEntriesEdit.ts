import { isDeepStrictEqual } from "node:util";

import {
  isTurnProviderEntry,
  turnEntryWrittenIndexes,
} from "@alcove/connection-settings/connection";
import type { TurnEntry } from "@alcove/connection-settings/connection";

import { isMap, isSeq } from "yaml";
import type { Document } from "yaml";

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

/** The change of a file's `connection.turn` list. */
export interface TurnEntriesEdit {
  /** The urls of the entries that state no account, in order. */
  urls: readonly string[];
  /** The entries that state an account to remove, each by its place among
   * those entries of the loaded list, counted from 0. */
  removedAccounts: readonly number[];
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

/**
 * Each of `urls` with the entry of the file that is to hold it: the entries
 * at either end whose urls stay keep them, those between take the urls between
 * in order, and a url past the last of those has no entry.
 */
function placedUrls(
  written: readonly WrittenUrl[],
  urls: readonly string[],
): Array<{ url: string; item: number | undefined }> {
  const shorter = Math.min(written.length, urls.length);
  let first = 0;
  while (first < shorter && written[first].url === urls[first]) first += 1;
  let last = 0;
  while (
    last < shorter - first &&
    written[written.length - 1 - last].url === urls[urls.length - 1 - last]
  )
    last += 1;
  return urls.map((url, index) => {
    const fromEnd = urls.length - index;
    if (fromEnd <= last)
      return { url, item: written[written.length - fromEnd].item };
    return {
      url,
      item: index < written.length - last ? written[index].item : undefined,
    };
  });
}

/**
 * Change the `connection.turn` list of `doc` as `edit` asks. `loaded` is that
 * list as the configuration loads, where an entry joining several urls with
 * commas reads as one for each. An entry that keeps its urls keeps its values
 * and comments, a changed one has its `url` alone rewritten, and the list is
 * removed with its last entry. Undefined where nothing changes.
 *
 * @throws {UsageError} where the list, or an entry to change, holds a YAML
 *   anchor, alias, or merge key, or `edit` names an account the list has not.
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
  const accounts: Array<{ url: string | undefined; item: number }> = [];
  loaded.forEach((entry, index) => {
    const item = itemOf[index];
    if (isTurnProviderEntry(entry)) accounts.push({ url: undefined, item });
    else
      (turnEntryHasAccount(entry) ? accounts : own).push({
        url: entry.url,
        item,
      });
  });
  if (edit.removedAccounts.some((account) => accounts[account] === undefined))
    throw configFileRefusal(
      configPath,
      "was left unchanged: the relay account to remove is not in it. Open " +
        "the file again, then try again.",
    );

  // What each entry of the file is to hold, a provider entry naming no url.
  const before = items.map((): Array<string | undefined> => []);
  const after = items.map((): Array<string | undefined> => []);
  const added = new Map<number, string[]>();
  for (const { url, item } of [...own, ...accounts]) before[item].push(url);
  accounts.forEach(({ url, item }, account) => {
    if (!edit.removedAccounts.includes(account)) after[item].push(url);
  });
  const placed = placedUrls(own, edit.urls);
  let at = own.length > 0 ? own[0].item - 1 : items.length - 1;
  placed.forEach(({ url, item }, index) => {
    const next = placed.slice(index).find((other) => other.item !== undefined);
    if (item === undefined && (next === undefined || next.item !== at)) {
      added.set(at, [...(added.get(at) ?? []), url]);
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
  const entryFor = (url: string): unknown => doc.createNode({ url });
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
