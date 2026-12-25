import { describe, expect, test } from "vitest";

import { PARTNER_SIGNS } from "@alcove/core/consent/partnerSigns";

import {
  consoleHeldKeyNotice,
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

describe("what the page says of a key this side has", () => {
  const key = { name: "Harbor Clinic", fingerprint: "F" };
  const NOT_SHARED = /not a folder you share|is shared with your partner/;

  test("the console names its file, and warns only where the folder may be shared", () => {
    const over = (rendezvous: JobRendezvousConfig) =>
      consoleHeldKeyNotice(key, rendezvous, true).lines.join(" ");
    expect(over(APART)).toContain(".alcove-signing-identity.json in your");
    expect(over(APART)).not.toMatch(NOT_SHARED);
    expect(over(SHARED)).toContain("is shared with your partner");
    expect(over(UNCERTAIN)).toMatch(CHECK_FOLDER);
    expect(over(NO_ANSWER)).toMatch(CHECK_FOLDER);
  });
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
  const over = (channel: string): WorkingFolderSettingsAnswer => ({
    kind: "shown",
    settings: [
      { key: "connection.channel", source: "file", value: channel },
      {
        key: "linkage_terms.identity",
        source: "file",
        value: "Harbor Clinic",
      },
    ],
  });

  test("makes the key for the name the file states", () => {
    expect(keptConfigurationOffer(kept, settings, APART, false)).toMatchObject({
      makesKeyFor: "Harbor Clinic",
    });
  });

  test("makes the key over an SFTP file that keeps other remote folders", () => {
    const offer = keptConfigurationOffer(
      {
        ...kept,
        keptSettings: [{ setting: "folder", invitation: "/a", kept: "/b" }],
      },
      over("sftp"),
      APART,
      false,
    );
    expect(offer.makesKeyFor).toBe("Harbor Clinic");
    expect(offer.lines.join(" ")).not.toMatch(CHECK_FOLDER);
  });

  test.each([
    ["a file that exchanges over a shared folder", over("filedrop"), APART],
    ["the working folder maybe shared", settings, UNCERTAIN],
  ] as const)(
    "makes the key beside the line to check the folder first over %s",
    (_state, answer, rendezvous) => {
      const offer = keptConfigurationOffer(kept, answer, rendezvous, true);
      expect(offer.lines.join(" ")).toMatch(CHECK_FOLDER);
      expect(offer.makesKeyFor).toBe("Harbor Clinic");
    },
  );

  test.each([
    ["the working folder", SHARED, /mount of its own at \/rendezvous/],
    [
      "the working folder on Windows",
      { ...SHARED, onWindows: true },
      /JOB_RENDEZVOUS_DIR set to a folder that does not hold your key, input/,
    ],
    [
      "the account's folder",
      {
        ...APART,
        onWindows: true,
        accountSigningIdentity: {
          folder: "C:\\Users\\sam\\AppData\\Local\\alcove",
          fileName: "alcove-signing-identity.json",
          inSharedFolder: true,
          inSharedFolderUncertain: false,
          alsoInWorkingFolder: false,
        },
      },
      /JOB_RENDEZVOUS_DIR set to a folder that does not hold it, then/,
    ],
  ] as const)(
    "says a shared-folder run is refused while the key is in %s, which is shared",
    (_state, rendezvous, remedy) => {
      const offer = keptConfigurationOffer(
        kept,
        over("filedrop"),
        rendezvous,
        true,
      );
      const text = offer.lines.join(" ");
      expect(text).toContain("is shared with your partner");
      expect(text).toContain("refused while your key is there");
      expect(text).toMatch(remedy);
      expect(text).not.toMatch(CHECK_FOLDER);
      expect(offer.makesKeyFor).toBe("Harbor Clinic");
    },
  );

  test("says only that the folder is shared over another channel", () => {
    const offer = keptConfigurationOffer(kept, over("sftp"), SHARED, false);
    const text = offer.lines.join(" ");
    expect(text).toContain("is shared with your partner");
    expect(text).not.toMatch(
      /refused while your key|Start the console|mount of its own/,
    );
    expect(text).not.toMatch(CHECK_FOLDER);
    expect(offer.makesKeyFor).toBe("Harbor Clinic");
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
    ["no report on the shared folder yet", kept, over("filedrop"), undefined],
    ["no report on the shared folder", kept, settings, NO_ANSWER],
  ] as const)(
    "leaves the key to alcove config set over %s",
    (_state, configuration, answer, rendezvous) => {
      expect(
        keptConfigurationOffer(
          configuration as ReviewedKeptConfiguration,
          answer as WorkingFolderSettingsAnswer,
          rendezvous,
          true,
        ).makesKeyFor,
      ).toBeUndefined();
    },
  );
});
