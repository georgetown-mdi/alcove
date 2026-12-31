// The next step the CLI states beneath a refusal over a difference in the
// linkage terms (@alcove/exchange's `termsDifferenceRefusedBy`), by the kind of run: a run from a configuration and key file, which settles
// terms through `alcove terms update` and `alcove terms apply`; an online
// invite or accept, which writes its configuration and key file only once the
// terms are agreed on, so a fresh invitation sets it up again; or a quick
// exchange, whose terms each party infers from its own input file.

import { CONTACT_AND_LOCATION_FIELD_TYPES } from "@alcove/standardization/builtInLinkageTerms";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { partnerTermsUpdateCommands } from "@alcove/failure-causes/partnerCommands";
import { TERMS_DIFFER_PLAN } from "@alcove/failure-causes/termsDifference";
import {
  termsDifferenceLocalKeys,
  termsDifferenceRefusedBy,
  termsRefusalUnsentColumns,
} from "@alcove/exchange/protocolSetup";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import {
  markOwnValues,
  messageWithOperatorText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownPath } from "@alcove/party-files/commandLine";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PreparedExchange } from "@alcove/exchange/exchange";

import { partnerCommandBlock } from "./partnerCommandLines";
import type { TermsStanding } from "./termsStanding";
import {
  columnListLines,
  proposedColumnsPath,
  sendColumnsEdit,
  unsentListedColumns,
  type RunConfiguration,
  type WriteOwnerOnly,
} from "./unsentColumns";

/**
 * The kind of run a terms refusal ended: `configured` for a run from a
 * configuration and key file (`alcove exchange`), `online-invitation` for an
 * online `alcove invite` or `alcove accept`, and `quick-exchange` for a run
 * with no shared secret.
 */
export type TermsRefusalRun =
  "configured" | "online-invitation" | "quick-exchange";

/** The plan both parties read, then how a party with a configuration has its
 * partner apply its terms. How it applies the partner's follows, last, so that
 * a command there ends the step. */
export const CONFIGURED_TERMS_PLAN =
  `${TERMS_DIFFER_PLAN} To have your partner apply yours, make a terms ` +
  "update with alcove terms update and send it to them.";

/**
 * The next step for each run, the same whichever party refused: the plan both
 * parties read, then how this run's party does its part of it.
 *
 * @internal exported for testing
 */
export const TERMS_REFUSAL_NEXT_STEPS: {
  readonly [R in TermsRefusalRun]: string;
} = {
  configured:
    `${CONFIGURED_TERMS_PLAN} To apply theirs, ask them to make one, then ` +
    "apply it with alcove terms apply. " +
    partnerCommandBlock(partnerTermsUpdateCommands()),
  "online-invitation":
    `${TERMS_DIFFER_PLAN} Set the exchange up again from a fresh invitation: ` +
    "one of you runs alcove invite, and the other applies those terms with " +
    "alcove accept.",
  "quick-exchange":
    `${TERMS_DIFFER_PLAN} A quick exchange takes its terms from each party's ` +
    "input file and --linkage-strategy, so you both pass the same " +
    "--linkage-strategy. A phone, email, street number, ZIP, state, or " +
    "county column in only one of the two files makes the terms differ: the " +
    "party whose file has it removes that column. If you run different " +
    "versions of Alcove, update both. Or agree on the terms through an " +
    "invitation (alcove invite, then alcove accept).",
};

const TERMS_REFUSAL_RUN = annotationKey<TermsRefusalRun>("terms refusal run");

/**
 * Record on `err` the kind of run it ended, so the command boundary that
 * renders a terms refusal states the next step for that run. Any error that
 * is not a terms refusal is returned unchanged.
 */
export function markTermsRefusalRun<E>(err: E, run: TermsRefusalRun): E {
  if (
    typeof err === "object" &&
    err !== null &&
    termsDifferenceRefusedBy(err) !== undefined
  )
    annotate(err, TERMS_REFUSAL_RUN, run);
  return err;
}

const QUICK_EXCHANGE_CONTACT_COLUMNS = annotationKey<string>(
  "quick exchange contact columns",
);

/** The types whose column the line names: the contact and location types, and
 * the street number, state and county the built-in keys also match on beside
 * a name and a date of birth. */
const NAMED_COLUMN_TYPES = [
  ...CONTACT_AND_LOCATION_FIELD_TYPES,
  "street_number",
  "state",
  "county",
] as const;

type ContactType = (typeof NAMED_COLUMN_TYPES)[number];

/** What each contact or location type is called in the line naming a column. */
const CONTACT_TYPE_LABELS: { readonly [T in ContactType]: string } = {
  phone_number: "phone number",
  email_address: "email address",
  zip_code: "ZIP code",
  street_number: "street number",
  state: "state",
  county: "county",
};

const isContactType = (type: string): type is ContactType =>
  (NAMED_COLUMN_TYPES as ReadonlyArray<string>).includes(type);

/**
 * The line naming this party's own phone, email, street number, ZIP, state and
 * county columns that the keys named `differingKeys` of its quick-exchange
 * terms match on, each header escaped for display, or `undefined` where those
 * keys match on none. Only the column each such field is bound to is named: a
 * second column of the same type is held back, not matched on. A column a key
 * that does not differ also reads is left out, as removing it would lose
 * those keys too.
 *
 * @internal exported for testing
 */
export function quickExchangeContactColumnsLine(
  metadata: Metadata,
  terms: LinkageTerms,
  differingKeys: ReadonlyArray<string>,
): string | undefined {
  const named = new Set(differingKeys);
  const differing: LinkageTerms = {
    ...terms,
    linkageKeys: terms.linkageKeys.filter((key) => named.has(key.name)),
  };
  const shared: LinkageTerms = {
    ...terms,
    linkageKeys: terms.linkageKeys.filter((key) => !named.has(key.name)),
  };
  const sharedColumns = new Set(
    matchedFieldColumns(metadata, shared, undefined).values(),
  );
  const contactTypeOf = new Map(
    terms.linkageFields.flatMap((field) =>
      isContactType(field.type) ? [[field.name, field.type] as const] : [],
    ),
  );
  const boundTypeByColumn = new Map<string, ContactType>();
  for (const [field, column] of matchedFieldColumns(
    metadata,
    differing,
    undefined,
  )) {
    const type = contactTypeOf.get(field);
    if (type !== undefined && !sharedColumns.has(column))
      boundTypeByColumn.set(column, type);
  }
  const columns = metadata.flatMap((column) => {
    const type = boundTypeByColumn.get(column.name);
    return type === undefined
      ? []
      : [
          `"${redactAndSanitizeForDisplay(column.name)}" ` +
            `(${CONTACT_TYPE_LABELS[type]})`,
        ];
  });
  if (columns.length === 0) return undefined;
  const one = columns.length === 1;
  const list = one
    ? columns[0]
    : `${columns.slice(0, -1).join(", ")} and ${columns.at(-1)}`;
  return (
    `Your file's ${one ? "column" : "columns"} ${list} ` +
    `${one ? "is" : "are"} matched on. Where your partner's file has no ` +
    `such column, remove ${one ? "it" : "that column"} from your file and ` +
    "run again, or agree on the terms through an invitation (alcove invite, " +
    "then alcove accept)."
  );
}

/**
 * Record on `err`, a quick exchange's failure, the line naming this party's
 * own phone, email, street number, ZIP, state and county columns
 * ({@link quickExchangeContactColumnsLine}), stated beneath a terms refusal
 * whose differing keys include one over such a column
 * (`termsDifferenceLocalKeys`). Any other error is returned unchanged.
 */
export function markQuickExchangeContactColumns<E>(
  err: E,
  metadata: Metadata,
  terms: LinkageTerms,
): E {
  if (
    typeof err !== "object" ||
    err === null ||
    termsDifferenceRefusedBy(err) === undefined
  )
    return err;
  const differingKeys = termsDifferenceLocalKeys(err);
  if (differingKeys === undefined) return err;
  const line = quickExchangeContactColumnsLine(metadata, terms, differingKeys);
  if (line !== undefined) annotate(err, QUICK_EXCHANGE_CONTACT_COLUMNS, line);
  return err;
}

/** The configuration a run read, undefined where it states no terms, and how
 * its terms stand, undefined where the run cannot tell. */
export interface UnsentColumnsContext {
  configuration: RunConfiguration | undefined;
  standing: TermsStanding | undefined;
}

/** `text` holds no text the partner chose, and marks this party's paths;
 * `lines` are the ones it has the operator add there, where no file holds them,
 * `columns` the lines naming the columns, and `settlesAll` whether the step
 * settles everything the partner refused. */
interface UnsentColumnsStep {
  text: MessageWithOperatorText;
  lines: MessageWithOperatorText | undefined;
  columns: string;
  settlesAll: boolean;
}

const UNSENT_COLUMNS_STEP = annotationKey<UnsentColumnsStep>(
  "unsent columns asked for",
);

/**
 * Record on `err`, a configured run's failure, the step for the columns the
 * partner's refusal asks for (`termsRefusalUnsentColumns`) that its configuration
 * lists as sent and its metadata does not send: the edit that sends them, or
 * asking the partner to go on without them, and that the partner starts again
 * either way. A run whose `standing` is `first-run` adds that an invitation
 * that runs once has to be replaced. A column the configuration does not list
 * is a change to agree on, which the general step covers. Any other error, and
 * one of a run whose configuration states no terms, is returned unchanged.
 */
export function markUnsentColumnsAskedFor<E>(
  err: E,
  { configuration, standing }: UnsentColumnsContext,
  {
    metadata,
    rawRows,
    foundColumns,
    undeclaredColumns = [],
  }: Pick<
    PreparedExchange,
    "metadata" | "rawRows" | "foundColumns" | "undeclaredColumns"
  >,
  writeOwnerOnly: WriteOwnerOnly,
): E {
  const refused = termsRefusalUnsentColumns(err);
  if (
    typeof err !== "object" ||
    err === null ||
    refused === undefined ||
    configuration === undefined
  )
    return err;
  const names = unsentListedColumns(configuration, metadata, refused.columns);
  if (names.length === 0) return err;
  const one = names.length === 1;
  const pronoun = one ? "it" : "them";
  const [firstRow] = rawRows;
  const notInFile =
    firstRow !== undefined &&
    names.some((name) => !Object.hasOwn(firstRow, name));
  const { edit, lines } = sendColumnsEdit(
    names,
    {
      metadata,
      standardization: foundColumns?.standardization,
      undeclaredColumns,
    },
    configuration,
    writeOwnerOnly,
  );
  const text = [
    `Your partner asked for ${one ? "a column" : "columns"} that your ` +
      "configuration does not send.",
    `If you agreed to send ${pronoun}, ${edit}.` +
      (notInFile ? ` Your input file must have ${pronoun} too.` : "") +
      ` If you decided not to send ${pronoun}, ask your partner to go on ` +
      `without ${pronoun}. Either way, ask your partner to start their ` +
      "side again, then run the exchange again." +
      (standing === "first-run"
        ? " An invitation made in the web app for a single exchange " +
          "cannot run again: ask for a new one and accept it."
        : ""),
  ].join("\n");
  annotate(err, UNSENT_COLUMNS_STEP, {
    text: markOwnValues(text, [
      shownPath(configuration.path),
      shownPath(proposedColumnsPath(configuration.path)),
    ]),
    lines,
    columns: [
      `The ${one ? "column" : "columns"}:`,
      ...columnListLines(names).map((line) => `  ${line}`),
    ].join("\n"),
    settlesAll:
      refused.onlyDifference &&
      !refused.sendsUnaskedColumns &&
      names.length === refused.columns.length,
  });
  return err;
}

/**
 * The next step beneath `err` when it is a refusal over a difference in the
 * linkage terms, else `undefined`. A refusal no run recorded itself on is
 * taken as a configured run's. A quick exchange's step is followed by the
 * line {@link markQuickExchangeContactColumns} recorded, where it did. The
 * step {@link markUnsentColumnsAskedFor} recorded comes first, and alone where
 * it settles everything the partner refused. The names it lists follow every
 * instruction, and the lines to add come last: the console cuts a long step at
 * its end, and the partner chose the names' length. The names are not marked as
 * this party's own.
 */
export function termsRefusalNextStep(
  err: unknown,
): MessageWithOperatorText | undefined {
  if (termsDifferenceRefusedBy(err) === undefined) return undefined;
  const run = annotationOf(err, TERMS_REFUSAL_RUN) ?? "configured";
  const step = TERMS_REFUSAL_NEXT_STEPS[run];
  const unsent = annotationOf(err, UNSENT_COLUMNS_STEP);
  if (unsent !== undefined)
    return messageWithOperatorText`${unsent.text}\n${
      unsent.settlesAll ? "" : `${step}\n`
    }${unsent.columns}${unsent.lines === undefined ? "" : "\n"}${
      unsent.lines ?? ""
    }`;
  const columns =
    run === "quick-exchange"
      ? annotationOf(err, QUICK_EXCHANGE_CONTACT_COLUMNS)
      : undefined;
  return messageWithOperatorText`${
    columns === undefined ? step : `${step}\n${columns}`
  }`;
}
