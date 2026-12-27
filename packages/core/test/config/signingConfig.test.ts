import { describe, expect, test } from "vitest";

import {
  parseSigningConfig,
  safeParseSigningConfig,
} from "../../src/config/signing.ts";
import {
  NEWER_EXCHANGE_FILE_HINT,
  parseExchangeSpec,
  safeParseExchangeSpec,
} from "../../src/config/exchangeSpec.ts";

// A valid 43-character base64url SHA-256 fingerprint (from the checked-in
// signing-cert vectors).
const FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

describe("parseSigningConfig", () => {
  test("accepts each signing mode", () => {
    for (const mode of ["none", "certificate"] as const) {
      expect(parseSigningConfig({ mode }).mode).toBe(mode);
    }
  });

  test("camelizes snake_case keys from YAML/JSON", () => {
    const cfg = parseSigningConfig({
      mode: "certificate",
      identity_file: "/keys/id.json",
      partner_fingerprint: FINGERPRINT,
    });
    expect(cfg).toEqual({
      mode: "certificate",
      identityFile: "/keys/id.json",
      partnerFingerprint: FINGERPRINT,
    });
  });

  test.each(["x509", "session-derived"])(
    "rejects the mode %s, naming the two that work",
    (mode) => {
      const result = safeParseSigningConfig({ mode });
      expect(result.error?.issues.map(({ message }) => message)).toEqual([
        'Invalid option: expected one of "none"|"certificate"',
      ]);
    },
  );

  test("rejects a missing mode", () => {
    expect(safeParseSigningConfig({ identity_file: "/k.json" }).success).toBe(
      false,
    );
  });

  test("rejects a fingerprint of the wrong length", () => {
    expect(
      safeParseSigningConfig({
        mode: "certificate",
        partner_fingerprint: FINGERPRINT.slice(0, 42),
      }).success,
    ).toBe(false);
  });

  test("rejects a fingerprint with non-base64url characters", () => {
    expect(
      safeParseSigningConfig({
        mode: "certificate",
        partner_fingerprint: "+".repeat(43),
      }).success,
    ).toBe(false);
  });

  test("rejects a non-canonical last character that decodes to the same digest", () => {
    // The real fingerprint ends in "g"; "h", "i", "j" decode to the same 32
    // bytes (the last char's low 2 bits are unused), so without a canonical
    // constraint they would be accepted as equivalent pins. They must be
    // rejected so the pin string is a 1:1 image of the digest Alcove prints.
    for (const lastChar of ["h", "i", "j"]) {
      const nonCanonical = FINGERPRINT.slice(0, 42) + lastChar;
      expect(
        safeParseSigningConfig({
          mode: "certificate",
          partner_fingerprint: nonCanonical,
        }).success,
      ).toBe(false);
    }
    expect(
      safeParseSigningConfig({
        mode: "certificate",
        partner_fingerprint: FINGERPRINT,
      }).success,
    ).toBe(true);
  });
});

const baseSpec = {
  connection: {
    channel: "filedrop",
    path: "/tmp/drop",
  },
  linkage_terms: {
    version: "1.0.0",
    identity: "Party A",
    date: "2025-01-01",
    algorithm: "psi",
    output: { expects_output: true, share_with_partner: true },
    deduplicate: false,
    linkage_fields: [{ name: "ssn", type: "ssn" }],
    linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  },
};
describe("ExchangeSpec signing block", () => {
  test("parses a spec without a signing block", () => {
    const spec = parseExchangeSpec(baseSpec);
    expect(spec.signing).toBeUndefined();
  });

  test("parses and camelizes a spec with a signing block", () => {
    const spec = parseExchangeSpec({
      ...baseSpec,
      signing: {
        mode: "certificate",
        identity_file: "/run/secrets/alcove-signing-identity.json",
        partner_fingerprint: FINGERPRINT,
      },
    });
    expect(spec.signing).toEqual({
      mode: "certificate",
      identityFile: "/run/secrets/alcove-signing-identity.json",
      partnerFingerprint: FINGERPRINT,
    });
  });
});

describe("signing.receipt_output", () => {
  test.each(["receipt_output", "receiptOutput"])(
    "a spec holding signing.%s is refused as an unrecognized key of the block",
    (key) => {
      const raw = {
        ...baseSpec,
        signing: { mode: "certificate", [key]: "./r.json" },
      };
      const expected = [
        {
          code: "unrecognized_keys",
          path: ["signing"],
          message: `Unrecognized key: "${key}"` + NEWER_EXCHANGE_FILE_HINT,
        },
      ];
      expect(() => parseExchangeSpec(raw)).toThrow();
      const result = safeParseExchangeSpec(raw);
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error.issues).toMatchObject(expected);
    },
  );
});

// The replaced fingerprint v0.9.0-beta.2 kept beside the pin
// (docs/spec/EXCHANGE_FILE.md, "Removed settings").
describe("signing.partner_predecessor", () => {
  const signing = { mode: "certificate", partner_fingerprint: FINGERPRINT };
  const written = {
    fingerprint: "C".repeat(42) + "A",
    replaced_on: "2026-12-14",
  };

  test.each([
    ["as v0.9.0-beta.2 wrote it", written],
    ["with a member beyond the two", { ...written, signed_on: "2026-12-13" }],
    ["with no date", { fingerprint: written.fingerprint }],
    ["with neither value one", { fingerprint: "x", replaced_on: 14 }],
    ["as a bare string", "x"],
    ["as null", null],
  ])("%s is read past", (_case, predecessor) => {
    for (const format_version of [undefined, 1, 3, 4]) {
      const spec = parseExchangeSpec({
        ...(format_version !== undefined && { format_version }),
        ...baseSpec,
        signing: { ...signing, partner_predecessor: predecessor },
      });
      expect(spec.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: FINGERPRINT,
      });
    }
  });

  test("a key of the block no build has read is refused beside it", () => {
    const result = safeParseExchangeSpec({
      ...baseSpec,
      signing: {
        ...signing,
        partner_predecessor: written,
        partner_successor: written,
      },
    });
    expect(result.error?.issues).toMatchObject([
      {
        code: "unrecognized_keys",
        path: ["signing"],
        message:
          'Unrecognized key: "partner_successor"' + NEWER_EXCHANGE_FILE_HINT,
      },
    ]);
  });
});
