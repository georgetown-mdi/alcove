import type {
  ConfigSettingProblem,
  ConfigSettingSource,
  ConfigSettingValue,
  ConfigShowSetting,
} from "@alcove/cli-contract";
import { turnEntryWrittenIndexes } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { payloadColumnWrittenIndexes } from "@alcove/linkage-terms/linkageTermsSchema";
import { keyNameForMessage } from "@alcove/untrusted-text/describeDecodeError";

import { changeableSettings } from "./changeableSettings.ts";
import type { ConfigAsWritten } from "./configAsWritten.ts";
import {
  PROVISION_AUTH_SETTING_NAMES,
  SFTP_CREDENTIAL_SETTING_NAMES,
  settingsUnreadBy,
} from "./configFilePaths.ts";
import { configPlaceholderFields } from "./configPlaceholders.ts";
import { isCredentialSetting } from "./credentialSettings.ts";
import {
  literalCredentials,
  type CredentialFields,
} from "./literalCredentials.ts";
import { ownSettingNames } from "./ownSettings.ts";

/** One step into a document: a key of a mapping, or an index of a list. */
type Segment = string | number;

/** A setting of the document and the value it holds. */
interface Leaf {
  path: Segment[];
  value: unknown;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The setting's key as it is printed: as the file spells it, `a.b[0].c`, each
 * name cut after a colon ({@link keyNameForMessage}) and otherwise as written,
 * so two settings can have one key. */
function keyOf(path: readonly Segment[]): string {
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${segment}]`;
      const name = keyNameForMessage(segment);
      return index === 0 ? name : `.${name}`;
    })
    .join("");
}

/**
 * Whether the mapping at `path` is one setting rather than a block: a
 * transform's `params` and the connection's `provider_options`, whose keys
 * are free-form.
 */
function isWholeSetting(path: readonly Segment[]): boolean {
  return (
    path[path.length - 1] === "params" ||
    keyOf(path) === "connection.provider_options"
  );
}

/**
 * Every setting under `value`: a mapping is entered key by key, a list
 * holding a mapping or a list is entered entry by entry, and anything else,
 * a list of plain values included, is one setting.
 */
function leavesOf(value: unknown, path: Segment[], into: Leaf[]): Leaf[] {
  if (isMapping(value) && !isWholeSetting(path)) {
    const entries = Object.entries(value);
    if (entries.length === 0) into.push({ path, value });
    for (const [key, item] of entries) leavesOf(item, [...path, key], into);
    return into;
  }
  if (
    Array.isArray(value) &&
    value.some((item) => isMapping(item) || Array.isArray(item))
  ) {
    value.forEach((item, index) => leavesOf(item, [...path, index], into));
    return into;
  }
  into.push({ path, value });
  return into;
}

/** Whether the document states a value at `path`. */
function states(document: unknown, path: readonly Segment[]): boolean {
  let node = document;
  for (const segment of path) {
    if (typeof segment === "number") {
      if (!Array.isArray(node) || segment >= node.length) return false;
      node = node[segment];
    } else {
      if (!isMapping(node) || !Object.hasOwn(node, segment)) return false;
      node = node[segment];
    }
  }
  return node !== undefined;
}

/** The list at `keys` in `document`, or `undefined` where it holds none. */
function listAt(
  document: unknown,
  keys: readonly string[],
): unknown[] | undefined {
  let node = document;
  for (const key of keys) {
    if (!isMapping(node) || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return Array.isArray(node) ? node : undefined;
}

/**
 * The lists of mappings the configuration reads to a different number of
 * entries than the file wrote, with each read entry's written index as the
 * library reads it: a `turn` entry joining several urls with commas reads to
 * one entry each, and a repeated payload column reads to the first.
 */
const REREAD_LISTS: ReadonlyArray<{
  keys: readonly string[];
  writtenIndexes: (written: readonly unknown[]) => number[];
}> = [
  { keys: ["connection", "turn"], writtenIndexes: turnEntryWrittenIndexes },
  {
    keys: ["linkage_terms", "payload", "send"],
    writtenIndexes: payloadColumnWrittenIndexes,
  },
  {
    keys: ["linkage_terms", "payload", "receive"],
    writtenIndexes: payloadColumnWrittenIndexes,
  },
];

/** A list of the document that reads to other entries than it wrote. */
interface RereadList {
  keys: readonly string[];
  /** The written index of each entry the list reads to. */
  indexes: readonly number[];
}

/** Each list of the document that is one of {@link REREAD_LISTS}. */
function rereadListsOf(document: unknown): RereadList[] {
  const found: RereadList[] = [];
  for (const { keys, writtenIndexes } of REREAD_LISTS) {
    const written = listAt(document, keys);
    if (written !== undefined)
      found.push({ keys, indexes: writtenIndexes(written) });
  }
  return found;
}

/**
 * The path in the document as the file writes it of the setting at `path` in
 * the configuration as read: where `path` is within an entry of one of
 * `lists`, the index is the written entry's.
 */
function writtenPath(
  lists: readonly RereadList[],
  path: readonly Segment[],
): Segment[] {
  for (const { keys, indexes } of lists) {
    const index = path[keys.length];
    if (typeof index !== "number" || !keys.every((key, at) => path[at] === key))
      continue;
    const origin = indexes[index];
    return origin === undefined
      ? [...path]
      : [...keys, origin, ...path.slice(keys.length + 1)];
  }
  return [...path];
}

/**
 * Whether the setting at `path` holds a secret value: a credential of the
 * connection ({@link isCredentialSetting}), the connection's
 * `provider_options`, whose values reach the transport as written, and the
 * shared secret.
 */
function holdsSecret(path: readonly Segment[]): boolean {
  const key = keyOf(path);
  return (
    isCredentialSetting(
      path.filter((segment): segment is string => typeof segment === "string"),
    ) ||
    key === "connection.provider_options" ||
    key === "authentication.shared_secret"
  );
}

/**
 * The settings an acceptance records from the partner's invitation: the
 * relay it names, and the `deduplicate` it declares for the partner's side.
 */
function recordedFromInvitation(path: readonly Segment[]): boolean {
  return (
    path[0] === "expected_partner_deduplicate" ||
    (path[0] === "connection" && path[1] === "invitation_relay")
  );
}

/** Whether the problem a check names at `field` is one of `key`'s. */
function isWithin(field: string, key: string): boolean {
  return (
    field === key || field.startsWith(`${key}.`) || field.startsWith(`${key}[`)
  );
}

/** The setting at `path` as it is shown, a credential's value left out. */
function shownSetting(
  path: readonly Segment[],
  source: ConfigSettingSource,
  value: unknown,
): ConfigShowSetting {
  return {
    key: keyOf(path),
    source,
    ...(holdsSecret(path)
      ? { secret: value === undefined ? "absent" : "present" }
      : value !== undefined && { value: value as ConfigSettingValue }),
  };
}

/** The problems the checks below find by key, each at a key the schema names,
 * which holds no colon. A placeholder is found in a setting's own value.
 * A `server.provision` block with `mode: create` is not reported unread:
 * removing its `mode` alone leaves a block whose endpoint every run calls. */
function problemsByKey(
  spec: ExchangeSpec,
  injectedKeys: readonly string[],
): Array<{ field: string; problem: ConfigSettingProblem }> {
  const found: Array<{ field: string; problem: ConfigSettingProblem }> = [];
  const server = (spec.connection as { server?: CredentialFields }).server;
  for (const { configField } of literalCredentials(server))
    found.push({ field: configField, problem: "typedCredential" });
  for (const key of injectedKeys)
    found.push({ field: `authentication.${key}`, problem: "ignored" });
  const provisionAuth: string[] = Object.values(PROVISION_AUTH_SETTING_NAMES);
  for (const field of settingsUnreadBy(spec, {}))
    if (!provisionAuth.includes(field))
      found.push({ field, problem: "unread" });
  return found;
}

/**
 * Every setting of a configuration read as `alcove exchange` reads it: each
 * the file states, in the order the configuration schema reads them, then each
 * credential the channel signs in with and each of this party's own settings
 * ({@link ownSettingNames}), where the file does not state it. A credential's
 * value is never in it. `alcove config show --json` prints these, and the
 * console shows them.
 */
export function configSettings({
  document,
  spec,
  injectedAuth,
}: ConfigAsWritten): ConfigShowSetting[] {
  const asWritten = snakeizeKeys(document);
  const rereadLists = rereadListsOf(asWritten);
  const settings: ConfigShowSetting[] = [];
  const holdingPlaceholder = new Set<ConfigShowSetting>();
  const leaves: Leaf[] = [];
  const injected: Leaf[] = injectedAuth.map(({ key, value }) => ({
    path: ["authentication", key],
    value,
  }));
  let injectedPlaced = injected.length === 0;
  for (const [key, value] of Object.entries(
    snakeizeKeys(spec) as Record<string, unknown>,
  )) {
    if (key !== "authentication" || injectedPlaced) {
      leavesOf(value, [key], leaves);
      continue;
    }
    if (!isMapping(value) || Object.keys(value).length > 0)
      leavesOf(value, [key], leaves);
    leaves.push(...injected);
    injectedPlaced = true;
  }
  if (!injectedPlaced) leaves.push(...injected);
  for (const leaf of leaves) {
    const source: ConfigSettingSource = injected.includes(leaf)
      ? "file"
      : !states(asWritten, writtenPath(rereadLists, leaf.path))
        ? "default"
        : recordedFromInvitation(leaf.path)
          ? "invitation"
          : "file";
    const shown = shownSetting(leaf.path, source, leaf.value);
    settings.push(shown);
    if (
      !injected.includes(leaf) &&
      configPlaceholderFields(leaf.value, []).length > 0
    )
      holdingPlaceholder.add(shown);
  }
  const listed = (key: string): boolean =>
    settings.some((shown) => isWithin(shown.key, key));
  const channel = spec.connection.channel;
  const unstated = [
    ...(channel === "sftp" ? Object.values(SFTP_CREDENTIAL_SETTING_NAMES) : []),
    ...ownSettingNames(channel),
  ];
  for (const key of unstated)
    if (!listed(key))
      settings.push(shownSetting(key.split("."), "default", undefined));
  const problems = problemsByKey(
    spec,
    injectedAuth.map(({ key }) => key),
  );
  return settings.map((shown) => {
    if (shown.source === "default") return shown;
    const own = problems
      .filter(({ field }) => isWithin(field, shown.key))
      .map(({ problem }) => problem);
    if (holdingPlaceholder.has(shown)) own.unshift("placeholder");
    return own.length === 0 ? shown : { ...shown, problems: [...new Set(own)] };
  });
}

/**
 * Each setting `alcove config set` takes on `channel` that `settings`, a
 * {@link configSettings} list, leaves out, as not stated. A block is named by
 * the settings in it, and one that has none listed is its own entry.
 */
export function unlistedSettings(
  settings: readonly ConfigShowSetting[],
  channel: ExchangeSpec["connection"]["channel"],
): ConfigShowSetting[] {
  const names = changeableSettings()
    .filter(({ channels }) => channels.includes(channel))
    .map(({ name }) => name);
  return names
    .filter(
      (name) =>
        !names.some((other) => other.startsWith(`${name}.`)) &&
        !settings.some(({ key }) => isWithin(key, name)),
    )
    .map((name) => shownSetting(name.split("."), "default", undefined));
}
