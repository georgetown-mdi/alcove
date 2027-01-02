import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import logLibrary from "loglevel";
import { expect, test, vi } from "vitest";

import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import {
  CONSENT_FACTS,
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  missingFieldConditionStatement,
  ONE_FIELD_KEY_COPY,
} from "@alcove/consent/consentFacts";
import { linkageStrategyWithValue } from "@alcove/consent/termsSettingLabels";
import { summarizeInvitation } from "@alcove/consent/invitationSummary";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";
import { COUNT_ONLY_PROBE_TERMS } from "@alcove/consent/testing/linkageTermConsentCoverage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { validateInvite } from "../../src/commands/invite";
import { mintedInvitation } from "../mintedInvitation";
import { saveConfig } from "../../src/config";
import { renderExchangeDisclosure } from "../../src/exchangeDisclosure";
import {
  displayInvitation,
  ONE_FIELD_NOTE_LABEL,
} from "../../src/invitationDisplay";
import { singlePassDisclosureNotice } from "../../src/linkageStrategyNote";

const HEADING = "What these terms disclose:";
const ALGORITHM_LINE_PREFIX = "  PSI algorithm (enforced): ";
const STRATEGY_LINE_PREFIX = "  How keys are tried (enforced): ";
const KEYS_LINE = "  linkage keys (enforced):";

const INPUT_COLUMNS = ["first_name", "last_name", "dob", "ssn"];

function defaultTerms(): LinkageTerms {
  return getDefaultLinkageTerms("Agency A", inferMetadata(INPUT_COLUMNS, []));
}

// The default keys and one more on the two names that matches only where a
// date of birth is missing.
function withMissingDateKey(terms: LinkageTerms): LinkageTerms {
  const fieldOf = (type: string): string => {
    const field = terms.linkageFields.find((entry) => entry.type === type);
    if (field === undefined) throw new Error(`no ${type} field declared`);
    return field.name;
  };
  return {
    ...terms,
    linkageKeys: [
      ...terms.linkageKeys,
      {
        name: "names, no date of birth",
        elements: [
          { field: fieldOf("first_name") },
          { field: fieldOf("last_name") },
        ],
        condition: { missingField: fieldOf("date_of_birth") },
      },
    ],
  };
}

const SHAPES: ReadonlyArray<{ label: string; terms: LinkageTerms }> = [
  {
    label: "psi, one key",
    terms: {
      ...defaultTerms(),
      linkageKeys: defaultTerms().linkageKeys.slice(0, 1),
    },
  },
  {
    label: "psi, several keys under single-pass with a missing-field key",
    terms: {
      ...withMissingDateKey(defaultTerms()),
      linkageStrategy: "single-pass",
    },
  },
  {
    label: "psi-c, several keys with a missing-field key, both receive",
    terms: COUNT_ONLY_PROBE_TERMS,
  },
  {
    label: "psi-c, several keys under single-pass, the inviter alone receives",
    terms: {
      ...COUNT_ONLY_PROBE_TERMS,
      linkageStrategy: "single-pass",
      output: { expectsOutput: true, shareWithPartner: false },
    },
  },
];

/** The lines `alcove invite` printed under its heading from a configuration
 * holding `terms`, and the terms the invitation states. */
async function inviteFromConfig(
  terms: LinkageTerms,
): Promise<{ block: string[]; minted: LinkageTerms }> {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-disclosure-"));
  const configPath = path.join(dir, "alcove.yaml");
  saveConfig(configPath, {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms: terms,
  });
  const log = getLogger("invite-terms-disclosure-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: {
        configFile: configPath,
        keyFile: path.join(dir, ".alcove.key"),
        record: false,
        eventStream: false,
        logLevel: logLibrary.levels.SILENT,
        verbosity: 0,
      },
      acceptTimeout: 900,
      log,
    });
    const printed = infoSpy.mock.calls.map((call) => String(call[0]));
    const start = printed.indexOf(HEADING);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = printed.findIndex(
      (line, index) => index > start && !line.startsWith("  "),
    );
    return {
      block: printed.slice(start + 1, end === -1 ? undefined : end),
      minted: (
        await decodeInvitation((await mintedInvitation(ready)).invitation)
      ).linkageTerms,
    };
  } finally {
    infoSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** What `alcove accept` shows the partner for `terms`. */
function partnerShown(terms: LinkageTerms): string[] {
  const lines: string[] = [];
  displayInvitation({
    token: { linkageTerms: terms },
    ownOutboundSend: [],
    emit: (line) => lines.push(line),
    promptFollows: false,
  });
  return lines;
}

/** What `alcove exchange` shows the inviter for its own `terms`. */
function inviterRunShown(terms: LinkageTerms): string[] {
  const lines: string[] = [];
  renderExchangeDisclosure(
    (line) => lines.push(line),
    terms,
    inferMetadata(INPUT_COLUMNS, []),
    INPUT_COLUMNS,
    undefined,
    "configuredExchange",
  );
  return lines;
}

function containsRun(lines: string[], run: string[]): boolean {
  return lines.some((_, at) =>
    run.every((line, offset) => lines[at + offset] === line),
  );
}

test.each(SHAPES)(
  "alcove invite from a configuration states what the partner is shown ($label)",
  async ({ terms }) => {
    const { block, minted } = await inviteFromConfig(terms);
    const strategyAt = block.findIndex((line) =>
      line.startsWith(STRATEGY_LINE_PREFIX),
    );
    const algorithmAt = block.findIndex((line) =>
      line.startsWith(ALGORITHM_LINE_PREFIX),
    );
    const keysAt = block.indexOf(KEYS_LINE);
    expect(algorithmAt).toBeGreaterThan(0);
    expect(strategyAt).toBeGreaterThan(algorithmAt);
    expect(keysAt).toBeGreaterThan(strategyAt);
    const algorithm = block.slice(algorithmAt, strategyAt);
    const strategy = block.slice(strategyAt, keysAt);
    const conditionLines = block
      .slice(keysAt + 1)
      .filter((line) => line.startsWith("      "));
    const expectedConditions = summarizeInvitation({ linkageTerms: minted })
      .linkageKeys.flatMap((key) => key.condition ?? [])
      .map((condition) => `      ${condition}`);
    expect(conditionLines).toEqual(expectedConditions);

    for (const shown of [partnerShown(minted), inviterRunShown(terms)]) {
      expect(containsRun(shown, algorithm)).toBe(true);
      expect(containsRun(shown, strategy)).toBe(true);
      for (const line of conditionLines) expect(shown).toContain(line);
    }
  },
);

test("the block opens with the columns this party sends and asks for", async () => {
  const stated = await inviteFromConfig({
    ...defaultTerms(),
    payload: {
      send: [{ name: "program" }, { name: "site" }],
      receive: [{ name: "status" }],
    },
  });
  expect(stated.block.slice(0, 6)).toEqual([
    "  columns you will send (enforced):",
    "    - program",
    "    - site",
    "  columns you ask for (enforced):",
    "    - status",
    "  PSI algorithm (enforced): psi",
  ]);

  const unstated = await inviteFromConfig(defaultTerms());
  expect(unstated.block.slice(0, 2)).toEqual([
    "  columns you will send (enforced): the ones your input file supplies " +
      "at each exchange",
    "  PSI algorithm (enforced): psi",
  ]);

  const none = await inviteFromConfig({
    ...defaultTerms(),
    payload: { send: [], receive: [] },
  });
  expect(none.block[0]).toBe(
    "  columns you will send (enforced): (none) - only matched records",
  );
  expect(none.block[1]).toBe("  columns you ask for (enforced): (none)");
});

test("the block marks each less certain key as the accept display does, and says how to leave it out", async () => {
  const { block, minted } = await inviteFromConfig(defaultTerms());
  const keys = summarizeInvitation({ linkageTerms: minted }).linkageKeys;
  const lessCertain = keys.filter((key) => key.lessCertain);
  expect(lessCertain.length).toBeGreaterThan(0);
  expect(block.filter((line) => line.endsWith(" (less certain)"))).toHaveLength(
    lessCertain.length,
  );
  expect(block.at(-1)).toContain(
    "To leave them out, withdraw this invitation, delete them from " +
      "linkage_keys in your configuration, and run alcove invite again.",
  );

  const certain = await inviteFromConfig({
    ...defaultTerms(),
    linkageKeys: defaultTerms().linkageKeys.slice(0, 1),
  });
  expect(certain.block.join("\n")).not.toContain("less certain");
});

test.each([
  ["cascade", true],
  ["single-pass", false],
] as const)(
  "a count-only block states the count sentence and no column, and nothing else on the count (%s, partner receives: %s)",
  async (linkageStrategy, shareWithPartner) => {
    const { block, minted } = await inviteFromConfig({
      ...COUNT_ONLY_PROBE_TERMS,
      linkageStrategy,
      output: { expectsOutput: true, shareWithPartner },
    });
    expect(block.slice(0, block.indexOf(KEYS_LINE))).toEqual([
      "  columns you will send (enforced): (none)",
      `    ${CONSENT_FACTS.countOnlyNoPayload.note}`,
      "  PSI algorithm (enforced): Count only (psi-c)",
      `    ${COUNT_ONLY_DISCLOSURE_STATEMENT}`,
      `  How keys are tried (enforced): ${linkageStrategyWithValue(linkageStrategy)}`,
      ...(linkageStrategy === "single-pass"
        ? [`    ${COUNT_ONLY_DECLARED_STRATEGY_STATEMENT}`]
        : []),
    ]);
    expect(block).toContain(
      `      ${missingFieldConditionStatement("date of birth", "psi-c")}`,
    );
    expect(partnerShown(minted)).toContain(
      `    ${COUNT_ONLY_DISCLOSURE_STATEMENT}`,
    );
  },
);

test("the block states duplicate matching in one line, only where these terms turn it on", async () => {
  const line =
    "  duplicate matches (enforced): several of your records may match a " +
    "single one of your partner's";
  const on = await inviteFromConfig({ ...defaultTerms(), deduplicate: true });
  const at = on.block.indexOf(line);
  expect(at).toBeGreaterThan(0);
  expect(on.block[at + 1]).toBe(KEYS_LINE);

  const off = await inviteFromConfig(defaultTerms());
  expect(off.block.join("\n")).not.toContain("duplicate matches");
});

test("a key on one field states the one-field line the partner is shown, and no other key does", async () => {
  const terms = defaultTerms();
  const ssn = terms.linkageFields.find((field) => field.type === "ssn");
  if (ssn === undefined) throw new Error("no ssn field declared");
  const { block, minted } = await inviteFromConfig({
    ...terms,
    linkageKeys: [
      ...terms.linkageKeys,
      { name: "SSN alone", elements: [{ field: ssn.name }] },
    ],
  });
  const keyAt = block.indexOf("    - SSN alone: SSN");
  expect(keyAt).toBeGreaterThan(0);
  const warning = `      ${ONE_FIELD_KEY_COPY.keyLine.uses}`;
  expect(block[keyAt + 1]).toBe(warning);
  expect(block.filter((line) => line === warning)).toHaveLength(1);
  expect(block.join("\n")).not.toContain(ONE_FIELD_NOTE_LABEL);
  expect(partnerShown(minted)).toContain(warning);
});

test("a psi block states the single-pass note and the psi missing-field line", async () => {
  const { block } = await inviteFromConfig({
    ...withMissingDateKey(defaultTerms()),
    linkageStrategy: "single-pass",
  });
  expect(block).toContain("  PSI algorithm (enforced): psi");
  expect(block).toContain(`    ${singlePassDisclosureNotice()}`);
  expect(block).toContain(
    `      ${missingFieldConditionStatement("date of birth", "psi")}`,
  );
  expect(block.join("\n")).not.toContain(COUNT_ONLY_DISCLOSURE_STATEMENT);
  expect(block.join("\n")).not.toContain(
    COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  );
});
