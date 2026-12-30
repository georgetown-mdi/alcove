import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  snakeizeKeyForDisplay,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import { takeInjectedAuth } from "@alcove/party-files/configAsWritten";
import {
  describeConfigSchemaError,
  type SchemaIssue,
} from "@alcove/party-files/configDocument";
import {
  configFileLabel,
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
  writeConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";

import { parseSensitiveYaml } from "../sensitiveFile";

/**
 * The fields {@link persistTermsUpdate} writes. `expectedPartnerDeduplicate`
 * is `"unchanged"` where the configuration's record is left as it stands.
 */
export interface TermsUpdateWrite {
  linkageTerms: LinkageTerms;
  expectedPartnerDeduplicate: boolean | "unchanged";
}

/**
 * Replace `linkage_terms` in an existing `alcove.yaml` and refresh the record
 * that follows from it -- `expected_partner_deduplicate` -- in one write, so
 * the record does not state a commitment the new terms do not back. Every
 * other key, the connection block included, keeps its values and its key
 * order, as {@link editConfigInPlace} keeps them.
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
  const loadError = termsUpdateLoadError(configPath, serialized);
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
  const loadError = termsUpdateLoadError(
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

function termsUpdateDocument(
  configPath: string,
  write: TermsUpdateWrite,
): string {
  return editConfigInPlace(
    configPath,
    (doc) => {
      normalizeKeyPathSpelling(configPath, doc, [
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
    },
    {
      writes:
        write.expectedPartnerDeduplicate === "unchanged"
          ? [["linkage_terms"]]
          : [["linkage_terms"], ["expected_partner_deduplicate"]],
      write: false,
    },
  );
}

function termsUpdateLoadError(configPath: string, serialized: string): unknown {
  try {
    const document = parseSensitiveYaml(
      serialized,
      configFileLabel(configPath),
    );
    takeInjectedAuth(document);
    parseExchangeSpec(document);
    return undefined;
  } catch (err) {
    return err;
  }
}
