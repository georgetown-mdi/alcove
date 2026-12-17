import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";

import {
  getDefaultLinkageTerms,
  parseExchangeSpec,
  partnerPinConfirmed,
  parseSensitiveYaml,
  snakeizeKeys,
} from "@alcove/core";

import {
  persistAcceptedPartnerFingerprint,
  persistPartnerCertificateMove,
  persistPartnerFingerprint,
  persistPartnerPinConfirmed,
} from "../../src/config";
import { runsAcceptingSide } from "../../src/invitationProvisioning";
import { partnerCertificateConfirmationHandler } from "../../src/protocol";

// A pin no run has confirmed carries `signing.partner_fingerprint_confirmed:
// false`; each write that confirms one sets the key to `true` where the file
// holds it and adds it nowhere, since only an acceptance adds it and it marks
// the accepting side whatever its value. A confirmation write happens only
// against the unconfirmed pin it was asked to confirm
// (docs/spec/SIGNED_RECEIPT.md, "A pin a run has confirmed").

const PIN = "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg";
const OTHER = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-pin-confirm-"));
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(
  signingLines: Array<string>,
  mode = "certificate",
): string {
  const configPath = path.join(dir, "alcove.yaml");
  const terms = YAML.stringify({
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Agency A")),
  });
  fs.writeFileSync(
    configPath,
    [
      "# hand-authored config",
      "connection:",
      "  channel: filedrop",
      "  path: /srv/drop",
      "signing:",
      `  mode: ${mode} # signed receipts`,
      "  identity_file: /run/signing/alcove-signing-identity.json",
      ...signingLines,
      terms,
    ].join("\n"),
  );
  return configPath;
}

function signingOf(configPath: string) {
  return parseExchangeSpec(
    parseSensitiveYaml(fs.readFileSync(configPath, "utf8"), "alcove.yaml"),
  ).signing;
}

describe("persistPartnerPinConfirmed", () => {
  test("marks the unconfirmed pin it names confirmed, keeping the key and the operator's comments", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PIN}`,
      "  partner_fingerprint_confirmed: false",
    ]);
    expect(persistPartnerPinConfirmed(configPath, PIN)).toBe(true);
    expect(signingOf(configPath)).toEqual({
      mode: "certificate",
      identityFile: "/run/signing/alcove-signing-identity.json",
      partnerFingerprint: PIN,
      partnerFingerprintConfirmed: true,
    });
    const raw = fs.readFileSync(configPath, "utf8");
    expect(raw).toContain("# hand-authored config");
    expect(raw).toContain("mode: certificate # signed receipts");
  });

  test("confirms a mark written in its camelCase spelling", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PIN}`,
      "  partnerFingerprintConfirmed: false",
    ]);
    expect(persistPartnerPinConfirmed(configPath, PIN)).toBe(true);
    expect(signingOf(configPath)?.partnerFingerprintConfirmed).toBe(true);
    expect(fs.readFileSync(configPath, "utf8")).not.toContain(
      "partnerFingerprintConfirmed",
    );
  });

  test.each<[string, Array<string>, string]>([
    [
      "the pin on file is another fingerprint",
      [
        `  partner_fingerprint: ${OTHER}`,
        "  partner_fingerprint_confirmed: false",
      ],
      "certificate",
    ],
    [
      "the pin on file is already confirmed",
      [
        `  partner_fingerprint: ${PIN}`,
        "  partner_fingerprint_confirmed: true",
      ],
      "certificate",
    ],
    [
      "the file states no mark",
      [`  partner_fingerprint: ${PIN}`],
      "certificate",
    ],
    [
      "signing.mode is not certificate",
      [
        `  partner_fingerprint: ${PIN}`,
        "  partner_fingerprint_confirmed: false",
      ],
      "none",
    ],
    [
      "the file holds no pin",
      ["  partner_fingerprint_confirmed: false"],
      "certificate",
    ],
  ])("writes nothing where %s", (_name, lines, mode) => {
    const configPath = writeConfig(lines, mode);
    const before = fs.readFileSync(configPath, "utf8");
    expect(persistPartnerPinConfirmed(configPath, PIN)).toBe(false);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test("reports a missing file as not written, and does not throw", () => {
    expect(persistPartnerPinConfirmed(path.join(dir, "absent.yaml"), PIN)).toBe(
      false,
    );
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves a read-only configuration file unconfirmed and byte-identical (skipped as root)",
    () => {
      const configPath = writeConfig([
        `  partner_fingerprint: ${PIN}`,
        "  partner_fingerprint_confirmed: false",
      ]);
      fs.chmodSync(configPath, 0o444);
      const before = fs.readFileSync(configPath, "utf8");
      expect(persistPartnerPinConfirmed(configPath, PIN)).toBe(false);
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    },
  );
});

describe("the writes that confirm a pin mark it confirmed where the file holds the mark", () => {
  test("a first-contact pin is written confirmed", () => {
    const configPath = writeConfig(["  partner_fingerprint_confirmed: false"]);
    persistPartnerFingerprint(configPath, PIN);
    const signing = signingOf(configPath);
    expect(signing?.partnerFingerprint).toBe(PIN);
    expect(signing?.partnerFingerprintConfirmed).toBe(true);
  });

  test("a moved pin is written confirmed", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PIN}`,
      "  partner_fingerprint_confirmed: false",
    ]);
    expect(
      persistPartnerCertificateMove(
        configPath,
        { predecessor: PIN, successor: OTHER },
        "2026-12-16",
      ),
    ).toEqual({ recorded: true });
    const signing = signingOf(configPath);
    expect(signing?.partnerFingerprint).toBe(OTHER);
    expect(signing?.partnerFingerprintConfirmed).toBe(true);
  });

  test("neither adds the mark to an inviter's file, which keeps reading as the inviting side", () => {
    const firstContact = writeConfig([]);
    persistPartnerFingerprint(firstContact, PIN);
    expect(signingOf(firstContact)?.partnerFingerprint).toBe(PIN);
    expect(
      signingOf(firstContact)?.partnerFingerprintConfirmed,
    ).toBeUndefined();
    expect(
      persistPartnerCertificateMove(
        firstContact,
        { predecessor: PIN, successor: OTHER },
        "2026-12-16",
      ),
    ).toEqual({ recorded: true });
    const moved = signingOf(firstContact);
    expect(moved?.partnerFingerprint).toBe(OTHER);
    expect(moved?.partnerFingerprintConfirmed).toBeUndefined();
    expect(fs.readFileSync(firstContact, "utf8")).not.toContain(
      "partner_fingerprint_confirmed",
    );
    expect(runsAcceptingSide(moved)).toBe(false);
  });
});

describe("partnerCertificateConfirmationHandler", () => {
  function handler(configPath: string) {
    const debug: string[] = [];
    const record = partnerCertificateConfirmationHandler(configPath, {
      debug: (text: string) => debug.push(text),
    } as never);
    return { record, debug };
  }

  test("records the pin confirmed, logging nothing", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${PIN}`,
      "  partner_fingerprint_confirmed: false",
    ]);
    const { record, debug } = handler(configPath);
    record(PIN);
    expect(signingOf(configPath)?.partnerFingerprintConfirmed).toBe(true);
    expect(debug).toEqual([]);
  });

  test("a write that does not happen is logged at debug level only, and does not throw", () => {
    const configPath = writeConfig([
      `  partner_fingerprint: ${OTHER}`,
      "  partner_fingerprint_confirmed: false",
    ]);
    const before = fs.readFileSync(configPath, "utf8");
    const { record, debug } = handler(configPath);
    expect(() => record(PIN)).not.toThrow();
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    expect(debug).toHaveLength(1);
  });
});

// The trust step is withheld only where a pin is unconfirmed on the accepting
// side; the core's own table pins that decision
// (packages/core/test/records/partnerPinConfirmation.test.ts).
describe("runsAcceptingSide", () => {
  test("the seat an invitation run found decides it, whatever the file holds", () => {
    expect(runsAcceptingSide(undefined, "acceptor")).toBe(true);
    expect(
      runsAcceptingSide({ partnerFingerprintConfirmed: false }, "inviter"),
    ).toBe(false);
  });

  test.each([true, false])(
    "else a file stating the mark, here %s, is on the accepting side",
    (mark) => {
      const configPath = writeConfig([
        `  partner_fingerprint: ${PIN}`,
        `  partner_fingerprint_confirmed: ${mark}`,
      ]);
      expect(runsAcceptingSide(signingOf(configPath))).toBe(true);
    },
  );

  test("an acceptance's pin write into a kept file adds the mark, so its later runs are on the accepting side and hold the pin unconfirmed", () => {
    const configPath = writeConfig([`  partner_fingerprint: ${OTHER}`]);
    expect(runsAcceptingSide(signingOf(configPath))).toBe(false);
    expect(persistAcceptedPartnerFingerprint(configPath, PIN)).toBe("replaced");
    const signing = signingOf(configPath);
    expect(signing?.partnerFingerprint).toBe(PIN);
    expect(runsAcceptingSide(signing)).toBe(true);
    expect(partnerPinConfirmed(signing)).toBe(false);
  });

  test("a file stating no mark reads as confirmed and as the inviting side, both of which keep the trust step", () => {
    const configPath = writeConfig([`  partner_fingerprint: ${PIN}`]);
    const signing = signingOf(configPath);
    expect(runsAcceptingSide(signing)).toBe(false);
    expect(partnerPinConfirmed(signing)).toBe(true);
    expect(runsAcceptingSide(undefined)).toBe(false);
  });
});
