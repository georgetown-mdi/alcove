import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  snakeizeKeyForDisplay,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import {
  describeConfigSchemaError,
  type SchemaIssue,
} from "@alcove/party-files/configDocument";
import {
  ANCHOR_REMEDY,
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
  refuseAnchorsWithin,
  writeConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";
import type { CleaningChange } from "@alcove/standardization/cleaningUnderTerms";

import { isMap, isNode, isScalar, isSeq } from "yaml";
import type { Document, YAMLSeq } from "yaml";

import { editedConfigLoadError } from "./editedConfigLoad";

/**
 * The fields {@link persistTermsUpdate} writes. `expectedPartnerDeduplicate`
 * is `"unchanged"` where the configuration's record is left as it stands.
 * `cleaning` is what the terms change in the `standardization` block, left out
 * where they change nothing there.
 */
export interface TermsUpdateWrite {
  linkageTerms: LinkageTerms;
  expectedPartnerDeduplicate: boolean | "unchanged";
  cleaning?: CleaningChange | undefined;
}

/**
 * Replace `linkage_terms` in an existing `alcove.yaml` and refresh what follows
 * from it -- `expected_partner_deduplicate`, and the `standardization` entries
 * that do not stay under the new terms -- in one write, so neither states
 * something the new terms do not back. Every other key and entry, the
 * connection block included, keeps its values and its key order, as
 * {@link editConfigInPlace} keeps them.
 *
 * The edited document is read back through the same schema `alcove
 * exchange` loads it with before it is written; a document that would not
 * load is refused and the file is left unchanged.
 *
 * @throws {UsageError} if the edited document would not load.
 */
export function persistTermsUpdate(
  configPath: string,
  write: TermsUpdateWrite,
): void {
  const serialized = termsUpdateDocument(configPath, write);
  const loadError = editedConfigLoadError(configPath, serialized);
  if (loadError !== undefined)
    throw configFileRefusal(
      configPath,
      "was left unchanged: with the update applied it would not load " +
        `(${describeConfigSchemaError(loadError)}).`,
    );
  writeConfigInPlace(configPath, serialized);
}

/**
 * The term of the configuration at `configPath` that {@link persistTermsUpdate}
 * would refuse `write` on, without writing anything: the top-level key, and
 * under `linkage_terms` the field of the linkage terms, of the first schema
 * issue. Undefined where the edited document loads.
 *
 * The top-level key is the operator's own or one this write sets, and the
 * field is named only from a fixed list, so no partner-chosen text is named.
 */
export function termsUpdateInvalidTerm(
  configPath: string,
  write: TermsUpdateWrite,
): string | undefined {
  const loadError = editedConfigLoadError(
    configPath,
    termsUpdateDocument(configPath, write),
  );
  if (loadError === undefined) return undefined;
  const issues =
    loadError !== null && typeof loadError === "object" && "issues" in loadError
      ? (loadError as { issues?: ReadonlyArray<SchemaIssue> }).issues
      : undefined;
  const [top, field] = (issues?.[0]?.path ?? []).map((segment) =>
    typeof segment === "string" ? snakeizeKeyForDisplay(segment) : undefined,
  );
  if (top === undefined) return "linkage_terms";
  return top === "linkage_terms" &&
    field !== undefined &&
    (NAMED_LINKAGE_TERMS_FIELDS as ReadonlyArray<string>).includes(field)
    ? `${top}.${field}`
    : top;
}

const NAMED_LINKAGE_TERMS_FIELDS = [
  "version",
  "identity",
  "date",
  "algorithm",
  "linkage_strategy",
  "output",
  "deduplicate",
  "linkage_fields",
  "linkage_keys",
  "payload",
  "legal_agreement",
] as const;

/**
 * Make `change` in the `standardization` block of `doc`, each entry found by
 * the field it names. A replaced entry keeps its place and the comment above
 * it; a removed one takes that comment with it. Where every entry is removed
 * the block goes whole, with any anchor used only inside it.
 */
function editCleaning(
  configPath: string,
  doc: Document,
  source: string,
  change: CleaningChange,
): void {
  const list = doc.get("standardization", true);
  if (!isSeq(list)) return;
  const changed = new Map(change.entries.map((entry) => [entry.field, entry]));
  const items = list.items.map((item) => {
    const entry: unknown = isNode(item) ? item.toJS(doc) : item;
    return {
      item,
      entryChange: changed.get(
        (entry as { output?: string } | null)?.output ?? "",
      ),
    };
  });
  const emptied = items.every(
    ({ entryChange }) =>
      entryChange !== undefined && entryChange.replacement === undefined,
  );
  if (emptied) {
    doc.delete("standardization");
    return;
  }
  let firstRemoved = false;
  list.items = items.flatMap(({ item, entryChange }, index) => {
    if (entryChange === undefined) return [item];
    refuseAnchorsWithin(
      configPath,
      source,
      item,
      "standardization",
      `alcove does not change it. ${ANCHOR_REMEDY}`,
    );
    if (entryChange.replacement === undefined) {
      firstRemoved ||= index === 0;
      return [];
    }
    const replacement = doc.createNode(snakeizeKeys(entryChange.replacement));
    if (isMap(item)) {
      replacement.commentBefore = item.commentBefore;
      replacement.spaceBefore = item.spaceBefore;
    }
    return [replacement];
  });
  if (firstRemoved && !list.flow) dropFirstEntryComment(doc, source, list);
}

/**
 * The yaml library holds the comment above a block list's first entry on the
 * list, with the comment on the key's line and any above a blank line, which
 * are about the block and stay.
 */
function dropFirstEntryComment(
  doc: Document,
  source: string,
  list: YAMLSeq,
): void {
  const [next] = list.items;
  // The blank line that parted the entry now first from the one removed.
  if (isNode(next)) next.spaceBefore = false;
  if (typeof list.commentBefore !== "string") return;
  const key = isMap(doc.contents)
    ? doc.contents.items.find((pair) => pair.value === list)?.key
    : undefined;
  const keyEnd = isScalar(key) ? key.range?.[1] : undefined;
  const commentOnKeyLine =
    keyEnd !== undefined &&
    source.slice(keyEnd).split("\n", 1)[0]!.includes("#");
  const lines = list.commentBefore.split("\n");
  const lastBlank = lines
    .map((line) => line === "" || line === "\r")
    .lastIndexOf(true);
  const kept = Math.max(lastBlank + 1, commentOnKeyLine ? 1 : 0);
  list.commentBefore = kept === 0 ? undefined : lines.slice(0, kept).join("\n");
}

function termsUpdateDocument(
  configPath: string,
  write: TermsUpdateWrite,
): string {
  return editConfigInPlace(
    configPath,
    (doc, source) => {
      normalizeKeyPathSpelling(configPath, doc, source, [
        "expected_partner_deduplicate",
      ]);
      doc.setIn(
        ["linkage_terms"],
        doc.createNode(snakeizeKeys(write.linkageTerms)),
      );
      if (write.expectedPartnerDeduplicate !== "unchanged")
        doc.setIn(
          ["expected_partner_deduplicate"],
          write.expectedPartnerDeduplicate,
        );
      if (write.cleaning !== undefined)
        editCleaning(configPath, doc, source, write.cleaning);
    },
    {
      writes: [
        ["linkage_terms"],
        ...(write.expectedPartnerDeduplicate === "unchanged"
          ? []
          : [["expected_partner_deduplicate"]]),
        ...(write.cleaning === undefined ? [] : [["standardization"]]),
      ],
      write: false,
    },
  );
}
