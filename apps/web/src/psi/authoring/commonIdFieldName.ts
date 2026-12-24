import {
  NAME_SHAPE_PATTERN,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";

import { normalizeLinkageTermsText } from "../linkageTermsText";

import {
  draftKeysAreBuiltIn,
  recommendedCleaningForType,
} from "./advancedInviteDraft";

import type {
  LinkageKey,
  LinkageKeyElement,
} from "@alcove/linkage-terms/linkageTermsSchema";

import type { AdvancedInviteDraft } from "./advancedInviteTypes";

/**
 * The name of each common ID field the inviter's columns declare: what the
 * column grid shows, whether the terms schema takes it, and the rename.
 */

/** One common ID field of the draft, as the column grid edits its name. */
export interface CommonIdField {
  /** The column the field reads. */
  column: string;
  /** The name in effect, which the terms state. */
  name: string;
  /** What the name control shows: {@link name}, or the refused text. */
  typed: string;
  /** Why the terms cannot hold {@link typed}; absent where they can. */
  problem?: string;
}

/** Every common ID field `draft` declares, in the order the terms list them. */
export function commonIdFields(
  draft: AdvancedInviteDraft,
): Array<CommonIdField> {
  const inputByOutput = new Map(
    draft.standardization.map(({ output, input }) => [output, input]),
  );
  // A field no transformation cleans reads the first column of its type.
  const firstColumn = draft.metadata.find(
    ({ type, role }) => type === "common_id" && role === "linkage",
  )?.name;
  return authoredLinkageFields(draft.metadata, draft.standardization)
    .filter(({ type }) => type === "common_id")
    .flatMap(({ name }) => {
      const column = inputByOutput.get(name) ?? firstColumn;
      if (column === undefined) return [];
      const refused = draft.refusedFieldNames?.get(name);
      const refusedProblem =
        refused === undefined
          ? undefined
          : fieldNameProblem(draft, name, normalizeLinkageTermsText(refused));
      if (refused !== undefined && refusedProblem !== undefined)
        return [{ column, name, typed: refused, problem: refusedProblem }];
      const problem = fieldNameProblem(draft, name, name);
      return [
        {
          column,
          name,
          typed: name,
          ...(problem !== undefined && { problem }),
        },
      ];
    });
}

/**
 * `draft` with its common ID field `name` renamed to `typed`, in the keys and
 * the cleaning that read the field too. Text the terms schema refuses is held
 * in {@link AdvancedInviteDraft.refusedFieldNames}, which blocks generation,
 * and the field keeps its name.
 */
export function draftWithCommonIdName(
  draft: AdvancedInviteDraft,
  name: string,
  typed: string,
): AdvancedInviteDraft {
  const refused = new Map(draft.refusedFieldNames);
  refused.set(name, typed);
  return withRefusedNamesRetried({ ...draft, refusedFieldNames: refused });
}

/**
 * `draft` with each refused name applied that the schema has since come to
 * take, such as one whose other holder was renamed, and those of fields the
 * draft no longer declares dropped.
 */
export function withRefusedNamesRetried(
  draft: AdvancedInviteDraft,
): AdvancedInviteDraft {
  if (draft.refusedFieldNames === undefined) return draft;
  const declared = new Set(commonIdFields(draft).map(({ name }) => name));
  for (const [name, typed] of draft.refusedFieldNames) {
    const next = normalizeLinkageTermsText(typed);
    const applies =
      declared.has(name) && fieldNameProblem(draft, name, next) === undefined;
    if (declared.has(name) && !applies) continue;
    const { refusedFieldNames, ...rest } = draft;
    const left = new Map(refusedFieldNames);
    left.delete(name);
    const settled = left.size > 0 ? { ...rest, refusedFieldNames: left } : rest;
    return withRefusedNamesRetried(
      applies ? withFieldRenamed(settled, name, next) : settled,
    );
  }
  return draft;
}

/** The identifier a key's swap names `element` by. */
function elementId(element: LinkageKeyElement): string {
  return element.name ?? element.field;
}

/** `key` reading the field `from` under the name `to`. */
function keyWithFieldRenamed(
  key: LinkageKey,
  from: string,
  to: string,
): LinkageKey {
  const idMoves = key.elements.some(
    ({ field, name }) => field === from && name === undefined,
  );
  const renamed = (id: string) => (idMoves && id === from ? to : id);
  return {
    ...key,
    elements: key.elements.map((element) =>
      element.field === from ? { ...element, field: to } : element,
    ),
    ...(key.swap !== undefined && {
      swap: [renamed(key.swap[0]), renamed(key.swap[1])],
    }),
  };
}

/**
 * `draft` with the common ID field `from` named `to`. Another field can come
 * to hold the same name after a column edit, so only what a common ID column
 * feeds is renamed, and the built-in keys, none of which reads a common ID,
 * keep the fields they read.
 */
function withFieldRenamed(
  draft: AdvancedInviteDraft,
  from: string,
  to: string,
): AdvancedInviteDraft {
  if (from === to) return draft;
  const column = commonIdFields(draft).find(
    ({ name }) => name === from,
  )?.column;
  if (column === undefined) return draft;
  const commonIdColumns = new Set(
    draft.metadata
      .filter(({ type }) => type === "common_id")
      .map(({ name }) => name),
  );
  const cleansField = ({
    output,
    input,
  }: AdvancedInviteDraft["standardization"][number]) =>
    output === from && commonIdColumns.has(input);
  return {
    ...draft,
    standardization: draft.standardization.some(cleansField)
      ? draft.standardization.map((transformation) =>
          cleansField(transformation)
            ? { ...transformation, output: to }
            : transformation,
        )
      : [
          ...draft.standardization,
          {
            output: to,
            input: column,
            ...recommendedCleaningForType(
              draft.metadata,
              draft.identity,
              "common_id",
            ),
          },
        ],
    keys: draft.keys.map((entry) =>
      !entry.key.elements.some(({ field }) => field === from) ||
      draftKeysAreBuiltIn({ ...draft, keys: [entry] })
        ? entry
        : { ...entry, key: keyWithFieldRenamed(entry.key, from, to) },
    ),
    ...(draft.importedLinkageFields !== undefined && {
      importedLinkageFields: draft.importedLinkageFields.map((field) =>
        field.name === from && field.type === "common_id"
          ? { ...field, name: to }
          : field,
      ),
    }),
  };
}

/**
 * Why the terms schema refuses the draft's field `current` under the name
 * `next`, or undefined where it takes it. The schema's own answer over terms
 * holding that field, the draft's other field names, and the element
 * identifiers of each key that reads the field without an alias.
 */
function fieldNameProblem(
  draft: AdvancedInviteDraft,
  current: string,
  next: string,
): string | undefined {
  const declared = authoredLinkageFields(
    draft.metadata,
    draft.standardization,
  ).map(({ name }) => name);
  const others = new Set([
    ...declared.filter((_, at) => at !== declared.indexOf(current)),
    ...[
      ...(draft.importedLinkageFields ?? []).map(({ name }) => name),
      ...draft.keys.flatMap(({ key }) =>
        key.elements.map(({ field }) => field),
      ),
    ].filter((name) => name !== current),
  ]);
  const keys = draft.keys
    .filter(({ key }) =>
      key.elements.some(
        ({ field, name }) => field === current && name === undefined,
      ),
    )
    .map(({ key }) => [
      { field: next },
      ...[...new Set(key.elements.map(elementId))]
        .filter((id) => id !== current)
        .map((id) => ({ field: next, name: id })),
    ]);
  const parsed = safeParseLinkageTerms({
    ...getDefaultLinkageTerms("probe"),
    linkageFields: [next, ...others].map((name) => ({
      name,
      type: "common_id",
    })),
    linkageKeys: (keys.length > 0 ? keys : [[{ field: next }]]).map(
      (elements, at) => ({ name: String(at), elements }),
    ),
  });
  if (parsed.success) return undefined;
  if (next === "") return "Enter a Common ID name.";
  const { issues } = parsed.error;
  if (!NAME_SHAPE_PATTERN.test(next))
    return "A Common ID name cannot contain control or text-direction characters.";
  const refusedAt = (list: string) =>
    issues.some(({ code, path }) => code === "custom" && path.join() === list);
  if (refusedAt("linkageFields"))
    return "Another field already has this Common ID name. Enter a different one.";
  if (refusedAt("linkageKeys"))
    return (
      "Another part of a linkage key already has this Common ID name. Enter " +
      "a different one."
    );
  return "This Common ID name cannot be used. Enter a different one.";
}
