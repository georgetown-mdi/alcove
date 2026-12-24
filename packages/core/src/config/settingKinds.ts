import { z } from "zod";
import { camelizeKey } from "@alcove/document-schema/camelizeKeys";

import { ExchangeSpecSchema } from "./exchangeSpec.ts";

/**
 * What an exchange file's schema takes at a setting: a scalar, a `list` of
 * plain text, `entries` (a list of anything else), or a `block` of further
 * settings. `entry` is a place inside a list, which no dotted name reaches.
 */
export type SettingKind =
  "text" | "number" | "boolean" | "list" | "entries" | "block" | "entry";

/** The JSON Schema keywords {@link settingKinds} reads. */
interface SchemaNode {
  type?: string;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
}

let exchangeFileSchema: SchemaNode | undefined;

function alternatives(node: SchemaNode): SchemaNode[] {
  const options = node.anyOf ?? node.oneOf;
  return options === undefined ? [node] : options.flatMap(alternatives);
}

function kindsOf(node: SchemaNode): SettingKind[] {
  switch (node.type) {
    case "string":
      return ["text"];
    case "integer":
    case "number":
      return ["number"];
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

/**
 * Every {@link SettingKind} the exchange file's schema takes at `keyPath`, as
 * the file spells it, on any channel. Empty where the schema has no setting
 * there, a key of a free-form block included.
 */
export function settingKinds(
  keyPath: readonly string[],
): ReadonlySet<SettingKind> {
  exchangeFileSchema ??= z.toJSONSchema(ExchangeSpecSchema, {
    io: "input",
    unrepresentable: "any",
  }) as SchemaNode;
  let nodes = [exchangeFileSchema];
  for (const segment of keyPath) {
    if (nodes.some(({ type }) => type === "array")) return new Set(["entry"]);
    const key = camelizeKey(segment);
    nodes = nodes.flatMap(({ properties }) =>
      properties !== undefined && Object.hasOwn(properties, key)
        ? alternatives(properties[key])
        : [],
    );
  }
  return new Set(nodes.flatMap(kindsOf));
}
