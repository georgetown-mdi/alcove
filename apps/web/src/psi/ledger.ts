/**
 * The disclosure ledger's rows: what a run discloses, built from the editor
 * ahead of the run and from the outputs after it. The producer marks the rows
 * the narrow viewport's condensed share bar keeps, so a relabel cannot silently
 * drop one from that trust surface.
 */

import { RESULTS_DIRECTION_LABELS } from "@alcove/consent/termsSettingLabels";
import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { formatCount } from "@alcove/failure-causes/formatCount";

import { isolatedColumnName } from "@components/ColumnName";

import { transportLedgerLabel } from "./transportChooser";

import { directionForOutput } from "./authoring/advancedInviteTypes";
import { enabledKeys } from "./inviterEditor";

import { dateTimeLabel, lifetimeLabel } from "./formatting";
import type { InviterEditor } from "./inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { OutputDirection } from "./authoring/advancedInviteTypes";

import type { RunOutputs } from "./runOutputs";

import type { Transport, TransportRunMode } from "./transportChooser";

/** One disclosure-ledger row: `value` renders in the data voice, `muted`
 * renders in the empty-state voice ("None", "Nothing"), neither renders the
 * em-dash placeholder. `shareBar` marks the row as one of the headline
 * disclosure facts the narrow viewport's condensed "What you will share" bar
 * keeps -- declared here by the producer, so a relabel can never silently
 * drop a row from that trust surface. */
interface InviterLedgerRow {
  label: string;
  reference?: string;
  value?: string | ReadonlyArray<string>;
  muted?: string;
  shareBar?: boolean;
}

/** What a completed exchange settled, folded into the ledger: the invitation
 * is consumed (its expiry no longer means anything), and the receive row can
 * state what actually arrived -- the matched-row count, the size of the overlap a
 * count-only exchange reported, or that the agreed terms withheld the result table
 * from this party. Discriminated on the same `kind` the run's outputs hold
 * ({@link RunOutputs}), so the three outcomes cannot be read as one another and a
 * ledger that stops handling one is a compile error. */
export type LedgerOutcome =
  | { kind: "matched"; matchedRecordCount?: number }
  | { kind: "withheld" }
  | {
      kind: "counted";
      intersectionCount: number;
      /** Whether the count arrived as the PARTNER's report rather than a figure
       * this party computed, taken from {@link RunOutputs} so the ledger states
       * the count with the one fact that qualifies it. */
      countReportedByPartner: boolean;
    };

/** Fold a completed run's outputs into the ledger outcome, dropping the download
 * URLs the ledger has no use for. Shared by both seats so neither maps the
 * outcome its own way. */
export function ledgerOutcomeOf(outputs: RunOutputs): LedgerOutcome {
  switch (outputs.kind) {
    case "matched":
      return {
        kind: "matched",
        matchedRecordCount: outputs.matchedRecordCount,
      };
    case "withheld":
      return { kind: "withheld" };
    case "counted":
      return {
        kind: "counted",
        intersectionCount: outputs.intersectionCount,
        countReportedByPartner: outputs.countReportedByPartner,
      };
  }
}

/** The clause both count-only receive rows close with, the forward-looking one
 * and the settled one, so what the row promises and what it reports cannot
 * drift apart. */
const COUNT_ONLY_NO_TABLE = "no matched rows and no shared columns";

/**
 * The receive row's value for a count-only exchange, shared by both seats'
 * ledgers. States the size of the overlap only, with no matched rows or
 * shared columns. When the count arrived as the partner's report rather than
 * a figure this party computed, the value closes with a provenance clause
 * naming that; the seat that computed its own count takes the sentence
 * unchanged.
 */
function countOnlyLedgerValue(
  intersectionCount: number,
  countReportedByPartner: boolean,
): string {
  const records = intersectionCount === 1 ? "record" : "records";
  return (
    `${formatCount(intersectionCount)} ${records} in ` +
    `common - the size of the overlap only, ${COUNT_ONLY_NO_TABLE}` +
    (countReportedByPartner ? "; reported by your partner" : "")
  );
}

/**
 * The receive row's value BEFORE a count-only run, shared by both seats: a
 * count-only exchange produces the overlap size for whoever the terms give it
 * to and nothing else, so the row states that rather than promising the matched
 * rows and shared columns no such run produces for anyone. Same vocabulary as
 * the settled count-only row ({@link countOnlyLedgerValue}), minus a figure
 * neither party has yet.
 */
export const COUNT_ONLY_RECEIVE_ROW_VALUE = `How many records you have in common - ${COUNT_ONLY_NO_TABLE}`;

/** The send row's value, shared by both seats, when the partner receives no
 * matched results: no column leaves this machine, and the row numbers matching
 * may send count as matching (docs/spec/PROTOCOL.md). */
export const NOTHING_SENT_BUT_MATCHING = "Nothing - matching only";

/** The send row's value, shared by both seats, when the partner receives the
 * matched results: this party's row numbers for matched records, which the
 * partner's result names, then the columns it sends, each isolated as its
 * column-name surfaces show it. */
export function matchedSendValue(columns: ReadonlyArray<string>): string {
  return columns.length > 0
    ? `Matched row numbers + ${columns.map((name) => isolatedColumnName(name)).join(", ")}`
    : "Matched row numbers only";
}

/** The receive row's value when the terms send the count to the partner alone. */
export const ONLY_PARTNER_RECEIVES_COUNT =
  "Nothing - only your partner receives the count";

/** The receive row's value when the terms send the matched results to the
 * partner alone. */
export const ONLY_PARTNER_RECEIVES_RESULTS =
  "Nothing - only your partner receives the matched results";

/**
 * The receive row's value for a matched run whose row count never reached this
 * browser -- the console holds the result file and counts none of its rows.
 * The row names what arrived and where the count is, rather than displaying
 * the zero a missing figure would otherwise default to. `matchedRowsSuffix` is
 * the caller's, as in {@link settledReceiveValue}.
 */
function uncountedMatchedValue(matchedRowsSuffix: string): string {
  return (
    `Matched rows${matchedRowsSuffix} - row count not available; ` +
    "download the result to count them"
  );
}

/**
 * The settled receive row's value for whichever outcome the run produced, shared by
 * both seats so the three readings stay one set of words. `matchedRowsSuffix` is the
 * only seat-specific part -- what rode along with the matched rows, which the inviter
 * states generically and the acceptor names from the invitation.
 */
export function settledReceiveValue(
  outcome: LedgerOutcome,
  matchedRowsSuffix: string,
): string {
  switch (outcome.kind) {
    case "counted":
      return countOnlyLedgerValue(
        outcome.intersectionCount,
        outcome.countReportedByPartner,
      );
    case "withheld":
      return "No result table - withheld by the agreed terms";
    case "matched":
      return outcome.matchedRecordCount === undefined
        ? uncountedMatchedValue(matchedRowsSuffix)
        : `${formatCount(outcome.matchedRecordCount)} matched ` +
            `${outcome.matchedRecordCount === 1 ? "row" : "rows"}${matchedRowsSuffix}`;
  }
}

/** The terms the inviter's ledger states, whichever source they come from. */
interface InviterLedgerTerms {
  sent: ReadonlyArray<string>;
  keyNames: ReadonlyArray<string>;
  countOnly: boolean;
  outputDirection: OutputDirection;
  agreementReference: string | undefined;
}

function ledgerTermsOfDraft(editor: InviterEditor): InviterLedgerTerms {
  return {
    sent: disclosedColumnNames(editor.draft.metadata),
    keyNames: enabledKeys(editor.draft).map((key) => key.name),
    countOnly: editor.draft.algorithm === "psi-c",
    outputDirection: editor.draft.outputDirection,
    agreementReference: editor.draft.legalAgreement?.reference,
  };
}

function ledgerTermsOfStatedTerms(terms: LinkageTerms): InviterLedgerTerms {
  return {
    sent: (terms.payload?.send ?? []).map((column) => column.name),
    keyNames: terms.linkageKeys.map((key) => key.name),
    countOnly: terms.algorithm === "psi-c",
    outputDirection: directionForOutput(terms.output),
    agreementReference: terms.legalAgreement?.reference,
  };
}

/**
 * The disclosure ledger for the spine, filling in as the exchange takes shape:
 * before a file is read every value is the em-dash placeholder; once a session
 * exists the send list, matched-on keys, expiry, and result direction are read
 * live from the draft, or from `statedTerms` where given: the terms an
 * invitation minted over a kept `alcove.yaml` states, or those of an opened
 * one the steps left unchanged. Once minted, `expires` replaces the relative
 * lifetime phrase; once complete, `outcome` replaces the forward-looking rows.
 * `transport` is the one the chooser shows as selected, the build's default
 * until the operator picks a card, and `runMode` how this build runs it, so
 * the How it runs row matches it. `sendsInvitation` is false for a run of an
 * opened `alcove.yaml`, which makes no invitation here, so the draft's
 * lifetime does not apply.
 *
 * The send row names the operator's OWN disclosed CSV headers, so they take the
 * isolation their column-name surfaces show them with ({@link isolatedColumnName})
 * rather than the escape partner-controlled text takes.
 */
export function inviterLedgerRows(
  editor: InviterEditor | undefined,
  transport: Transport,
  runMode: TransportRunMode,
  expiresIso?: string,
  outcome?: LedgerOutcome,
  statedTerms?: LinkageTerms,
  sendsInvitation = true,
): Array<InviterLedgerRow> {
  if (editor === undefined) {
    return [
      { label: "You will send", reference: "Step 2", shareBar: true },
      { label: "You will receive", reference: "Step 2" },
      { label: "Matched on", reference: "Step 2", shareBar: true },
      ...(sendsInvitation
        ? [{ label: "Expires", reference: "Step 3", shareBar: true }]
        : []),
      { label: "Results go to", reference: "Step 2" },
      { label: "Agreement" },
      { label: "How it runs", reference: "Step 3" },
    ];
  }
  const terms =
    statedTerms === undefined
      ? ledgerTermsOfDraft(editor)
      : ledgerTermsOfStatedTerms(statedTerms);
  const { sent, keyNames: keys, countOnly, outputDirection } = terms;
  const forwardReceive: Pick<InviterLedgerRow, "value" | "muted"> =
    outputDirection === "partner"
      ? {
          muted: countOnly
            ? ONLY_PARTNER_RECEIVES_COUNT
            : ONLY_PARTNER_RECEIVES_RESULTS,
        }
      : {
          value: countOnly
            ? COUNT_ONLY_RECEIVE_ROW_VALUE
            : "Matched rows + any columns your partner sends",
        };
  const partnerReceivesMatchedResults =
    outputDirection !== "inviter" && !countOnly;
  return [
    partnerReceivesMatchedResults
      ? {
          label: "You will send",
          reference: "Step 2",
          value: matchedSendValue(sent),
          shareBar: true,
        }
      : {
          label: "You will send",
          reference: "Step 2",
          muted: NOTHING_SENT_BUT_MATCHING,
          shareBar: true,
        },
    {
      label: "You will receive",
      reference: "Step 2",
      ...(outcome === undefined
        ? forwardReceive
        : { value: settledReceiveValue(outcome, " + shared columns") }),
    },
    keys.length > 0
      ? {
          label: "Matched on",
          reference: "Step 2",
          value: keys.map((name, index) => `${index + 1}. ${name}`),
          shareBar: true,
        }
      : {
          label: "Matched on",
          reference: "Step 2",
          muted: "No keys",
          shareBar: true,
        },
    ...(sendsInvitation
      ? [
          {
            label: "Expires",
            reference: "Step 3",
            value:
              outcome !== undefined
                ? "Invitation used"
                : expiresIso !== undefined
                  ? dateTimeLabel(new Date(expiresIso))
                  : lifetimeLabel(editor.draft.lifetimeSeconds),
            shareBar: true,
          },
        ]
      : []),
    {
      label: "Results go to",
      reference: "Step 2",
      value: RESULTS_DIRECTION_LABELS[outputDirection],
    },
    terms.agreementReference !== undefined && terms.agreementReference !== ""
      ? { label: "Agreement", value: terms.agreementReference }
      : { label: "Agreement", muted: "None" },
    {
      label: "How it runs",
      reference: "Step 3",
      value: transportLedgerLabel(transport, runMode),
    },
  ];
}
