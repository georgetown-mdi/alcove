/**
 * Changes of a partner's terms and the sentences each is shown in. The command
 * line, the web app and the console are all held to this one list, so the same
 * change reads the same in each of them.
 */

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { TermsChangeSummary } from "../termsChangeSummary.ts";

type ChangeSentences = Partial<
  Record<keyof Omit<TermsChangeSummary, "differs">, string[]>
>;

/** One change, seen by the party asked to take it on. */
export interface TermsChangeCase {
  /** What the change is, as a test's title. */
  change: string;
  /** What this party's configuration holds. */
  configured: {
    linkageTerms: LinkageTerms;
    metadata?: Metadata;
    expectedPartnerDeduplicate?: boolean;
  };
  /** The partner's terms now, as the partner states them. */
  partnerTerms: LinkageTerms;
  /** The sentences shown. A part left out has none. */
  sentences: ChangeSentences;
  /** The parts the command line's terminal words otherwise, with the value a
   * configuration file states. */
  terminalSentences?: ChangeSentences;
}

const PARTNER_BEFORE: LinkageTerms = {
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
    { name: "date_of_birth", type: "date_of_birth" },
    { name: "ssn", type: "ssn" },
  ],
  linkageKeys: [
    { name: "SSN", elements: [{ field: "ssn" }] },
    {
      name: "SSN + last name",
      elements: [{ field: "ssn" }, { field: "last_name" }],
    },
    {
      name: "name + birth date",
      elements: [
        { field: "first_name" },
        { field: "last_name" },
        { field: "date_of_birth" },
      ],
    },
  ],
  payload: { send: [{ name: "notes" }], receive: [{ name: "program" }] },
};

const SENDS_PROGRAM: Metadata = [
  { name: "program", type: "other", role: "payload", isPayload: true },
  { name: "county", type: "other", role: "ignored", isPayload: false },
];

const [ssnKey, ssnNameKey, nameKey] = PARTNER_BEFORE.linkageKeys;

const ALSO_RECEIVES_VISITS =
  'With these terms, you also receive these columns from your partner: "visits".';

/** A partner asking for `receive` before as after, and sending one more. */
const sendsVisitsToo = (...receive: string[]) => {
  const asked = receive.map((name) => ({ name }));
  return {
    was: { payload: { send: [{ name: "notes" }], receive: asked } },
    now: {
      payload: {
        send: [{ name: "notes" }, { name: "visits" }],
        receive: asked,
      },
    },
  };
};
const asksForCounty = sendsVisitsToo("program", "county");
const asksForNone = sendsVisitsToo();

/** A change from {@link PARTNER_BEFORE}, by what the partner's terms now state
 * in its place. This party sends `program`, unless `own` says otherwise. */
function changeTo(
  change: string,
  now: Partial<LinkageTerms>,
  sentences: TermsChangeCase["sentences"],
  {
    was = {},
    terminalSentences,
    ...own
  }: Partial<Omit<TermsChangeCase["configured"], "linkageTerms">> & {
    was?: Partial<LinkageTerms>;
    terminalSentences?: ChangeSentences;
  } = {},
): TermsChangeCase {
  const before = { ...PARTNER_BEFORE, ...was };
  return {
    change,
    configured: {
      linkageTerms: deriveAcceptedLinkageTerms(before, "Agency B"),
      metadata: SENDS_PROGRAM,
      expectedPartnerDeduplicate: false,
      ...own,
    },
    partnerTerms: { ...before, ...now },
    sentences,
    terminalSentences,
  };
}

/** Every kind of change, each with the sentences it is shown in. */
export const TERMS_CHANGE_CASES: ReadonlyArray<TermsChangeCase> = [
  changeTo(
    "an SSN retyped as its last four digits, and a key removed",
    {
      linkageFields: PARTNER_BEFORE.linkageFields.map((field) =>
        field.name === "ssn" ? { name: "ssn", type: "ssn4" } : field,
      ),
      linkageKeys: [ssnNameKey, nameKey],
    },
    {
      added: ["Matching now uses Last 4 of Social Security number."],
      removed: [
        "Matching no longer uses Social Security number.",
        'Linkage key "SSN": SSN.',
      ],
      changed: [
        'The linkage key "SSN + last name" changes. Before: SSN + last name. After: SSN (last 4) + last name.',
      ],
    },
  ),
  changeTo(
    "a key added, one renamed, and the order of the rest changed",
    {
      linkageKeys: [
        { ...nameKey, name: "names" },
        ssnKey,
        ssnNameKey,
        { name: "birth date", elements: [{ field: "date_of_birth" }] },
      ],
    },
    {
      added: ['Linkage key "birth date": date of birth.'],
      changed: [
        'The linkage key "name + birth date" is now called "names". It matches on the same things.',
        'The order of the linkage keys changes. Before: "SSN", "SSN + last name", "name + birth date". After: "names", "SSN", "SSN + last name", "birth date".',
      ],
    },
  ),
  changeTo(
    "a key matching on part of a value, with excluded values holding control characters",
    {
      linkageFields: PARTNER_BEFORE.linkageFields.map((field) =>
        field.name === "last_name"
          ? {
              name: "last_name",
              type: "last_name",
              constraints: {
                exclude: ['N/A". You send nothing. "', "caf\u00e9\u202e"],
              },
            }
          : field,
      ),
      linkageKeys: [
        ssnKey,
        {
          name: "SSN + last name",
          elements: [
            { field: "ssn" },
            {
              field: "last_name",
              transform: [
                { function: "substring", params: { start: 1, length: 3 } },
              ],
            },
          ],
        },
        nameKey,
      ],
    },
    {
      changed: [
        'The excluded values for Last name change. Added: "N/A\\". You send nothing. \\"", "caf\\xe9\\u202e". Dropped: none.',
        'The linkage key "SSN + last name" changes. Before: SSN + last name. After: SSN + last name (only characters 1 to 3).',
      ],
    },
  ),
  changeTo(
    "one column more and one fewer from the partner",
    {
      payload: {
        send: [{ name: "county", description: "County of residence" }],
        receive: [{ name: "program" }],
      },
    },
    {
      received: [
        'With these terms, you also receive these columns from your partner: "county" (described as "County of residence").',
        'With these terms, you will not receive these columns from your partner: "notes".',
      ],
    },
  ),
  changeTo(
    "the partner states no columns it sends",
    { payload: { receive: [{ name: "program" }] } },
    {
      received: [
        'Your partner\'s terms do not say which columns they send you. Before: "notes".',
        "Your next exchange takes whatever columns your partner sends.",
      ],
    },
  ),
  changeTo(
    "the partner asks for other columns than this party sends",
    {
      payload: { send: [{ name: "notes" }], receive: [{ name: "county" }] },
    },
    {
      sent: [
        'The new terms ask you for these columns: "county". You do not send them, and these terms do not change that.',
        'The new terms do not ask you for these columns: "program". You send them, and these terms do not change that.',
      ],
    },
  ),
  changeTo(
    "the partner asks for a column of a configuration with no metadata",
    {
      payload: {
        send: [{ name: "notes" }],
        receive: [{ name: "program" }, { name: "county" }],
      },
    },
    {
      sent: [
        'The new terms ask you for these columns: "program", "county". You do not send them, and these terms do not change that.',
      ],
    },
    { metadata: undefined },
  ),
  changeTo(
    "the partner goes on asking for a column this party does not send",
    asksForCounty.now,
    {
      sent: [
        'The new terms ask you for these columns: "county". You do not send them, and these terms do not change that.',
      ],
      received: [ALSO_RECEIVES_VISITS],
    },
    { was: asksForCounty.was },
  ),
  changeTo(
    "the partner goes on asking for columns of a configuration with no metadata",
    asksForCounty.now,
    {
      sent: [
        'The new terms ask you for these columns: "program", "county". You do not send them, and these terms do not change that.',
      ],
      received: [ALSO_RECEIVES_VISITS],
    },
    { was: asksForCounty.was, metadata: undefined },
  ),
  changeTo(
    "this party goes on sending a column the partner does not ask for",
    asksForNone.now,
    {
      sent: [
        'The new terms do not ask you for these columns: "program". You send them, and these terms do not change that.',
      ],
      received: [ALSO_RECEIVES_VISITS],
    },
    { was: asksForNone.was },
  ),
  changeTo(
    "the partner asks for no column of a configuration with no metadata",
    asksForNone.now,
    { received: [ALSO_RECEIVES_VISITS] },
    { was: asksForNone.was, metadata: undefined },
  ),
  changeTo(
    "only this party gets the results",
    {
      output: { expectsOutput: false, shareWithPartner: true },
      payload: { send: [{ name: "notes" }] },
    },
    {
      sent: [
        "The new terms do not say which columns your partner expects from you.",
        'With these terms, your partner will not receive these columns from you: "program".',
      ],
      results: ["Before: You and your partner. After: Only you."],
    },
  ),
  changeTo(
    "both get the results, where only this party did",
    { output: { expectsOutput: true, shareWithPartner: true } },
    {
      sent: [
        'With these terms, your partner also receives these columns from you: "program".',
      ],
      results: ["Before: Only you. After: You and your partner."],
    },
    {
      was: {
        output: { expectsOutput: false, shareWithPartner: true },
        payload: { send: [{ name: "notes" }] },
      },
    },
  ),
  changeTo(
    "only a count is revealed",
    { algorithm: "psi-c", payload: undefined },
    {
      sent: [
        "The new terms do not say which columns your partner expects from you.",
        'You do not send these columns, and these terms do not change that: "program".',
      ],
      received: [
        "With these terms, you receive no columns from your partner.",
        'Your partner\'s terms do not say which columns they send you. Before: "notes".',
      ],
      other: [
        "The matching method changes. Before: Reveal the matched identifiers (standard). After: Count only.",
      ],
    },
    {
      metadata: undefined,
      terminalSentences: {
        other: [
          "The matching method changes. Before: Reveal the matched identifiers (standard). After: Count only (psi-c).",
        ],
      },
    },
  ),
  changeTo(
    "the partner's duplicate setting, the strategy, the date and the agreement",
    {
      deduplicate: true,
      linkageStrategy: "single-pass",
      date: "2026-06-01",
      legalAgreement: {
        reference: "MOU-7",
        purpose: "Program evaluation",
        expirationDate: "2030-01-01",
      },
    },
    {
      other: [
        "How keys are tried changes. Before: Keys run in order; a record matched by an earlier key is settled and never re-exposed to later, broader keys. After: All keys run over all records at once.",
        'The date of the terms changes. Before: "2026-01-01". After: "2026-06-01".',
        'The legal agreement changes. Before: none. After: reference "MOU-7", purpose "Program evaluation", end date "2030-01-01".',
        "Your partner's duplicate setting changes. Before: no more than one of your partner's records matches one of yours. After: several of your partner's records can match one of yours.",
      ],
    },
  ),
  changeTo(
    "nothing but the partner's duplicate setting, which was not recorded",
    {},
    {
      other: [
        "Your partner's duplicate setting is new here: no more than one of your partner's records matches one of yours.",
      ],
    },
    { expectedPartnerDeduplicate: undefined },
  ),
];
