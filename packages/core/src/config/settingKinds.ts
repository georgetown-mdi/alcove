import { z } from "zod";
import { camelizeKey, snakeizeKey } from "@alcove/document-schema/camelizeKeys";

import { ExchangeSpecSchema } from "./exchangeSpec.ts";

/**
 * What an exchange file's schema takes at a setting: a scalar, a `list` of
 * plain text, `entries` (a list of anything else), or a `block` of further
 * settings. `entry` is a place inside a list, which no dotted name reaches.
 */
export type SettingKind =
  "text" | "integer" | "boolean" | "list" | "entries" | "block" | "entry";

/**
 * One kind of value a setting takes, with what the schema says of it. The
 * lengths are of text, in UTF-16 code units, and `values` is present where the
 * schema takes only those.
 */
export interface SettingForm {
  kind: Exclude<SettingKind, "entry">;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  values?: string[];
}

/** The JSON Schema keywords read here. */
interface SchemaNode {
  type?: string;
  properties?: Record<string, SchemaNode>;
  required?: string[];
  items?: SchemaNode;
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
  const?: unknown;
  enum?: unknown[];
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

let exchangeFileSchema: SchemaNode | undefined;

function alternatives(node: SchemaNode): SchemaNode[] {
  const options = node.anyOf ?? node.oneOf;
  return options === undefined ? [node] : options.flatMap(alternatives);
}

function kindsOf(node: SchemaNode): SettingForm["kind"][] {
  switch (node.type) {
    case "string":
      return ["text"];
    case "integer":
      return ["integer"];
    case "boolean":
      return ["boolean"];
    case "array":
      return [node.items?.type === "string" ? "list" : "entries"];
    case "object":
      return ["block"];
    default:
      return [];
  }
}

function schemaRoot(): SchemaNode {
  exchangeFileSchema ??= z.toJSONSchema(ExchangeSpecSchema, {
    io: "input",
    unrepresentable: "any",
  }) as SchemaNode;
  return exchangeFileSchema;
}

/** What the schema takes at `key`, as the schema spells it, of any of `nodes`. */
function nodesUnder(nodes: readonly SchemaNode[], key: string): SchemaNode[] {
  return nodes.flatMap(({ properties }) =>
    properties !== undefined && Object.hasOwn(properties, key)
      ? alternatives(properties[key])
      : [],
  );
}

/** What the schema takes at `keyPath`, or `undefined` inside a list. */
function nodesAt(keyPath: readonly string[]): SchemaNode[] | undefined {
  let nodes = [schemaRoot()];
  for (const segment of keyPath) {
    if (nodes.some(({ type }) => type === "array")) return undefined;
    nodes = nodesUnder(nodes, camelizeKey(segment));
  }
  return nodes;
}

/**
 * Every {@link SettingKind} the exchange file's schema takes at `keyPath`, as
 * the file spells it, on any channel. Empty where the schema has no setting
 * there, a key of a free-form block included.
 */
export function settingKinds(
  keyPath: readonly string[],
): ReadonlySet<SettingKind> {
  return new Set(nodesAt(keyPath)?.flatMap(kindsOf) ?? ["entry"]);
}

/** The outermost of a bound every node states, or `undefined` where one does not. */
function outermost(
  bounds: ReadonlyArray<number | undefined>,
  pick: (...values: number[]) => number,
): number | undefined {
  const stated = bounds.filter((bound) => bound !== undefined);
  return stated.length === bounds.length ? pick(...stated) : undefined;
}

function formOf(
  kind: SettingForm["kind"],
  nodes: readonly SchemaNode[],
): SettingForm {
  const minimum = outermost(
    nodes.map((node) =>
      node.exclusiveMinimum === undefined
        ? node.minimum
        : node.exclusiveMinimum + 1,
    ),
    Math.min,
  );
  // The largest safe integer is every integer's limit, not one of the setting.
  const maximum = outermost(
    nodes.map((node) =>
      node.maximum === Number.MAX_SAFE_INTEGER ? undefined : node.maximum,
    ),
    Math.max,
  );
  const minLength = outermost(
    nodes.map((node) => node.minLength),
    Math.min,
  );
  const maxLength = outermost(
    nodes.map((node) => node.maxLength),
    Math.max,
  );
  const values = nodes.map(
    (node) => node.enum ?? (node.const === undefined ? [] : [node.const]),
  );
  return {
    kind,
    ...(minimum !== undefined && { minimum }),
    ...(maximum !== undefined && { maximum }),
    ...(minLength !== undefined && { minLength }),
    ...(maxLength !== undefined && { maxLength }),
    ...(values.every(({ length }) => length > 0) && {
      values: [...new Set(values.flat().map(String))],
    }),
  };
}

/**
 * Each kind of value the exchange file's schema takes at `keyPath`, as
 * {@link settingKinds} finds them, with its bounds and its fixed values. A
 * bound the channels differ on is the wider one.
 */
export function settingForms(keyPath: readonly string[]): SettingForm[] {
  const nodes = nodesAt(keyPath) ?? [];
  return [...new Set(nodes.flatMap(kindsOf))].map((kind) =>
    formOf(
      kind,
      nodes.filter((node) => kindsOf(node).includes(kind)),
    ),
  );
}

/**
 * Whether the block holding the setting at `keyPath` is refused without it, so
 * it has no default. The block itself may be one a file leaves out.
 */
export function settingRequired(keyPath: readonly string[]): boolean {
  const key = camelizeKey(keyPath[keyPath.length - 1] ?? "");
  const holders = (nodesAt(keyPath.slice(0, -1)) ?? []).filter(
    ({ properties }) =>
      properties !== undefined && Object.hasOwn(properties, key),
  );
  return (
    holders.length > 0 &&
    holders.every(({ required }) => required?.includes(key) === true)
  );
}

/** Whether `node` is the connection block of a channel other than `channel`. */
function isOfOtherChannel(
  { properties }: SchemaNode,
  channel: string | undefined,
): boolean {
  const own = properties?.["channel"]?.const;
  return channel !== undefined && own !== undefined && own !== channel;
}

/**
 * The dotted name of every setting and block of the exchange file's schema, on
 * `channel` or, where it is absent, on any, as the file spells it: each block
 * before what is in it. Nothing inside a list or a free-form block has one.
 */
export function settingNames(channel?: string): string[] {
  const namesUnder = (nodes: readonly SchemaNode[], path: string): string[] => {
    const read = nodes.filter((node) => !isOfOtherChannel(node, channel));
    return [
      ...new Set(
        read.flatMap(({ properties }) => Object.keys(properties ?? {})),
      ),
    ].flatMap((key) => {
      const under = nodesUnder(read, key);
      // A key the schema names only to refuse it takes no kind of value.
      if (under.flatMap(kindsOf).length === 0) return [];
      const name = `${path}${snakeizeKey(key)}`;
      return [name, ...namesUnder(under, `${name}.`)];
    });
  };
  return namesUnder([schemaRoot()], "");
}
