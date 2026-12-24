import {
  NAME_SHAPE_PATTERN,
  referencedLinkageFieldNames,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";

import { normalizeLinkageTermsText } from "../linkageTermsText";

import type { LinkageKey } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

import type { AdvancedInviteDraft } from "./advancedInviteTypes";

/**
 * The name the inviter types for each common ID field. The draft's keys and
 * cleaning read the field by the draft's own name for it, which typing does
 * not change; the typed one replaces it only in what is built from the draft.
 */

/** One common ID field of the draft, as the column grid edits its name. */
export interface CommonIdField {
  /** The column the field reads. */
  column: string;
  /** The draft's own name for the field. */
  name: string;
  /** What the name control shows: the text typed, or {@link name}. */
  typed: string;
  /** Why the terms cannot give the field that name; absent where they can. */
  problem?: string;
}

/** Whether `column` is a common ID used to match, which a field can read. */
export function isMatchedCommonId(
  column: Metadata[number] | undefined,
): boolean {
  return column?.type === "common_id" && column.role === "linkage";
}

/** The name the terms give a field: an untouched one exactly as it was. */
function builtName({ name, typed }: CommonIdField): string {
  return typed === name ? name : normalizeLinkageTermsText(typed);
}

/** Every common ID field `draft` declares, in the order the terms list them. */
export function commonIdFields(
  draft: AdvancedInviteDraft,
): Array<CommonIdField> {
  const inputByOutput = new Map(
    draft.standardization.map(({ output, input }) => [output, input]),
  );
  // A field no transformation cleans reads the first column of its type.
  const firstColumn = draft.metadata.find(isMatchedCommonId)?.name ?? "";
  const declared = authoredLinkageFields(draft.metadata, draft.standardization);
  const fields = declared
    .filter(({ type }) => type === "common_id")
    .map(({ name }): CommonIdField => {
      const column = inputByOutput.get(name) ?? firstColumn;
      const entry = draft.commonIdNames?.find(
        (held) => held.column === column && held.field === name,
      );
      return { column, name, typed: entry?.typed ?? name };
    });
  const ownNames = new Set(fields.map(({ name }) => name));
  const keys = draft.keys.map(({ key }) => key);
  const otherTypes = declared
    .filter(({ type }) => type !== "common_id")
    .map(({ name }) => name);
  const taken = [
    ...(draft.importedLinkageFields ?? []).map(({ name }) => name),
    ...referencedLinkageFieldNames(keys),
  ]
    .filter((name) => !ownNames.has(name))
    .concat(otherTypes);
  const partNames = (field: string) =>
    keys
      .filter(({ elements }) =>
        elements.some(
          (element) => element.field === field && element.name === undefined,
        ),
      )
      .flatMap(({ elements }) => elements.map((element) => element.name));
  return fields.map((field) => {
    const name = builtName(field);
    const problem =
      nameProblem(name) ??
      (taken.includes(name) ||
      // The keys could not tell the two apart, whatever name is typed.
      otherTypes.includes(field.name) ||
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

/** New names for common ID fields, each by the draft's own name for it. */
export type CommonIdNames = ReadonlyMap<string, string>;

/** Each common ID field of `draft` the built terms name differently. Empty
 * while the terms cannot hold one of the names, which blocks generation, so
 * what is shown meanwhile is the draft's own names, which are all distinct. */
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

/** `draft` with its common ID fields renamed as `names` states, everywhere it
 * reads one. */
function withCommonIdsRenamed(
  draft: AdvancedInviteDraft,
  names: CommonIdNames,
): AdvancedInviteDraft {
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
  const cleaned = new Set(draft.standardization.map(({ output }) => output));
  return {
    ...draft,
    standardization: [
      ...draft.standardization.map((transformation) => ({
        ...transformation,
        output: renamed(transformation.output),
      })),
      // Without a transformation, a field is always named for its type.
      ...commonIdFields(draft)
        .filter(({ name }) => names.has(name) && !cleaned.has(name))
        .map(({ name, column }) => ({ output: renamed(name), input: column })),
    ],
    keys: draft.keys.map((entry) => ({ ...entry, key: renamedKey(entry.key) })),
    ...(draft.importedLinkageFields !== undefined && {
      importedLinkageFields: draft.importedLinkageFields.map((field) => ({
        ...field,
        name: renamed(field.name),
      })),
    }),
  };
}

/** `draft` as its terms are built from it: each common ID field under the name
 * typed for it, and no typed name left to apply. */
export function draftUnderBuiltNames(
  draft: AdvancedInviteDraft,
): AdvancedInviteDraft {
  const names = commonIdNames(draft);
  if (names.size === 0) return draft;
  const { commonIdNames: _typed, ...renamed } = withCommonIdsRenamed(
    draft,
    names,
  );
  return renamed;
}

/**
 * `draft` with another name of its own for each common ID field whose name a
 * column of `metadata` declares a field of another type under: a document can
 * name a common ID `ssn`, and with a column then typed as an SSN, the keys
 * could not tell the two fields apart. The name shown and built stays.
 */
export function draftWithDistinctCommonIds(
  draft: AdvancedInviteDraft,
  metadata: Metadata,
): AdvancedInviteDraft {
  const otherTypes = authoredLinkageFields(metadata)
    .filter(({ type }) => type !== "common_id")
    .map(({ name }) => name);
  const clashing = commonIdFields(draft).filter(({ name }) =>
    otherTypes.includes(name),
  );
  if (clashing.length === 0) return draft;
  const used = new Set([
    ...(draft.importedLinkageFields ?? []).map(({ name }) => name),
    ...draft.keys.flatMap(({ key }) =>
      key.elements.flatMap(({ name, field }) => [name ?? field, field]),
    ),
  ]);
  const names = new Map(
    clashing.map(({ name }) => {
      let own = `common_id_${name}`;
      while (used.has(own)) own += "_";
      return [name, own];
    }),
  );
  return {
    ...withCommonIdsRenamed(draft, names),
    commonIdNames: [
      ...(draft.commonIdNames ?? []).filter(({ field }) => !names.has(field)),
      ...clashing.map(({ column, name, typed }) => ({
        column,
        field: names.get(name) ?? name,
        typed,
      })),
    ],
  };
}
