/**
 * Naming the settings a refused exchange file holds, as the FILE spells them.
 *
 * Two readers of an operator-written `alcove.yaml` share this: the managed
 * exchange's configuration import
 * (`apps/web/src/psi/managed/managedCommandLineImport.ts`) and the console's
 * mount load (`apps/console/src/jobs/configLoad.ts`). Both refuse a document
 * the shared schema rejects, and both must point the operator at a line of their
 * own file -- snake_case under the path of the block holding it, never the
 * camelCase of the parsed shape (docs/spec/EXCHANGE_FILE.md, "How a setting is
 * named").
 *
 * Only NAMES leave here. A setting's value can be a credential, an address, or a
 * path, so no document value ever enters a refusal, and no Zod issue message
 * but core's relay url refusal ({@link relayUrlRefusalSentences}) and its
 * refusal of a newer `format_version`, which names the two versions only: a
 * built-in Zod code composes the offending value into its own message.
 *
 * The two readers word their own sentences around this list. What an operator
 * does about a stored field they cannot see differs from what they do about a
 * line in the file in front of them, and the allowlists they measure against
 * differ too -- the managed import takes a credential-free webrtc locator, the
 * console owns the mount and takes credentials and paths.
 */

import type { ZodError } from "zod";
import {
  UNALLOCATED_SERVER_HOST_MESSAGE,
  isRelayUrlRefusalIssue,
} from "@alcove/connection-settings/connection";
import {
  snakeizeKey,
  snakeizeKeyForDisplay,
} from "@alcove/document-schema/camelizeKeys";
import {
  SPACE_AFTER_COLON_STEP,
  lacksSpaceAfterColon,
} from "@alcove/document-schema/unreadKeys";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

/**
 * How many offending fields a refusal names before it counts the rest. A
 * hand-edited file with one mistake names it; a file off the schema wholesale
 * would otherwise list every field of it in one message.
 */
const MAX_REFUSED_FIELDS_NAMED = 5;

/** One field name joined onto the path of the block holding it. */
function joinFieldPath(parent: string, field: string): string {
  return parent === "" ? field : `${parent}.${field}`;
}

/**
 * One key of a document object as the FILE spells it, or undefined when the
 * object holds no such key. The schema reads a camelized copy of the document,
 * so a key the file wrote in snake_case reaches a Zod issue under its camelCase
 * name; the file's own object holds one spelling or the other.
 */
export function keyAsWritten(
  container: unknown,
  key: string,
): string | undefined {
  if (typeof container !== "object" || container === null) return undefined;
  const written = container as Record<string, unknown>;
  if (Object.hasOwn(written, key)) return key;
  const snakeized = snakeizeKey(key);
  return Object.hasOwn(written, snakeized) ? snakeized : undefined;
}

/**
 * The document's own value at a Zod issue's path, walked segment by segment in
 * whichever spelling the file writes ({@link keyAsWritten}).
 */
export function documentValueAt(
  document: unknown,
  path: ReadonlyArray<PropertyKey>,
): unknown {
  return path.reduce<unknown>((value, segment) => {
    if (typeof segment === "number")
      return Array.isArray(value) ? value[segment] : undefined;
    const key = keyAsWritten(value, String(segment));
    return key === undefined
      ? undefined
      : (value as Record<string, unknown>)[key];
  }, document);
}

/**
 * One Zod issue path as the FILE spells it: snake_case keys
 * ({@link snakeizeKeyForDisplay}, since the schema parses the camelized shape),
 * array indices in brackets, and the path cut at a `params` segment -- the key
 * inside that free-form record is the author's own text, and the block locates
 * the problem well enough.
 *
 * `writtenKey` is a key the schema does not name, joined onto that path as the
 * file spells it and NOT snakeized: it is read back out of the document rather
 * than derived from the camelized shape, and rewriting it would name a line the
 * file does not hold (`Mystery-Key` renders as `_mystery-_key`). It is redacted
 * as every segment is. A cut path drops it, for the reason the cut has.
 */
function documentFieldPath(
  path: ReadonlyArray<PropertyKey>,
  writtenKey?: string,
): string {
  const paramsIndex = path.indexOf("params");
  const segments = paramsIndex >= 0 ? path.slice(0, paramsIndex + 1) : path;
  const rendered = segments.reduce<string>(
    (renderedPath, segment) =>
      typeof segment === "number"
        ? `${renderedPath}[${segment}]`
        : joinFieldPath(renderedPath, snakeizeKeyForDisplay(String(segment))),
    "",
  );
  return writtenKey === undefined || paramsIndex >= 0
    ? rendered
    : joinFieldPath(rendered, redactPrivateKeyMaterial(writtenKey));
}

/**
 * The fields one Zod issue names, as the FILE spells them. A key outside the
 * schema is reported at its PARENT object's path -- empty for a top-level key --
 * with the offending names on `keys`, so naming the key itself takes joining
 * each of them onto that path, spelled as the document under that path spells
 * it. Every other issue names the field its path points at, and an issue at the
 * document root names none.
 */
function refusedFields(
  issue: ZodError["issues"][number],
  document: unknown,
): Array<string> {
  if (issue.code === "unrecognized_keys") {
    const container = documentValueAt(document, issue.path);
    return issue.keys.map((key) =>
      documentFieldPath(issue.path, keyAsWritten(container, key) ?? key),
    );
  }
  const field = documentFieldPath(issue.path);
  return field === "" ? [] : [field];
}

/** Whether one Zod issue is core's refusal of a create-mode server block with
 * no `host` ({@link UNALLOCATED_SERVER_HOST_MESSAGE}). */
function isUnallocatedServerHostIssue(
  issue: ZodError["issues"][number],
): boolean {
  return (
    issue.code === "custom" && issue.message === UNALLOCATED_SERVER_HOST_MESSAGE
  );
}

/**
 * Whether a schema refusal holds core's refusal of a create-mode server block
 * with no `host`. That field is not a line to fix by hand -- `alcove invite`
 * creates the server and writes its address -- so each reader states that step
 * in its own fixed sentence, and {@link refusedDocumentFields} does not name it.
 */
export function refusesUnallocatedServerHost(error: ZodError): boolean {
  return error.issues.some(isUnallocatedServerHostIssue);
}

/**
 * Every field a schema refusal names, each once and in issue order, leaving out
 * a create-mode server's missing `host` ({@link refusesUnallocatedServerHost}).
 * Empty for a document the schema rejected at its root, which names no line to
 * fix -- the caller's own sentence says so.
 */
export function refusedDocumentFields(
  error: ZodError,
  document: unknown,
): Array<string> {
  return [
    ...new Set(
      error.issues
        .filter((issue) => !isUnallocatedServerHostIssue(issue))
        .flatMap((issue) => refusedFields(issue, document)),
    ),
  ];
}

/**
 * Each relay url refusal a schema refusal holds, as `In <field>, <why>.`, the
 * field as the FILE spells it: the first {@link MAX_REFUSED_FIELDS_NAMED}.
 * Core words it by the url's position and its fix and never by its text
 * ({@link isRelayUrlRefusalIssue}), so a refusal can show the issue message.
 */
export function relayUrlRefusalSentences(error: ZodError): Array<string> {
  return error.issues
    .filter((issue) => isRelayUrlRefusalIssue(issue))
    .slice(0, MAX_REFUSED_FIELDS_NAMED)
    .map((issue) => `In ${documentFieldPath(issue.path)}, ${issue.message}.`);
}

/**
 * The values each setting with a fixed set of them takes, for each a schema
 * refusal holds: `Set <field> to <value> or <value>.`, or `Set each of
 * <fields> to ...` where several fields take one set, which is stated once. The
 * first {@link MAX_REFUSED_FIELDS_NAMED} sets, each naming that many of its
 * fields and counting the rest. The values are the schema's own, never the
 * file's.
 */
export function allowedValueSentences(error: ZodError): Array<string> {
  const fieldsByValues = new Map<string, Set<string>>();
  for (const issue of error.issues) {
    if (issue.code !== "invalid_value") continue;
    const values = issue.values.map(String).join(" or ");
    const fields = fieldsByValues.get(values) ?? new Set<string>();
    fieldsByValues.set(values, fields.add(documentFieldPath(issue.path)));
  }
  return [...fieldsByValues]
    .slice(0, MAX_REFUSED_FIELDS_NAMED)
    .map(([values, fields]) => {
      const named = [...fields].slice(0, MAX_REFUSED_FIELDS_NAMED);
      const beyond = fields.size - named.length;
      const listed = new Intl.ListFormat("en-US").format(
        beyond > 0 ? [...named, `${beyond} more`] : named,
      );
      return `Set ${fields.size > 1 ? "each of " : ""}${listed} to ${values}.`;
    });
}

/** The step for a setting written with no space after its colon, where a
 * schema refusal holds one. */
export function spaceAfterColonSentences(error: ZodError): Array<string> {
  return error.issues.some(
    (issue) =>
      issue.code === "unrecognized_keys" &&
      issue.keys.some(lacksSpaceAfterColon),
  )
    ? [`${SPACE_AFTER_COLON_STEP}.`]
    : [];
}

/**
 * A field list as a refusal states it: the first
 * {@link MAX_REFUSED_FIELDS_NAMED} names, then a count of the rest.
 */
export function namedFieldList(fields: ReadonlyArray<string>): string {
  const named = fields.slice(0, MAX_REFUSED_FIELDS_NAMED);
  const beyond = fields.length - named.length;
  return beyond > 0
    ? `${named.join(", ")}, and ${beyond} more`
    : named.join(", ");
}
