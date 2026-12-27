import { fileURLToPath } from "node:url";

import { describe, it } from "vitest";

import { INVITATION_REFUSAL_REASONS } from "../src/invitationReview.ts";
import { expectSpecTableLists } from "../src/testSupport.ts";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_STDOUT_LINES.md", import.meta.url),
);

describe("the CLI_STDOUT_LINES.md refusal-reason table", () => {
  it("lists exactly the values INVITATION_REFUSAL_REASONS declares, each once", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### Refusal reasons",
      INVITATION_REFUSAL_REASONS,
    );
  });
});
