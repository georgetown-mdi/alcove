import path from "node:path";

import { expect, test } from "vitest";
import { generateSigningIdentity } from "@alcove/core/records/signingIdentity";
import { commandsToCopyBeneath } from "@alcove/errors/commandsToCopy";
import { configFileArgument } from "@alcove/party-files/commandLine";

import { keptKeyNameCheck } from "../../../src/commands/acceptSigning";
import { sampleTerms } from "../../invitationDisplayTestSupport";
import { pathAsShellWord } from "../../platformPaths";

const configPath = path.resolve("alcove.yaml");
const keyPath = path.resolve("signing-identity.json");

const NEW_PATH = "alcove signing fingerprint --identity-file PATH --identity";

test.each([
  { identityFile: keyPath, supplied: undefined, command: NEW_PATH },
  {
    identityFile: keyPath,
    supplied: "Agency Y",
    command: `alcove signing fingerprint${configFileArgument(configPath)} --force --identity`,
  },
  { identityFile: undefined, supplied: undefined, command: NEW_PATH },
  { identityFile: undefined, supplied: "Agency Y", command: NEW_PATH },
])(
  "a kept configuration's key at $identityFile for another name, --identity $supplied, is refused with the command that makes one",
  async ({ identityFile, supplied, command }) => {
    const check = keptKeyNameCheck({
      kept: {
        connection: { channel: "filedrop", path: "/shared" },
        linkageTerms: sampleTerms("Agency B"),
        signing: { mode: "certificate", identityFile },
      },
      keyPath,
      configPath,
      suppliedIdentity: supplied,
    });
    const name = supplied ?? "Agency B";
    const { certificate } = await generateSigningIdentity("Agency Z");
    let refusal: unknown;
    try {
      check(certificate, undefined);
    } catch (error) {
      refusal = error;
    }
    expect(commandsToCopyBeneath(refusal)).toBe(
      `  ${command}=${pathAsShellWord(name)}`,
    );
    const own = await generateSigningIdentity(name);
    expect(() => check(own.certificate, undefined)).not.toThrow();
  },
);
