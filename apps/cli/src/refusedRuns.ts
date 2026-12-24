// Terms under which every exchange is refused, found before anything is
// contacted: what `alcove exchange` refuses to start over, and what `alcove
// accept` refuses to run and warns of where it only writes its files
// (docs/CLI.md, "When an acceptance runs the exchange").

import {
  adoptedTermsRefusals,
  everyRunRefusals,
} from "@alcove/core/linkageTermsNegotiation";
import { UsageError } from "@alcove/errors/errors";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { ReviewedRefusedRuns } from "@alcove/cli-contract";
import type {
  TermsDifference,
  TermsDifferenceKind,
} from "@alcove/core/linkageTermsNegotiation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import type { ReconcileDiff } from "./config/reconcileDiffs";

/** Why every exchange an acceptance sets up is refused as things stand. */
export interface RefusedRuns {
  /** Core's reasons against the invitation's own terms, which no setting of
   * the accepting party's changes. */
  invitationReasons: string[];
  /** Each setting of the kept configuration to change to the value the
   * invitation requires. */
  settings: ReconcileDiff[];
  /** What an acceptance that runs the exchange throws, writing nothing. */
  refusal: Error;
}

const everyExchangeRefused = (
  under: "this invitation" | "its terms",
  refusals: ReadonlyArray<TermsDifference>,
) =>
  messageWithOperatorText`every exchange under ${under} would be refused: ${refusals
    .map(({ message }) => message)
    .join("; ")}.`;

/**
 * Why every run under the invitation's terms is refused: core's comparison
 * refuses them even against `requiredTerms`, this party's terms derived from
 * the partner's. `configPath` is the kept configuration, which no edit makes
 * runnable, where there is one. Undefined where a run could take the terms.
 */
export function invitationRefusedRuns(
  requiredTerms: LinkageTerms,
  partnerTerms: LinkageTerms,
  configPath: string | undefined,
): RefusedRuns | undefined {
  const refusals = adoptedTermsRefusals(requiredTerms, partnerTerms);
  if (refusals.length === 0) return undefined;
  const unchanged =
    configPath === undefined
      ? messageWithOperatorText`Nothing was written.`
      : messageWithOperatorText`No edit to the configuration at ${operatorSuppliedText(
          configPath,
        )} changes that, so nothing was changed.`;
  const message = messageWithOperatorText`${everyExchangeRefused("this invitation", refusals)} ${unchanged} Ask your partner to correct this and send a new invitation.`;
  return {
    invitationReasons: refusals.map((refusal) => refusal.message),
    settings: [],
    refusal: keepOperatorSuppliedText(new UsageError(message.text), message),
  };
}

/** The setting each refusal of a party's own terms is corrected in. */
const SETTING_TO_CORRECT: Partial<Record<TermsDifferenceKind, string>> = {
  output: "linkage_terms.output",
  "legal-agreement": "linkage_terms.legal_agreement.expiration_date",
};

/**
 * Refuse a run over the configuration at `configPath` whose own `terms` every
 * run refuses. `fromInvitation`: the run takes its key from an invitation, so
 * there may be no stored key to make a terms update under.
 *
 * @throws {UsageError} with core's reasons and the setting to correct.
 */
export function refuseOwnTermsEveryRunRefuses(
  terms: LinkageTerms,
  configPath: string,
  fromInvitation: boolean,
): void {
  const refusals = everyRunRefusals(terms);
  if (refusals.length === 0) return;
  const settings = [
    ...new Set(
      refusals.map(({ kind }) => SETTING_TO_CORRECT[kind] ?? "linkage_terms"),
    ),
  ].join(" and ");
  const remedy = fromInvitation
    ? messageWithOperatorText`Agree with your partner on a correction to ${settings}, then set the exchange up from a new invitation.`
    : messageWithOperatorText`Agree with your partner on a correction to ${settings}: one of you changes it and runs 'alcove terms update', and the other applies that with 'alcove terms apply'.`;
  const message = messageWithOperatorText`the exchange was not started from the configuration at ${operatorSuppliedText(
    configPath,
  )}: ${everyExchangeRefused("its terms", refusals)} ${remedy}`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * The warnings of an acceptance that wrote its files and ran nothing, each a
 * log line, its values escaped.
 */
export function refusedRunsWarnings(
  { invitationReasons, settings }: RefusedRuns,
  configPath: string,
): string[] {
  const shownPath = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(configPath),
  );
  return [
    ...(invitationReasons.length === 0
      ? []
      : [
          "every exchange under this invitation would be refused: " +
            `${invitationReasons.join("; ")}. Before you run 'alcove ` +
            "exchange', ask your partner to correct this and send a terms " +
            "update or a new invitation.",
        ]),
    ...(settings.length === 0
      ? []
      : [
          `the configuration at ${shownPath} and this invitation do not ` +
            "agree on who gets the result, so every exchange from this file " +
            "would be refused. Before you run 'alcove exchange', change " +
            "each setting below in the file to the value required:\n" +
            settings
              .map(
                ({ field, existing, incoming }) =>
                  `  - ${field}: existing ${existing} vs required ${incoming}`,
              )
              .join("\n"),
        ]),
  ];
}

/** `refused` as the invitation review line states it. */
export function reviewedRefusedRuns({
  invitationReasons,
  settings,
}: Pick<RefusedRuns, "invitationReasons" | "settings">): ReviewedRefusedRuns {
  return {
    reasons: [...invitationReasons],
    settings: settings.map(({ field, existing, incoming }) => ({
      setting: field,
      kept: existing,
      required: incoming,
    })),
  };
}
