import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

import { usableTerms } from "./agreedTerms.ts";

import type { ExchangeRecord, ReadExchangeRecord } from "./exchangeRecord.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

// Where an exchange record contradicts itself: its own fields against the terms
// it holds, and its columns sent against its count of matches. Every rule here is one the record's writer cannot break (`runExchange`,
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

/** One thing a record's own field states that the rest of it contradicts. */
export interface RecordTermsContradiction {
  field: RecordTermsField;
  /** What is contradicted, in words, to follow "the". */
  subject: Displayable;
  /** The two things that disagree, each value escaped and cut. */
  explanation: Displayable;
}

type PayloadColumns = ExchangeRecord["governance"]["payloadSent"];

// The columns one line names before it states only how many more there are. An
// arbitrary working value.
const COLUMNS_NAMED = 5;

// A quote inside the value is doubled, so no value can end its own quotes. It is
// doubled after the cut, which could otherwise split a pair.
function quoted(value: string): Displayable {
  const shown = sanitizeForDisplay(value).replaceAll('"', '""') as Displayable;
  return displayText`"${shown}"`;
}

function saysValue(value: string | undefined): Displayable {
  return value === undefined
    ? displayText`states none`
    : displayText`says ${quoted(value)}`;
}

function shownAlike(a: string, b: string): boolean {
  return a !== b && quoted(a) === quoted(b);
}

// In code points, so what follows never begins inside a surrogate pair.
function sharedStart(a: readonly string[], b: readonly string[]): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length += 1;
  return length;
}

// Two values the cut shows alike, shown from where they differ, to follow what
// names them.
function differingTail(recorded: string, inTerms: string): Displayable {
  const ours = Array.from(recorded);
  const theirs = Array.from(inTerms);
  const shared = sharedStart(ours, theirs);
  const record = ours.slice(shared).join("");
  const terms = theirs.slice(shared).join("");
  return displayText`differ after the first ${shared} characters. From there, ${
    record === ""
      ? displayText`the record ends`
      : displayText`the record says ${quoted(record)}`
  }; ${
    terms === ""
      ? displayText`its terms end`
      : displayText`its terms say ${quoted(terms)}`
  }.`;
}

function valueContradictions(
  field: RecordTermsField,
  subject: Displayable,
  recorded: string | undefined,
  inTerms: string | undefined,
): RecordTermsContradiction[] {
  if (recorded === inTerms) return [];
  const explanation =
    recorded !== undefined &&
    inTerms !== undefined &&
    shownAlike(recorded, inTerms)
      ? displayText`The two ${differingTail(recorded, inTerms)}`
      : displayText`The record ${saysValue(recorded)}; its terms ${
          inTerms === undefined
            ? displayText`state none`
            : displayText`say ${quoted(inTerms)}`
        }.`;
  return [{ field, subject, explanation }];
}

function joined(parts: readonly Displayable[], separator: Displayable) {
  return parts.reduce(
    (left, right) => displayText`${left}${separator}${right}`,
  );
}

// A name another of `all` is shown alike also states what follows the longest
// start it shares with one of those.
function columnName(name: string, all: ReadonlySet<string>): Displayable {
  const alike = [...all].filter((other) => shownAlike(name, other));
  if (alike.length === 0) return quoted(name);
  const points = Array.from(name);
  const shared = Math.max(
    ...alike.map((other) => sharedStart(points, Array.from(other))),
  );
  const rest = points.slice(shared).join("");
  return rest === ""
    ? displayText`${quoted(name)} (it ends after the first ${shared} characters)`
    : displayText`${quoted(name)} (after the first ${shared} characters it reads ${quoted(rest)})`;
}

function namedColumns(
  names: readonly string[],
  all: ReadonlySet<string>,
): Displayable {
  const shown = joined(
    names.slice(0, COLUMNS_NAMED).map((name) => columnName(name, all)),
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
  const allNames = new Set([...recordedNames, ...termsNames]);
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
      displayText`The record lists ${namedColumns(onlyInRecord, allNames)}, which its terms do not.`,
    );
  if (onlyInTerms.length > 0)
    sentences.push(
      displayText`Its terms list ${namedColumns(onlyInTerms, allNames)}, which the record does not.`,
    );
  if (describedOtherwise.length > 0) {
    const { name, description } = describedOtherwise[0];
    const inTerms = descriptions.get(name);
    const column = columnName(name, allNames);
    const others = describedOtherwise.length - 1;
    sentences.push(
      description !== undefined &&
        inTerms !== undefined &&
        shownAlike(description, inTerms)
        ? displayText`For ${column}, the two descriptions ${differingTail(description, inTerms)}`
        : displayText`For ${column}, the record ${describes(description, {
            gives: displayText`gives`,
            describes: displayText`describes`,
          })}; its terms ${describes(inTerms, {
            gives: displayText`give`,
            describes: displayText`describe`,
          })}.`,
    );
    if (others > 0)
      sentences.push(
        others === 1
          ? displayText`The description of 1 more column differs.`
          : displayText`The descriptions of ${others} more columns differ.`,
      );
  }
  if (sentences.length === 0) return [];
  return [{ field, subject, explanation: joined(sentences, displayText` `) }];
}

// A run in which no record matched sends no column, whatever its terms list.
function sentBesideNoMatch(
  recorded: PayloadColumns,
): RecordTermsContradiction[] {
  if (recorded.length === 0) return [];
  const names = new Set(recorded.map(({ name }) => name));
  return [
    {
      field: "payloadSent",
      subject: displayText`columns sent`,
      explanation: displayText`The record lists ${namedColumns([...names], names)}, but counts no match, and a run with no match sends no columns.`,
    },
  ];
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

function agreementContradictions(
  agreement: ExchangeRecord["governance"]["legalAgreement"],
  termsAgreement: LinkageTerms["legalAgreement"],
): RecordTermsContradiction[] {
  return [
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
  ];
}

/**
 * Everything the record's own party names, agreement and payload columns state
 * otherwise than the terms the same record holds, and columns sent that it
 * lists beside a count of no match; empty for a record a run wrote, and for one
 * that holds no terms. A field that only a half set aside gives is not
 * compared. Which part was changed cannot be told, and a change made to the
 * fields, the terms and their hash together is not seen.
 */
export function recordTermsContradictions(
  record: ReadExchangeRecord,
): RecordTermsContradiction[] {
  if (record.agreedTerms === undefined) return [];
  const localTerms = usableTerms(record.agreedTerms.localTerms);
  const partnerTerms = usableTerms(record.agreedTerms.partnerTerms);
  const { governance } = record;

  // Only a stated result size says whether any record matched, and so whether
  // an empty list is missing columns.
  const someMatched = record.resultSize !== undefined && record.resultSize > 0;
  const columnsAreOwed = (recorded: PayloadColumns): boolean =>
    recorded.length > 0 || someMatched;

  // Each list of columns follows from both parties' terms.
  const bothTerms =
    localTerms !== undefined && partnerTerms !== undefined
      ? { localTerms, partnerTerms }
      : undefined;

  return [
    ...(localTerms !== undefined
      ? valueContradictions(
          "localIdentity",
          displayText`name of the party that wrote the record`,
          record.localIdentity,
          localTerms.identity,
        )
      : []),
    ...(partnerTerms !== undefined
      ? valueContradictions(
          "partnerIdentity",
          displayText`partner's name`,
          record.partnerIdentity,
          partnerTerms.identity,
        )
      : []),
    ...(localTerms !== undefined
      ? agreementContradictions(
          governance.legalAgreement,
          localTerms.legalAgreement,
        )
      : []),
    ...(record.resultSize === 0
      ? sentBesideNoMatch(governance.payloadSent)
      : bothTerms !== undefined && columnsAreOwed(governance.payloadSent)
        ? columnContradictions(
            "payloadSent",
            displayText`columns sent`,
            governance.payloadSent,
            columnsTheTermsSend(bothTerms.localTerms, bothTerms.partnerTerms),
            bothTerms.localTerms.payload?.send ?? [],
          )
        : []),
    // A run that ended early may have ended because the columns received were
    // not the agreed ones, and its record states them as they came.
    ...(bothTerms !== undefined &&
    record.outcome === "completed" &&
    columnsAreOwed(governance.payloadReceived)
      ? columnContradictions(
          "payloadReceived",
          displayText`columns received`,
          governance.payloadReceived,
          columnsTheTermsSend(bothTerms.partnerTerms, bothTerms.localTerms),
          bothTerms.localTerms.payload?.receive ?? [],
        )
      : []),
  ];
}
