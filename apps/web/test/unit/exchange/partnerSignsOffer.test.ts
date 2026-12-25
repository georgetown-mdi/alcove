import { describe, expect, test } from "vitest";

import { PARTNER_SIGNS } from "@alcove/core/consent/partnerSigns";

import {
  consoleOfferLines,
  keptConfigurationOffer,
} from "@exchange/partnerSignsOfferModel";

import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

const APART: JobRendezvousConfig = {
  configured: true,
  sharesDataRoot: false,
  hasOwnSharedFolder: true,
};
const SHARED: JobRendezvousConfig = {
  ...APART,
  sharesDataRoot: true,
  sharesDataRootUncertain: false,
};
const UNCERTAIN: JobRendezvousConfig = {
  ...APART,
  sharesDataRoot: true,
  sharesDataRootUncertain: true,
};
const NO_ANSWER: JobRendezvousConfig = { configured: false, noAnswer: true };

const COPY_THERE = /copy it there/;
const CHECK_FOLDER = /not a folder you share with your partner/;

describe("what the console's offer says of the key", () => {
  test("names the place, to copy an earlier key to, apart from the shared folder", () => {
    const text = consoleOfferLines(APART, true).join(" ");
    expect(text).toContain(PARTNER_SIGNS);
    expect(text).toContain(".alcove-signing-identity.json in your working");
    expect(text).toMatch(COPY_THERE);
    expect(text).not.toMatch(CHECK_FOLDER);
  });

  test("asks to check the folder where the report leaves it uncertain", () => {
    expect(consoleOfferLines(UNCERTAIN, true).join(" ")).toMatch(CHECK_FOLDER);
  });

  test("says the folder is shared only where the report establishes it", () => {
    const shared = consoleOfferLines(SHARED, true).join(" ");
    expect(shared).toContain("is shared with your partner");
    expect(shared).not.toContain("cannot rule out");
    const unknown = consoleOfferLines(NO_ANSWER, true).join(" ");
    expect(unknown).toContain("cannot rule out");
    expect(unknown).not.toContain("is shared with your partner");
  });

  test.each([
    ["shared", SHARED],
    ["wrongly set", { configured: false, problem: "set twice" }],
    ["not answered for", NO_ANSWER],
    ["not reported", undefined],
  ] as const)(
    "never says to copy a key into a folder that is %s",
    (_state, rendezvous) => {
      const text = consoleOfferLines(rendezvous, true).join(" ");
      expect(text).not.toMatch(COPY_THERE);
      expect(text).toMatch(
        /does not make (your signing key|the key there) by itself/,
      );
    },
  );
});

describe("the offer over a kept alcove.yaml", () => {
  const kept: ReviewedKeptConfiguration = {
    secret: "stored",
    keptSettings: [],
    signing: { mode: "none" },
  };
  const stating = (value: string): WorkingFolderSettingsAnswer => ({
    kind: "shown",
    settings: [{ key: "linkage_terms.identity", source: "file", value }],
  });
  const settings = stating("Harbor Clinic");

  test("makes the key for the name the file states", () => {
    expect(keptConfigurationOffer(kept, settings, APART, false)).toMatchObject({
      makesKeyFor: "Harbor Clinic",
    });
  });

  test.each([
    ["no settings answered", kept, { kind: "unavailable" }, APART],
    ["a blank name", kept, stating(" "), APART],
    [
      "a key file the file names",
      { ...kept, signing: { mode: "none", identityFile: "key.json" } },
      settings,
      APART,
    ],
    [
      "a shared folder of the file's own",
      {
        ...kept,
        keptSettings: [{ setting: "folder", invitation: "/a", kept: "/b" }],
      },
      settings,
      APART,
    ],
    ["the working folder shared", kept, settings, SHARED],
    ["the working folder maybe shared", kept, settings, UNCERTAIN],
    ["no report on the shared folder", kept, settings, NO_ANSWER],
  ] as const)(
    "leaves the key to alcove config set over %s",
    (_state, over, answer, rendezvous) => {
      expect(
        keptConfigurationOffer(
          over as ReviewedKeptConfiguration,
          answer as WorkingFolderSettingsAnswer,
          rendezvous,
          true,
        ).makesKeyFor,
      ).toBeUndefined();
    },
  );
});
