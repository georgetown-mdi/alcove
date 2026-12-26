import { fileURLToPath } from "node:url";

import { it } from "vitest";

import type { FingerprintOutput } from "../src/fingerprintOutput.ts";
import { expectSpecTableLists } from "../src/testSupport.ts";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_EVENTS.md", import.meta.url),
);

const OUTPUT_FIELDS: Record<keyof FingerprintOutput, true> = {
  version: true,
  fingerprint: true,
  boundIdentity: true,
  upgradable: true,
  replacedFingerprint: true,
};

it("the CLI_EVENTS.md fingerprint line table lists exactly the fields FingerprintOutput declares", () => {
  expectSpecTableLists(
    SPEC_PATH,
    "## The fingerprint line",
    Object.keys(OUTPUT_FIELDS),
  );
});
