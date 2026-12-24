import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";
import type {
  LinkageField,
  LinkageKey,
} from "@alcove/linkage-terms/linkageTermsSchema";

/**
 * Whether the elements of `key` could all read one input column under the
 * default binding (`resolveFieldColumns` with no authored standardization), so
 * the key matches on one field: every element names the same field, or one
 * semantic type is among `fieldSourceColumnTypes` of every element's field as
 * `fields` declares it -- two fields of one type, or a field and one derived
 * from its type. Two `common_id` fields count too: the default binding leaves
 * them for a person to bind, who can pick one column for both. An element whose
 * field `fields` does not declare is compared by its name. A partner can fill
 * its input with guessed values of that column and learn which of them the
 * other party's file holds (docs/SECURITY_DESIGN.md, Threat model). A party's own standardization can bind two such fields to
 * different columns, and the key is still marked. Every surface that marks
 * keys reads this one test through {@link linkageKeyOneFieldMark}, with
 * `ONE_FIELD_KEY_COPY` (consentFacts.ts); the mark warns and never refuses a
 * key.
 */
export function linkageKeyUsesOneField(
  key: Pick<LinkageKey, "elements">,
  fields: ReadonlyArray<Pick<LinkageField, "name" | "type">>,
): boolean {
  const typeByName = new Map(fields.map((field) => [field.name, field.type]));
  const columnsEachCouldRead = key.elements.map((element) => {
    const type = typeByName.get(element.field);
    return type === undefined
      ? [`field:${element.field}`]
      : fieldSourceColumnTypes(type).map((columnType) => `type:${columnType}`);
  });
  const [first = [], ...rest] = columnsEachCouldRead;
  return first.some((column) =>
    rest.every((candidates) => candidates.includes(column)),
  );
}

/**
 * How a surface words the mark on a key {@link linkageKeyUsesOneField} marks:
 * `uses` when its elements name one distinct field, however often and under
 * whatever alias; `mayUse` when they name more than one, which a party's own
 * standardization can bind to different columns. Indexes
 * `ONE_FIELD_KEY_COPY` (consentFacts.ts).
 */
export type OneFieldKeyMark = "uses" | "mayUse";

/** The mark on `key`, or undefined for a key that is not marked. */
export function linkageKeyOneFieldMark(
  key: Pick<LinkageKey, "elements">,
  fields: ReadonlyArray<Pick<LinkageField, "name" | "type">>,
): OneFieldKeyMark | undefined {
  if (!linkageKeyUsesOneField(key, fields)) return undefined;
  const namedFields = new Set(key.elements.map((element) => element.field));
  return namedFields.size === 1 ? "uses" : "mayUse";
}

/**
 * The mark one line covering every key in `marks` takes: `uses` when every
 * marked key is `uses`, `mayUse` when any is `mayUse`, since a key that uses
 * one field also may, and undefined when no key is marked.
 */
export function oneFieldTermsMark(
  marks: Iterable<OneFieldKeyMark | undefined>,
): OneFieldKeyMark | undefined {
  let combined: OneFieldKeyMark | undefined;
  for (const mark of marks) {
    if (mark === "mayUse") return "mayUse";
    if (mark === "uses") combined = "uses";
  }
  return combined;
}
