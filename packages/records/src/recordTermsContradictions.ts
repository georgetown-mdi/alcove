import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

import type { ExchangeRecord } from "./exchangeRecord.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

// What an exchange record's own fields say against the terms the same record
// holds. Every rule here is one the record's writer cannot break (`runExchange`,
// `buildExchangeRecord`): a rule it can break would report an honest party's
// record as altered. What is compared, what is left out, and why:
// docs/spec/EXCHANGE_RECORD.md ("The record's fields against its terms").

/** The fields of a record that are compared with its terms. */
export type RecordTermsField =
  | "localIdentity"
  | "partnerIdentity"
  | "legalAgreement"
  | "payloadSent"
  | "payloadReceived";

/** One thing a record's own field states otherwise than the terms it holds. */
export interface RecordTermsContradiction {
  field: RecordTermsField;
  /** What the two disagree about, in words, to follow "the". */
  subject: Displayable;
  /** What the record says and what its terms say, each value escaped and cut. */
  explanation: Displayable;
}

type PayloadColumns = ExchangeRecord["governance"]["payloadSent"];

// The columns one line names before it states only how many more there are. An
// arbitrary working value.
const COLUMNS_NAMED = 5;

// A quote inside the value is doubled, so no value can end its own quotes.
function quoted(value: string): Displayable {
  return displayText`"${sanitizeForDisplay(value.replaceAll('"', '""'))}"`;
}

function saysValue(value: string | undefined): Displayable {
  return value === undefined
    ? displayText`states none`
    : displayText`says ${quoted(value)}`;
}

function valueContradictions(
  field: RecordTermsField,
  subject: Displayable,
  recorded: string | undefined,
  inTerms: string | undefined,
): RecordTermsContradiction[] {
  if (recorded === inTerms) return [];
  return [
    {
      field,
      subject,
      explanation: displayText`The record ${saysValue(recorded)}; its terms ${
        inTerms === undefined
          ? displayText`state none`
          : displayText`say ${quoted(inTerms)}`
      }.`,
    },
  ];
}

function joined(parts: readonly Displayable[], separator: Displayable) {
  return parts.reduce(
    (left, right) => displayText`${left}${separator}${right}`,
  );
}

function namedColumns(names: readonly string[]): Displayable {
  const shown = joined(
    names.slice(0, COLUMNS_NAMED).map(quoted),
    displayText`, `,
  );
  return names.length > COLUMNS_NAMED
    ? displayText`${shown} and ${names.length - COLUMNS_NAMED} more`
    : shown;
}

function describes(
  description: string | undefined,
  verb: { gives: Displayable; describes: Displayable },
): Displayable {
  return description === undefined
    ? displayText`${verb.gives} no description`
    : displayText`${verb.describes} it as ${quoted(description)}`;
}

/**
 * The contradiction between a list of columns the record states and the one
 * its terms give, as sets of names: the terms' order is not the order sent.
 *
 * @param termsColumns the columns the terms say move in this direction.
 * @param dictionary the list the writer took each column's description from.
 */
function columnContradictions(
  field: "payloadSent" | "payloadReceived",
  subject: Displayable,
  recorded: PayloadColumns,
  termsColumns: PayloadColumns,
  dictionary: PayloadColumns,
): RecordTermsContradiction[] {
  const recordedNames = new Set(recorded.map(({ name }) => name));
  const termsNames = new Set(termsColumns.map(({ name }) => name));
  const onlyInRecord = [...recordedNames].filter((n) => !termsNames.has(n));
  const onlyInTerms = [...termsNames].filter((n) => !recordedNames.has(n));
  const descriptions = new Map(
    dictionary.map(({ name, description }) => [name, description]),
  );
  const describedOtherwise = recorded.filter(
    ({ name, description }) =>
      termsNames.has(name) && descriptions.get(name) !== description,
  );

  const sentences: Displayable[] = [];
  if (onlyInRecord.length > 0)
    sentences.push(
      displayText`The record lists ${namedColumns(onlyInRecord)}, which its terms do not.`,
    );
  if (onlyInTerms.length > 0)
    sentences.push(
      displayText`Its terms list ${namedColumns(onlyInTerms)}, which the record does not.`,
    );
  if (describedOtherwise.length > 0) {
    const { name, description } = describedOtherwise[0];
    const others = describedOtherwise.length - 1;
    sentences.push(
      displayText`For ${quoted(name)}, the record ${describes(description, {
        gives: displayText`gives`,
        describes: displayText`describes`,
      })}; its terms ${describes(descriptions.get(name), {
        gives: displayText`give`,
        describes: displayText`describe`,
      })}.`,
    );
    if (others > 0)
      sentences.push(displayText`The descriptions of ${others} more differ.`);
  }
  if (sentences.length === 0) return [];
  return [{ field, subject, explanation: joined(sentences, displayText` `) }];
}

// The columns `sender` states it sends, where a run under these terms sends
// any: none in a count-only run, and none to a party that gets no result.
function columnsTheTermsSend(
  sender: LinkageTerms,
  receiver: LinkageTerms,
): PayloadColumns {
  return sender.algorithm === "psi-c" || !receiver.output.expectsOutput
    ? []
    : (sender.payload?.send ?? []);
}

/**
 * Everything the record's own party names, agreement and payload columns state
 * otherwise than the terms the same record holds; empty for a record a run
 * wrote, and for one that holds no terms. Which side was changed cannot be
 * told, and a change made to the fields, the terms and their hash together is
 * not seen.
 */
export function recordTermsContradictions(
  record: ExchangeRecord,
): RecordTermsContradiction[] {
  if (record.agreedTerms === undefined) return [];
  const { localTerms, partnerTerms } = record.agreedTerms;
  const { governance } = record;
  const agreement = governance.legalAgreement;
  const termsAgreement = localTerms.legalAgreement;

  // A run in which no record matched sends no column whatever its terms list,
  // and only a stated result size says that some did.
  const someMatched = record.resultSize !== undefined && record.resultSize > 0;
  const columnsAreOwed = (recorded: PayloadColumns): boolean =>
    recorded.length > 0 || someMatched;

  return [
    ...valueContradictions(
      "localIdentity",
      displayText`name of the party that wrote the record`,
      record.localIdentity,
      localTerms.identity,
    ),
    ...valueContradictions(
      "partnerIdentity",
      displayText`partner's name`,
      record.partnerIdentity,
      partnerTerms.identity,
    ),
    ...valueContradictions(
      "legalAgreement",
      displayText`agreement's reference`,
      agreement?.reference,
      termsAgreement?.reference,
    ),
    ...valueContradictions(
      "legalAgreement",
      displayText`agreement's purpose`,
      agreement?.purpose,
      termsAgreement?.purpose,
    ),
    ...valueContradictions(
      "legalAgreement",
      displayText`agreement's expiration date`,
      agreement?.expirationDate,
      termsAgreement?.expirationDate,
    ),
    ...(columnsAreOwed(governance.payloadSent)
      ? columnContradictions(
          "payloadSent",
          displayText`columns sent`,
          governance.payloadSent,
          columnsTheTermsSend(localTerms, partnerTerms),
          localTerms.payload?.send ?? [],
        )
      : []),
    // A run that ended early may have ended because the columns received were
    // not the agreed ones, and its record states them as they came.
    ...(record.outcome === "completed" &&
    columnsAreOwed(governance.payloadReceived)
      ? columnContradictions(
          "payloadReceived",
          displayText`columns received`,
          governance.payloadReceived,
          columnsTheTermsSend(partnerTerms, localTerms),
          localTerms.payload?.receive ?? [],
        )
      : []),
  ];
}
