import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { handler as inviteHandler } from "../../../src/commands/invite";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-unusable-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const TERMS = getDefaultLinkageTerms(
  "Agency A",
  inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
);

function withStep(step: {
  function: string;
  params?: Record<string, unknown>;
}): LinkageTerms {
  const [key, ...keys] = TERMS.linkageKeys;
  const [element, ...elements] = key!.elements;
  return {
    ...TERMS,
    linkageKeys: [
      { ...key!, elements: [{ ...element!, transform: [step] }, ...elements] },
      ...keys,
    ],
  };
}

const SFTP = {
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: "/exchanges/agency-b",
    username: "agency-a",
  },
};

test.each<[string, object, LinkageTerms, string]>([
  [
    "an SFTP address no run can use",
    { ...SFTP, server: { ...SFTP.server, host: "sftp://sftp.example.org" } },
    TERMS,
    "connection.server.host",
  ],
  [
    "a folder with a NUL character",
    { ...SFTP, server: { ...SFTP.server, path: "/drop\0in" } },
    TERMS,
    "connection.server.path",
  ],
  [
    "a folder with a zero-width character",
    { ...SFTP, server: { ...SFTP.server, path: "/dr\u200bop" } },
    TERMS,
    "The invitation cannot be used: the shared folder holds a control, " +
      "text-direction, or zero-width character. Your partner's Alcove would " +
      "refuse it. Correct this, then make the invitation again.",
  ],
  [
    "a date format that matches no date",
    SFTP,
    withStep({ function: "parse_date", params: { inputFormat: "yyyy" } }),
    "the input date format in a transform step of linkage key 1",
  ],
  [
    "a setting the step does not take",
    SFTP,
    withStep({ function: "trim_whitespace", params: { chars: "x" } }),
    "a setting Alcove does not have (chars) in a transform step of linkage " +
      "key 1. Delete every such setting, and any params line left empty, from " +
      "linkage_terms in your alcove.yaml, then invite again. If your partner " +
      "has an alcove.yaml for this exchange, they delete the same there.",
  ],
  [
    "a step that cannot be built",
    SFTP,
    withStep({ function: "pad_left" }),
    "a transform step cannot be built",
  ],
])(
  "an offline invite from a configuration holding %s makes no invitation",
  async (_label, connection, linkageTerms, named) => {
    const configFile = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configFile,
      YAML.stringify({ connection, linkage_terms: linkageTerms }),
    );
    const before = fs.readFileSync(configFile, "utf8");
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let exits: unknown[];
    try {
      await runToExit(() =>
        inviteHandler({
          _: [],
          $0: "alcove",
          args: [],
          "config-file": configFile,
          "key-file": path.join(dir, ".alcove.key"),
          "log-level": "info",
          record: false,
        } as unknown as Arguments),
      );
    } finally {
      exits = exit.mock.calls.map(([code]) => code);
      stdio.restore();
      exit.mockRestore();
    }

    expect(exits).toEqual([64]);
    expect(stdio.stderrWrites.join("")).toContain(named);
    expect(stdio.stdoutWrites.join("")).toBe("");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
  },
);
