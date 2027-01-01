import type { Arguments } from "yargs";

import { LinkageStrategySchema } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
  linkageDateOfBirthColumn,
} from "@alcove/linkage-terms/metadata";
import {
  DEFAULT_LINKAGE_RULE_SET,
  linkageTermsFromRuleSet,
} from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { columnValues, inferDateFormat } from "@alcove/standardization/date";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type {
  LinkageStrategy,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { BuiltInLinkageRuleSet } from "@alcove/standardization/builtInLinkageTerms";
import type { ColumnSettings } from "@alcove/standardization/columnSettings";
import type {
  ExchangeDataSpec,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import type { CSVRows } from "@alcove/csv/packedRows";

import { preparedWhereBlankAllowedIn } from "./blankColumns";
import type { BlankColumnsAllowedIn } from "./failureRemedy";
import { singleValue } from "./util/flags";

/**
 * The exchange-data portion of a spec: linkage terms (always present once
 * resolved) plus the optional metadata and standardization. Distinct from
 * @alcove/exchange's ExchangeDataSpec, whose linkageTerms is Partial because it models the
 * not-yet-resolved input to prepareForExchange; here resolution has happened.
 */
export type ResolvedDataSpec = Omit<ExchangeSpec, "connection">;

/**
 * Apply the operator-selected linkage strategy onto CLI-authored default terms.
 * A no-op when `strategy` is undefined (the operator did not pass
 * `--linkage-strategy`, so the schema default the factory already set --
 * `cascade` -- stands) or when it already equals the terms' current value;
 * since CLI-authored default terms have `cascade`, in practice only an explicit
 * `single-pass` selection changes anything. Returns a fresh object so the
 * caller's input is not mutated. Shared by the two CLI commands that author fresh
 * terms (`invite` via {@link buildDataSpec}, `zero-setup` over its prepared
 * terms) so the selection is applied one way.
 */
export function withLinkageStrategy(
  terms: LinkageTerms,
  strategy: LinkageStrategy | undefined,
): LinkageTerms {
  if (strategy === undefined || strategy === terms.linkageStrategy)
    return terms;
  return { ...terms, linkageStrategy: strategy };
}

/**
 * Apply this party's own `deduplicate` selection onto CLI-authored default
 * terms. A no-op when the value already equals the terms' current one; since
 * CLI-authored default terms declare `false`, in practice only an explicit
 * `--deduplicate` changes anything. Returns a fresh object so the caller's
 * input is not mutated.
 *
 * Kept beside {@link withLinkageStrategy} because the two are applied together
 * over the same terms: the pair decides whether the run has a deduplicating
 * cardinality to match at all (`assertDeduplicateImplemented`), and a caller
 * applying one without the other would assert over half a selection.
 */
export function withDeduplicate(
  terms: LinkageTerms,
  deduplicate: boolean,
): LinkageTerms {
  if (deduplicate === terms.deduplicate) return terms;
  return { ...terms, deduplicate };
}

/**
 * Parse the optional `--linkage-strategy` flag to a validated
 * {@link LinkageStrategy}, or `undefined` when the operator did not select one
 * (the caller then leaves the authored terms at their `cascade` default). A
 * repeated flag is rejected by {@link singleValue} before its array value could
 * reach the enum check, and an unrecognized value is a clean {@link UsageError}
 * (exit 64), the same shape the CLI rejects other bad enum flags with (e.g.
 * `--log-level`). The rejected value is echoed verbatim like that path -- it is
 * the operator's own argument, not partner-controlled.
 */
export function parseLinkageStrategyFlag(
  argv: Arguments,
): LinkageStrategy | undefined {
  const raw = singleValue(argv, "linkage-strategy") as string | undefined;
  if (raw === undefined) return undefined;
  const parsed = LinkageStrategySchema.safeParse(raw);
  if (!parsed.success)
    throw new UsageError(
      `unrecognized linkage-strategy: ${raw}; expected cascade or single-pass`,
    );
  return parsed.data;
}

/** The input rows {@link buildDataSpec} infers a spec from. */
interface BuildDataSpecRows {
  rawRows: CSVRows;
  columns: string[];
  /** The 1-based positions this read removed control characters from
   * ({@link loadInputRows}'s own field), so the empty-name refusal below names
   * the removal. Required: an omitted list states the trailing-comma cause. */
  sanitizedColumnPositions: Array<number>;
}

/** The arguments of {@link buildDataSpec}. */
interface BuildDataSpecArgs {
  terms?: LinkageTerms;
  identity: string;
  rows?: BuildDataSpecRows;
  dateInputFormat?: string;
  linkageStrategy?: LinkageStrategy;
  ruleSet?: BuiltInLinkageRuleSet;
  listColumns?: ReadonlyArray<string>;
}

/** A {@link ResolvedDataSpec} inferred from input rows. */
export type InferredDataSpec = ResolvedDataSpec & {
  metadata: Metadata;
  standardization: Standardization;
};

/**
 * Resolve the exchange-data portion of a config.
 *
 * - With input rows: infer metadata, then either infer linkage terms (invite,
 *   `terms` undefined) or use the supplied terms (accept), and derive the default
 *   standardization over both; the spec includes all three. A linkage field the
 *   input columns cannot bind simply gets no transformation, and naming those
 *   fields to the operator belongs to the satisfiability pre-flight
 *   (`checkLinkageSatisfiability`), which runs before this.
 * - Without input rows (accept with no input file): `terms` is required and the
 *   spec is just those terms.
 *
 * `linkageStrategy`, when given, is applied ONLY to terms this function authors
 * from the defaults (the invite infer-from-input and online paths, where `terms`
 * is absent); it is the operator's `--linkage-strategy` selection. When `terms`
 * is supplied (accept derives them from the invitation, which already has the
 * agreed strategy), the selection is not applied -- the partner's choice stands.
 * Absent (or `cascade`) leaves the default strategy untouched.
 *
 * `ruleSet`, when given, is the built-in rule set the terms this function
 * authors are drawn from; it is the default set otherwise, and it is ignored
 * where `terms` are supplied, which were drawn from whatever their author drew
 * them from.
 *
 * `dateInputFormat`, when given, is the DOB date-input format the caller already
 * inferred (via `inferDateInputFormatFromSource`, from a bounded sample) and
 * short-circuits this function's own inference from `rawRows`. `init` uses it
 * because its bounded read has no full row set to scan; the invite/accept paths
 * omit it and this function infers the format from their full `rawRows`.
 *
 * `listColumns`, when given, names input columns the metadata lists, not sent,
 * where inference leaves them out ({@link metadataListingColumns}). Every name
 * must be a column of `rows`; the caller refuses one that is not.
 *
 * Given `rows`, the spec always states its metadata and standardization, and
 * the return type says so.
 */
export function buildDataSpec(
  args: BuildDataSpecArgs & { rows: BuildDataSpecRows },
): InferredDataSpec;
export function buildDataSpec(args: BuildDataSpecArgs): ResolvedDataSpec;
export function buildDataSpec(args: BuildDataSpecArgs): ResolvedDataSpec {
  const { terms, identity, rows, linkageStrategy } = args;
  const ruleSet = args.ruleSet ?? DEFAULT_LINKAGE_RULE_SET;

  if (rows === undefined) {
    if (terms === undefined)
      // Unreachable through the CLI (offline invite always has input, accept
      // always has terms); guards a direct caller against an empty spec
      // (onlineBootstrap.test.ts, "buildDataSpec: neither terms nor input rows
      // is refused rather than yielding an empty spec").
      throw new InternalConsistencyError(
        "buildDataSpec requires either terms or input rows",
      );
    return { linkageTerms: terms };
  }

  const metadata =
    args.listColumns === undefined
      ? inferMetadata(rows.columns, rows.sanitizedColumnPositions)
      : metadataListingColumns(
          inferMetadataForEveryColumn(
            rows.columns,
            rows.sanitizedColumnPositions,
          ),
          args.listColumns,
        );
  const linkageTerms =
    terms ??
    withLinkageStrategy(
      linkageTermsFromRuleSet(ruleSet, identity, metadata),
      linkageStrategy,
    );

  const dobCol = linkageDateOfBirthColumn(metadata);
  const dateInputFormat =
    args.dateInputFormat ??
    (dobCol !== undefined
      ? inferDateFormat(columnValues(rows.rawRows, dobCol.name))
      : undefined);

  const standardization = getDefaultStandardization(metadata, linkageTerms, {
    dateInputFormat,
  });
  return { linkageTerms, metadata, standardization } satisfies InferredDataSpec;
}

/**
 * `column` as a configuration lists it: one with `role: ignored` gets
 * `role: payload` and `is_payload: false`, so it is not sent, and setting
 * `is_payload: true` sends it.
 */
export function withHeldBackAsPayload(column: ColumnMetadata): ColumnMetadata {
  return column.role === "ignored"
    ? { ...column, role: "payload", isPayload: false }
    : column;
}

/**
 * The metadata {@link inferMetadata} gives, with an entry for each column
 * named in `listColumns` that inference leaves out, of its inferred type and
 * not sent ({@link withHeldBackAsPayload}). `everyColumn` is
 * {@link inferMetadataForEveryColumn} over the same header. Every other column
 * is exactly as inference has it, so the columns sent are inference's. A name
 * `everyColumn` does not hold adds nothing.
 *
 * @internal exported for testing
 */
export function metadataListingColumns(
  everyColumn: Metadata,
  listColumns: ReadonlyArray<string>,
): Metadata {
  const listed = new Set(listColumns);
  return everyColumn
    .filter(({ name, role }) => role !== "ignored" || listed.has(name))
    .map(withHeldBackAsPayload);
}

/**
 * The columns and cleaning a run from `spec` reads `rows` by
 * ({@link columnSettingsForInput}), or `undefined` where `spec` states no
 * terms, whose run infers them with its columns. The display before a run, the
 * check of its input and the run itself each take it, so that they agree.
 */
export function columnSettingsFor(
  spec: Pick<ExchangeDataSpec, "linkageTerms" | "metadata" | "standardization">,
  rows: { rawRows: CSVRows; columns: string[] },
): ColumnSettings | undefined {
  return spec.linkageTerms === undefined
    ? undefined
    : columnSettingsForInput(
        spec.linkageTerms,
        spec,
        rows.columns,
        rows.rawRows,
      );
}

/**
 * Build a {@link PreparedExchange} for an online run from a resolved spec.
 * `blankColumnsAllowedIn` is where the person allows a column the run matches
 * on to be blank ({@link preparedWhereBlankAllowedIn}).
 */
export function prepareForOnlineExchange(
  dataSpec: ResolvedDataSpec,
  identity: string,
  rows: { rawRows: CSVRows; columns: string[] },
  blankColumnsAllowedIn: BlankColumnsAllowedIn,
): PreparedExchange {
  return preparedWhereBlankAllowedIn(blankColumnsAllowedIn, () =>
    prepareForExchange(
      dataSpec as ExchangeDataSpec,
      identity,
      rows.rawRows,
      rows.columns,
      undefined,
      undefined,
      undefined,
      columnSettingsFor(dataSpec, rows),
    ),
  );
}
