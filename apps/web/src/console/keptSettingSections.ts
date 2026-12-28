import { SETTING_HELP } from "@alcove/party-files/settingHelp";

import { blockLabel, settingGroupLabel } from "./otherSettingsModel";

import type {
  KeptSettingGroups,
  KeptSettingRow,
} from "@exchange/keptConfigurationSettingsModel";

/** One subject of the kept `alcove.yaml`'s settings, as the page shows them. */
export interface KeptSettingSection {
  heading: string;
  rows: ReadonlyArray<KeptSettingRow & { help?: string }>;
  /** Whether it is shown closed at first: a long one is, unless a setting in it
   * has a problem to state. */
  long: boolean;
}

/** The rows a section shows without being opened. */
const SHORT_SECTION_ROWS = 10;

const TERMS_HEADING = "Matching and sharing";

/** The subjects of the terms' settings. */
const TERMS_SECTIONS = [
  { label: TERMS_HEADING, blocks: ["linkage_terms"] },
  { label: "Fields to match on", blocks: ["linkage_terms.linkage_fields"] },
  { label: "Matching keys", blocks: ["linkage_terms.linkage_keys"] },
  { label: "Columns sent and received", blocks: ["linkage_terms.payload"] },
  { label: "Legal agreement", blocks: ["linkage_terms.legal_agreement"] },
  { label: "Your file's columns", blocks: ["metadata"] },
  { label: "Cleaning", blocks: ["standardization"] },
];

/** A setting's name without the numbers of the list entries it is in. */
function nameOf(key: string): string {
  return key.replace(/\[\d+\]/g, "");
}

function sectionsOf(
  rows: ReadonlyArray<KeptSettingRow>,
  headingOf: (name: string) => string,
): Array<KeptSettingSection> {
  const sections = new Map<string, Array<KeptSettingRow & { help?: string }>>();
  for (const row of rows) {
    const heading = headingOf(nameOf(row.key));
    const held = sections.get(heading) ?? [];
    held.push(
      Object.hasOwn(SETTING_HELP, row.key)
        ? { ...row, help: SETTING_HELP[row.key] }
        : row,
    );
    sections.set(heading, held);
  }
  return [...sections].map(([heading, held]) => ({
    heading,
    rows: held,
    long:
      held.length > SHORT_SECTION_ROWS &&
      held.every(({ problems }) => problems.length === 0),
  }));
}

/** The kept settings by subject, in the order the file states them: the terms
 * alone, or the connection's before them and the rest after. */
export function keptSettingSections(
  { connection, terms, settings }: KeptSettingGroups,
  termsOnly: boolean,
): Array<KeptSettingSection> {
  const ofTerms = sectionsOf(terms, (name) =>
    blockLabel(TERMS_SECTIONS, name, TERMS_HEADING),
  );
  return termsOnly
    ? ofTerms
    : [
        ...sectionsOf(connection, settingGroupLabel),
        ...ofTerms,
        ...sectionsOf(settings, settingGroupLabel),
      ];
}
