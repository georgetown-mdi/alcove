import {
  NAME_SHAPE_PATTERN,
  referencedLinkageFieldNames,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { isolatedColumnName } from "@components/ColumnName";

import { normalizeLinkageTermsText } from "../linkageTermsText";

import type {
  LinkageField,
  LinkageKey,
} from "@alcove/linkage-terms/linkageTermsSchema";

import type { AdvancedInviteDraft } from "./advancedInviteTypes";

/**
 * The name the inviter types for each common ID field. The draft's keys and
 * cleaning read the field by the draft's own name for it, which typing does
 * not change; the typed one replaces it only in what is built from the draft.
 */

/** One common ID field of the draft, as the column grid edits its name. */
export interface CommonIdField {
  /** The column the field reads; empty for a loaded field with no column. */
  column: string;
  /** The draft's own name for the field. */
  name: string;
  /** What the name control shows: the text typed, or {@link name}. */
  typed: string;
  /** Why the terms cannot give the field that name; absent where they can. */
  problem?: string;
}

/** The name the terms give a field: an untouched one exactly as it was. */
function builtName({ name, typed }: CommonIdField): string {
  return typed === name ? name : normalizeLinkageTermsText(typed);
}

/** Every common ID field `draft` declares, in the order the terms list them,
 * then each loaded one with no column whose name a field of another type has,
 * which the terms cannot hold either. */
export function commonIdFields(
  draft: AdvancedInviteDraft,
): Array<CommonIdField> {
  // Matched by type too, since a common ID and a field of another type can share
  // a name. A field no transformation cleans reads the first column of its type.
  const columnOf = ({ name, type }: LinkageField): string => {
    const readable = fieldSourceColumnTypes(type).flatMap((source) =>
      draft.metadata.filter((c) => c.role === "linkage" && c.type === source),
    );
    const reads = draft.standardization.find(
      ({ output, input }) =>
        output === name && readable.some((column) => column.name === input),
    );
    return reads?.input ?? readable.at(0)?.name ?? "";
  };
  const declared = authoredLinkageFields(draft.metadata, draft.standardization);
  const otherTypes = declared.filter(({ type }) => type !== "common_id");
  const commonId = (field: LinkageField, column: string): CommonIdField => {
    const { name } = field;
    const entry = draft.commonIdNames?.find(
      (held) => held.column === column && held.field === name,
    );
    return { column, name, typed: entry?.typed ?? name };
  };
  const read = declared
    .filter(({ type }) => type === "common_id")
    .map((field) => commonId(field, columnOf(field)));
  const columnless = (draft.importedLinkageFields ?? [])
    .filter(
      ({ name, type }) =>
        type === "common_id" &&
        !read.some((field) => field.name === name) &&
        otherTypes.some((other) => other.name === name),
    )
    .map((field) => commonId(field, ""));
  const fields = [...read, ...columnless];
  const ownNames = new Set(fields.map(({ name }) => name));
  const keys = draft.keys.map(({ key }) => key);
  const taken = [
    ...(draft.importedLinkageFields ?? []).map(({ name }) => name),
    ...referencedLinkageFieldNames(keys),
  ]
    .filter((name) => !ownNames.has(name))
    .concat(otherTypes.map(({ name }) => name));
  const partNames = (field: string) =>
    keys
      .filter(({ elements }) =>
        elements.some(
          (element) => element.field === field && element.name === undefined,
        ),
      )
      .flatMap(({ elements }) => elements.map((element) => element.name));
  return fields.map((field) => {
    // The keys could not tell the two apart, whatever name is typed.
    const sharing = otherTypes.find(({ name }) => name === field.name);
    if (sharing !== undefined)
      return {
        ...field,
        problem:
          `The column "${isolatedColumnName(columnOf(sharing))}" already has ` +
          `a field named "${sanitizeForDisplay(field.name)}", this Common ` +
          "ID's original name. Change that column's type.",
      };
    const name = builtName(field);
    const problem =
      nameProblem(name) ??
      (taken.includes(name) ||
      fields.some((other) => other !== field && builtName(other) === name)
        ? "Another field already has this Common ID name. Enter a different one."
        : partNames(field.name).includes(name)
          ? "Another part of a linkage key already has this Common ID name. " +
            "Enter a different one."
          : undefined);
    return problem === undefined ? field : { ...field, problem };
  });
}

/** Why the terms schema refuses `name` for a common ID field on its own, or
 * undefined where it takes it. */
function nameProblem(name: string): string | undefined {
  const parsed = safeParseLinkageTerms({
    ...getDefaultLinkageTerms("probe"),
    linkageFields: [{ name, type: "common_id" }],
    linkageKeys: [{ name: "probe", elements: [{ field: name }] }],
  });
  if (parsed.success) return undefined;
  if (name === "") return "Enter a Common ID name.";
  return NAME_SHAPE_PATTERN.test(name)
    ? "This Common ID name cannot be used. Enter a different one."
    : "A Common ID name cannot contain control or text-direction characters.";
}

/** What to do about the common ID field `name`, which no column is chosen for.
 * The name comes from a loaded document, so it is sanitized for display. */
export function commonIdColumnNotStated(name: string): string {
  return (
    `${sanitizeForDisplay(name)}: nothing says which of your columns holds ` +
    "this Common ID. Choose its column under Cleaning."
  );
}

/** `draft` with `typed` as the name of its common ID field `name`. */
export function draftWithCommonIdName(
  draft: AdvancedInviteDraft,
  name: string,
  typed: string,
): AdvancedInviteDraft {
  const column = commonIdFields(draft).find(
    (field) => field.name === name,
  )?.column;
  if (column === undefined) return draft;
  return {
    ...draft,
    commonIdNames: [
      ...(draft.commonIdNames ?? []).filter(
        (entry) => entry.column !== column || entry.field !== name,
      ),
      { column, field: name, typed },
    ],
  };
}

/** `after`, an edit of `before` that changes which columns its common ID fields
 * read, with each typed name moved to the column its field reads in `after`. */
export function withCommonIdNamesMoved(
  before: AdvancedInviteDraft,
  after: AdvancedInviteDraft,
): AdvancedInviteDraft {
  const now = commonIdFields(after);
  let names = after.commonIdNames;
  for (const { column, name, typed } of commonIdFields(before)) {
    const to = now.find((field) => field.name === name)?.column ?? column;
    if (to !== column)
      names = names
        ?.filter(({ field }) => field !== name)
        .concat(typed === name ? [] : { column: to, field: name, typed });
  }
  return { ...after, commonIdNames: names };
}

/** New names for common ID fields, each by the draft's own name for it. */
export type CommonIdNames = ReadonlyMap<string, string>;

/** Each common ID field of `draft` the built terms name differently. Empty
 * while the terms cannot hold one of the names, which blocks generation, so
 * what is shown meanwhile is the draft's own names. */
export function commonIdNames(draft: AdvancedInviteDraft): CommonIdNames {
  if (draft.commonIdNames === undefined) return new Map();
  const fields = commonIdFields(draft);
  if (fields.some(({ problem }) => problem !== undefined)) return new Map();
  return new Map(
    fields
      .map((field) => [field.name, builtName(field)] as const)
      .filter(([name, built]) => name !== built),
  );
}

/** `draft` as its terms are built from it: each common ID field under the name
 * typed for it, everywhere it reads one, and no typed name left to apply. */
export function draftUnderBuiltNames(
  draft: AdvancedInviteDraft,
): AdvancedInviteDraft {
  const names = commonIdNames(draft);
  if (names.size === 0) return draft;
  const renamed = (field: string) => names.get(field) ?? field;
  const renamedKey = (key: LinkageKey): LinkageKey => {
    // A swap names an element by its alias, or by its field where it has none.
    const swapped = (id: string) =>
      key.elements.some(({ name }) => name === id) ? id : renamed(id);
    return {
      ...key,
      elements: key.elements.map((element) => ({
        ...element,
        field: renamed(element.field),
      })),
      ...(key.swap !== undefined && {
        swap: [swapped(key.swap[0]), swapped(key.swap[1])],
      }),
      ...(key.condition !== undefined && {
        condition: {
          ...key.condition,
          missingField: renamed(key.condition.missingField),
        },
      }),
    };
  };
  const { commonIdNames: _typed, ...kept } = draft;
  return {
    ...kept,
    standardization: draft.standardization.map((transformation) => ({
      ...transformation,
      output: renamed(transformation.output),
    })),
    keys: draft.keys.map((entry) => ({ ...entry, key: renamedKey(entry.key) })),
    ...(draft.importedLinkageFields !== undefined && {
      importedLinkageFields: draft.importedLinkageFields.map((field) => ({
        ...field,
        name: renamed(field.name),
      })),
    }),
  };
}
