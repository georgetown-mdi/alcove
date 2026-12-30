import { describe, expect, test } from "vitest";

import {
  DIRECT_DIRECTORY_DOT_SEGMENT_REQUIREMENT,
  EMPTY_PASSPHRASE_PASTE,
  EMPTY_SFTP_FORM,
  KEYBOARD_INTERACTIVE_REQUIRES_PASSWORD,
  PASSPHRASE_REQUIRES_PRIVATE_KEY,
  acceptorSftpLocator,
  buildAuthoringRequest,
  credentialSourceError,
  directDirectoryRootRequirement,
  sameSftpServer,
  sftpDirectoriesMismatch,
  sftpFieldsBlankedByPrefill,
  sftpFormError,
  sftpFormErrors,
  sftpFormFromConnection,
  sftpFormFromLocator,
  withFingerprintsOfItsServer,
  withLocatorDirectories,
  withPastedAddress,
} from "@console/sftpConnectionForm";
import {
  SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
  SPLIT_DIRECTORY_DISTINCT_REQUIREMENT,
  SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
} from "@psi/sftpServerFields";
import { sftpDirectoriesMismatchMessage } from "@console/SftpAuthoringForm";

import type {
  SftpConnectionFormValues,
  SftpCredentialMethod,
  SftpCredentialSource,
  SftpEndpointLocator,
  SftpFormField,
  SftpFormWithHeldFingerprints,
} from "@console/sftpConnectionForm";

// A valid literal OpenSSH SHA256 host-key fingerprint (matches the library's
// regex).
const FINGERPRINT = `SHA256:${"A".repeat(43)}`;

/** A minimal savable form: required fields plus a picked credential file. */
function validForm(
  overrides: Partial<SftpConnectionFormValues> = {},
): SftpConnectionFormValues {
  return {
    ...EMPTY_SFTP_FORM,
    host: "sftp.partner.example",
    username: "linkage",
    hostKeyFingerprint: FINGERPRINT,
    source: { kind: "mount", mount: "secrets", subPath: ["partner-password"] },
    ...overrides,
  };
}

const formError = (values: SftpConnectionFormValues) => sftpFormError(values);
const authoringRequest = (values: SftpConnectionFormValues) =>
  buildAuthoringRequest(values);

describe("withPastedAddress", () => {
  test("fills the host, port, user and directory fields the address states", () => {
    expect(
      withPastedAddress(EMPTY_SFTP_FORM, {
        host: "sftp.example.gov",
        port: "2022",
        username: "linkage",
        directory: "/drop",
      }),
    ).toEqual({
      ...EMPTY_SFTP_FORM,
      host: "sftp.example.gov",
      port: "2022",
      username: "linkage",
      remoteDirectory: "/drop",
    });
  });

  test("keeps every field the address does not state", () => {
    const values = validForm({ port: "2022", remoteDirectory: "/drop" });
    expect(withPastedAddress(values, { host: "sftp.example.gov" })).toEqual({
      ...values,
      host: "sftp.example.gov",
    });
  });
});

describe("sftpFormErrors", () => {
  test("names every field to correct, once each, and the first is sftpFormError", () => {
    const values: SftpConnectionFormValues = {
      ...EMPTY_SFTP_FORM,
      port: "0",
      outboundDirectory: "",
    };
    const errors = sftpFormErrors(values);
    expect(errors.map(({ field }) => field)).toEqual([
      "host",
      "username",
      "outboundDirectory",
      "port",
      "hostKeyFingerprint",
      "credential",
    ]);
    expect(sftpFormError(values)).toEqual(errors[0]);
  });

  test("is empty for a form that can be saved", () => {
    expect(sftpFormErrors(validForm())).toEqual([]);
  });
});

describe("sftpFormError", () => {
  test("no error for a savable form", () => {
    expect(formError(validForm())).toBeUndefined();
  });

  test("requires host and username", () => {
    expect(formError(validForm({ host: "  " }))?.field).toBe("host");
    expect(formError(validForm({ username: "" }))?.field).toBe("username");
  });

  test("rejects a host holding a URL, userinfo, a path, or whitespace", () => {
    for (const host of [
      "sftp://user:pw@host",
      "user:pw@host",
      "sftp.example.org/drop",
      "sftp .example.org",
    ]) {
      const error = formError(validForm({ host }));
      expect(error?.field).toBe("host");
    }
  });

  test("accepts a bare hostname, an IPv4, and a bracketed IPv6 literal", () => {
    for (const host of ["sftp.example.org", "10.0.0.5", "[2001:db8::1]"]) {
      expect(formError(validForm({ host }))).toBeUndefined();
    }
  });

  test("bounds an optional port", () => {
    expect(formError(validForm({ port: "70000" }))?.field).toBe("port");
    expect(formError(validForm({ port: "-1" }))?.field).toBe("port");
    expect(formError(validForm({ port: "0" }))?.field).toBe("port");
    expect(formError(validForm({ port: "22" }))).toBeUndefined();
  });

  test.each(["1e1", "0x16", "22.0", "+22"])(
    "refuses the port %s, which is not decimal digits",
    (port) => {
      expect(formError(validForm({ port }))).toEqual({
        field: "port",
        message: "Enter a port number between 1 and 65535.",
      });
      expect(authoringRequest(validForm({ port }))).toBeUndefined();
    },
  );

  test("requires a literal host-key fingerprint", () => {
    const missing = formError(validForm({ hostKeyFingerprint: "" }));
    expect(missing?.field).toBe("hostKeyFingerprint");
    expect(missing?.message).toBe("Enter the server fingerprint.");
  });

  test("names the signing-fingerprint confusion", () => {
    // A 43-char base64url value with no SHA256: prefix is a signing fingerprint.
    const error = formError(validForm({ hostKeyFingerprint: "A".repeat(43) }));
    expect(error?.field).toBe("hostKeyFingerprint");
    expect(error?.message).toContain("signing fingerprint");
  });

  test("rejects a malformed fingerprint with the SHA256 format hint", () => {
    const error = formError(
      validForm({ hostKeyFingerprint: "SHA256:not-canonical" }),
    );
    expect(error?.field).toBe("hostKeyFingerprint");
    expect(error?.message).toContain("SHA256:");
    // The only entry is the whole field, so no position is named.
    expect(error?.message).not.toMatch(/^Fingerprint 1/);
  });

  test("a lone @-file fingerprint gets the literal-fingerprint wording", () => {
    const error = formError(
      validForm({ hostKeyFingerprint: "@/run/secrets/host.fp" }),
    );
    expect(error?.field).toBe("hostKeyFingerprint");
    expect(error?.message).toBe(
      "Enter a literal fingerprint, not an @-file reference.",
    );
  });

  describe("a rotation list of fingerprints", () => {
    const next = `SHA256:${"B".repeat(42)}A`;

    test("is sent as a list, whichever separator the operator used", () => {
      for (const written of [
        `${FINGERPRINT}, ${next}`,
        `${FINGERPRINT} ${next}`,
        ` ${FINGERPRINT},${next}, `,
      ])
        expect(
          authoringRequest(validForm({ hostKeyFingerprint: written }))
            ?.hostKeyFingerprint,
        ).toEqual([FINGERPRINT, next]);
    });

    test("one fingerprint is sent as one value", () => {
      expect(
        authoringRequest(validForm({ hostKeyFingerprint: ` ${FINGERPRINT} ` }))
          ?.hostKeyFingerprint,
      ).toBe(FINGERPRINT);
    });

    test("one malformed entry blocks the save, named by position and start", () => {
      const error = formError(
        validForm({ hostKeyFingerprint: `${FINGERPRINT}, SHA256:short` }),
      );
      expect(error?.field).toBe("hostKeyFingerprint");
      expect(error?.message).toMatch(/^Fingerprint 2 \(SHA256:short\): /);
      expect(error?.message).toContain("SHA256: form");
    });

    test("a long bad entry is named by its first characters only", () => {
      const long = `SHA256:${"C".repeat(60)}`;
      const error = formError(
        validForm({ hostKeyFingerprint: `${long} ${FINGERPRINT}` }),
      );
      expect(error?.message).toMatch(
        /^Fingerprint 1 \(SHA256:CCCCCCCCC\.\.\.\): /,
      );
      expect(error?.message).not.toContain(long);
    });

    test("an @-file entry gets the literal-fingerprint wording", () => {
      const error = formError(
        validForm({
          hostKeyFingerprint: `${FINGERPRINT}, @/run/secrets/host.fp`,
        }),
      );
      expect(error?.message).toMatch(
        /^Fingerprint 2 \(@\/run\/secrets\/ho\.\.\.\): /,
      );
      expect(error?.message).toContain(
        "a literal fingerprint, not an @-file reference",
      );
    });

    test("a direct exchange takes every fingerprint listed", () => {
      const values = validForm({
        hostKeyFingerprint: `${FINGERPRINT}, ${next}`,
      });
      expect(sftpFormError(values, true)).toBeUndefined();
      expect(buildAuthoringRequest(values, true)?.hostKeyFingerprint).toEqual([
        FINGERPRINT,
        next,
      ]);
    });
  });

  test("requires a credential source", () => {
    expect(formError(validForm({ source: undefined }))?.field).toBe(
      "credential",
    );
    expect(
      formError(
        validForm({ source: { kind: "mount", mount: "secrets", subPath: [] } }),
      )?.field,
    ).toBe("credential");
  });

  test("a typed reference must be an @path", () => {
    const error = formError(
      validForm({ source: { kind: "path", ref: "/run/secrets/key" } }),
    );
    expect(error?.field).toBe("credential");
    expect(error?.message).toBe(
      "Type an @ and the file's absolute path, as in the example above this " +
        "box.",
    );
    expect(
      formError(
        validForm({ source: { kind: "path", ref: "@/run/secrets/key" } }),
      ),
    ).toBeUndefined();
  });

  test("accepts a pasted value as the credential source", () => {
    expect(
      formError(validForm({ source: { kind: "raw", value: "hunter2" } })),
    ).toBeUndefined();
  });

  test.each<[string, SftpCredentialSource | undefined]>([
    ["none", undefined],
    ["a typed @path", { kind: "path", ref: "@/run/secrets/key.pass" }],
    ["a chosen file", { kind: "mount", mount: "secrets", subPath: ["pass"] }],
    ["a pasted value", { kind: "raw", value: "hunter2" }],
  ])("a private key takes %s as its passphrase", (_name, passphrase) => {
    expect(
      formError(validForm({ method: "private_key", passphrase })),
    ).toBeUndefined();
  });

  test("a typed passphrase that is no @path is refused as a typed credential is", () => {
    const typed = { kind: "path", ref: "hunter2" } as const;
    expect(
      formError(validForm({ method: "private_key", passphrase: typed })),
    ).toEqual({ field: "passphrase", message: credentialSourceError(typed) });
  });

  test("an opened, empty passphrase paste is asked about under a private key and ignored under a password", () => {
    const passphrase = { kind: "raw", value: "" } as const;
    expect(formError(validForm({ method: "private_key", passphrase }))).toEqual(
      { field: "passphrase", message: EMPTY_PASSPHRASE_PASTE },
    );
    const underPassword = validForm({ method: "password", passphrase });
    expect(formError(underPassword)).toBeUndefined();
    expect(authoringRequest(underPassword)).not.toHaveProperty(
      "privateKeyPassphrase",
    );
  });
});

describe("sftpFormError (credential combination, the library's rules)", () => {
  /** One combination the two companion controls and the sign-in method can
   * reach: the method, whether a passphrase is set, whether keyboard-interactive
   * is armed, and the field a blocking error lands on (`undefined` where the
   * combination is coherent). */
  type Combination = readonly [
    SftpCredentialMethod,
    boolean,
    boolean,
    SftpFormField | undefined,
  ];

  /** All eight of them. The library owns which are coherent; what this pins is
   * that each incoherent one is REFUSED on the control that resolves it rather
   * than passed through and discarded. */
  const COMBINATIONS: ReadonlyArray<Combination> = [
    ["password", false, false, undefined],
    ["password", false, true, undefined],
    ["password", true, false, "passphrase"],
    ["password", true, true, "passphrase"],
    ["private_key", false, false, undefined],
    ["private_key", false, true, "keyboardInteractive"],
    ["private_key", true, false, undefined],
    ["private_key", true, true, "keyboardInteractive"],
  ];

  const formFor = ([method, passphrase, keyboardInteractive]: Combination) =>
    validForm({
      method,
      passphrase: passphrase
        ? { kind: "path", ref: "@/run/secrets/key.pass" }
        : undefined,
      keyboardInteractive,
    });

  test("every combination draws the verdict it is labelled with", () => {
    for (const combination of COMBINATIONS)
      expect([
        ...combination.slice(0, 3),
        formError(formFor(combination))?.field,
      ]).toEqual([...combination]);
  });

  test("every refusal is worded in the console's own controls", () => {
    // An unmapped library verdict falls through in the library's words on the
    // credential field, naming a configuration key the console never shows; the
    // console's own wording is what every refused combination must reach.
    const messages = [
      PASSPHRASE_REQUIRES_PRIVATE_KEY,
      KEYBOARD_INTERACTIVE_REQUIRES_PASSWORD,
    ];
    for (const combination of COMBINATIONS) {
      if (combination[3] === undefined) continue;
      const message = formError(formFor(combination))?.message ?? "";
      expect([...combination.slice(0, 3), messages.includes(message)]).toEqual([
        ...combination.slice(0, 3),
        true,
      ]);
      expect(message).not.toContain("privateKeyPassphrase");
      expect(message).not.toContain("keyboard_interactive");
    }
  });

  test("a passphrase set against a password sign-in blocks the save", () => {
    // The silent-drop shape: the operator typed a passphrase, then moved the
    // sign-in method. The request must not be built without it.
    const values = validForm({
      method: "password",
      passphrase: { kind: "path", ref: "@/run/secrets/key.pass" },
    });
    expect(formError(values)?.message).toBe(PASSPHRASE_REQUIRES_PRIVATE_KEY);
    expect(authoringRequest(values)).toBeUndefined();
  });

  test("keyboard-interactive against a private key blocks the save", () => {
    const values = validForm({
      method: "private_key",
      source: { kind: "path", ref: "@/run/secrets/id" },
      keyboardInteractive: true,
    });
    expect(formError(values)?.message).toBe(
      KEYBOARD_INTERACTIVE_REQUIRES_PASSWORD,
    );
    expect(authoringRequest(values)).toBeUndefined();
  });

  test("the combination is answered before the reference format", () => {
    // A passphrase that is neither an @path nor allowed under this method draws
    // the rule that explains why it does not belong, not a format complaint.
    expect(
      formError(
        validForm({
          method: "password",
          passphrase: { kind: "path", ref: "junk" },
        }),
      )?.message,
    ).toBe(PASSPHRASE_REQUIRES_PRIVATE_KEY);
  });
});

describe("sftpFormError (split inbound/outbound directories)", () => {
  /** A form naming both halves of a split remote directory. */
  const splitForm = (
    overrides: Partial<SftpConnectionFormValues> = {},
  ): SftpConnectionFormValues =>
    validForm({
      remoteDirectory: "/exchange/in",
      outboundDirectory: "/exchange/out",
      ...overrides,
    });

  test("accepts a split pair and one shared directory", () => {
    expect(formError(splitForm())).toBeUndefined();
    expect(
      formError(validForm({ remoteDirectory: "/exchange" })),
    ).toBeUndefined();
  });

  test("rejects two directories that resolve to the same one, in the console's words", () => {
    for (const outboundDirectory of [
      "/exchange/in",
      "/exchange/in/",
      "/exchange/./in",
      "/exchange//in",
    ]) {
      const error = formError(splitForm({ outboundDirectory }));
      expect(error?.field).toBe("outboundDirectory");
      expect(error?.message).toBe(SPLIT_DIRECTORY_DISTINCT_REQUIREMENT);
    }
  });

  test("an outbound directory with no inbound one lands on the empty inbound field", () => {
    // The empty half is the one to fill, so the error attaches there rather than
    // to the field the operator already filled.
    const error = formError(
      validForm({ remoteDirectory: "", outboundDirectory: "/exchange/out" }),
    );
    expect(error?.field).toBe("remoteDirectory");
    expect(error?.message).toBe(SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT);
  });

  test.each([
    ["an exchange", false],
    ["a quick exchange", true],
  ])(
    "separate folders with a blank outbound one block the save of %s",
    (_label, directExchange) => {
      for (const remoteDirectory of ["", "/exchange"])
        for (const outboundDirectory of ["", "  "]) {
          const values = validForm({ remoteDirectory, outboundDirectory });
          expect(sftpFormError(values, directExchange)).toEqual({
            field: "outboundDirectory",
            message: SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
          });
          expect(buildAuthoringRequest(values, directExchange)).toBeUndefined();
        }
    },
  );

  test("no split-directory message shows a configuration key the form never names", () => {
    // The library decides WHEN a pair is wrong and words its rules over
    // `inbound_path` and `outbound_path`; the form maps each verdict to its own
    // labels, and an unmapped one falls through in the library's words. Driving
    // every pair shape this form can compose holds that mapping complete: a
    // library rewording lands here as a snake_case key in front of an operator.
    const shapes: Array<Partial<SftpConnectionFormValues>> = [
      { remoteDirectory: "/exchange/in", outboundDirectory: "" },
      { remoteDirectory: "", outboundDirectory: "/exchange/out" },
      { remoteDirectory: "/exchange/in", outboundDirectory: "/exchange/in" },
      { remoteDirectory: "/exchange/in", outboundDirectory: "/exchange/./in" },
      { remoteDirectory: "/exchange/in", outboundDirectory: "relative/out" },
      { remoteDirectory: "/exchange/in", outboundDirectory: "/exchange/out" },
    ];
    for (const shape of shapes) {
      const message = formError(validForm(shape))?.message;
      if (message === undefined) continue;
      expect(message).not.toContain("inbound_path");
      expect(message).not.toContain("outbound_path");
      expect(message).not.toContain("server.path");
    }
  });
});

describe("sftpFormError (a direct exchange's remote directory)", () => {
  test.each([
    ["a . segment", "/exchange/./in", DIRECT_DIRECTORY_DOT_SEGMENT_REQUIREMENT],
    [
      "a .. segment",
      "exchange/../in",
      DIRECT_DIRECTORY_DOT_SEGMENT_REQUIREMENT,
    ],
    ["the root /", " / ", directDirectoryRootRequirement(false)],
  ])(
    "refuses %s on the remote-directory field and builds no request",
    (_label, remoteDirectory, message) => {
      const values = validForm({ remoteDirectory });
      expect(sftpFormError(values, true)).toEqual({
        field: "remoteDirectory",
        message,
      });
      expect(buildAuthoringRequest(values, true)).toBeUndefined();
    },
  );

  test("an exchange-mode connection keeps every directory shape", () => {
    for (const remoteDirectory of ["/exchange/./in", "exchange/../in", "/"])
      expect(formError(validForm({ remoteDirectory }))).toBeUndefined();
  });

  test("accepts a blank, relative, or absolute directory", () => {
    for (const remoteDirectory of ["", "exchange/in", "/exchange/in", "..."])
      expect(
        sftpFormError(validForm({ remoteDirectory }), true),
      ).toBeUndefined();
  });

  test("the inbound half of a split names no blank alternative", () => {
    const values = validForm({
      remoteDirectory: "/",
      outboundDirectory: "/exchange/out",
    });
    expect(sftpFormError(values, true)).toEqual({
      field: "remoteDirectory",
      message: directDirectoryRootRequirement(true),
    });
  });

  test("the outbound half travels as a flag and keeps a . segment", () => {
    const values = validForm({
      remoteDirectory: "/exchange/in",
      outboundDirectory: "/exchange/./out",
    });
    expect(sftpFormError(values, true)).toBeUndefined();
  });
});

describe("buildAuthoringRequest", () => {
  test("builds a mountRef credential from a picked file", () => {
    const body = authoringRequest(
      validForm({
        port: "2022",
        remoteDirectory: "/drop",
        source: {
          kind: "mount",
          mount: "secrets",
          subPath: [".ssh", "id_ed25519"],
        },
        method: "private_key",
      }),
    );
    expect(body).toEqual({
      host: "sftp.partner.example",
      port: 2022,
      username: "linkage",
      path: "/drop",
      hostKeyFingerprint: FINGERPRINT,
      credential: {
        kind: "mountRef",
        mount: "secrets",
        subPath: [".ssh", "id_ed25519"],
        credType: "private_key",
      },
    });
  });

  test("builds a folder mountRef credential from a file picked in the working folder", () => {
    const body = authoringRequest(
      validForm({
        source: {
          kind: "mount",
          mount: "folder",
          subPath: ["sftp-password.txt"],
        },
      }),
    );
    expect(body?.credential).toEqual({
      kind: "mountRef",
      mount: "folder",
      subPath: ["sftp-password.txt"],
      credType: "password",
    });
  });

  test("builds a typed ref credential and its typed passphrase", () => {
    const body = authoringRequest(
      validForm({
        method: "private_key",
        source: { kind: "path", ref: "@/run/secrets/id" },
        passphrase: { kind: "path", ref: " @/run/secrets/id.pass " },
      }),
    );
    expect(body?.credential).toEqual({
      kind: "ref",
      ref: "@/run/secrets/id",
      credType: "private_key",
    });
    expect(body?.privateKeyPassphrase).toEqual({
      kind: "ref",
      ref: "@/run/secrets/id.pass",
    });
  });

  test("states a chosen passphrase file as a locator and a pasted one untrimmed", () => {
    const passphraseSent = (passphrase: SftpCredentialSource) =>
      authoringRequest(validForm({ method: "private_key", passphrase }))
        ?.privateKeyPassphrase;
    expect(
      passphraseSent({ kind: "mount", mount: "folder", subPath: ["a", "b"] }),
    ).toEqual({ kind: "mountRef", mount: "folder", subPath: ["a", "b"] });
    expect(passphraseSent({ kind: "raw", value: " two words " })).toEqual({
      kind: "raw",
      value: " two words ",
    });
  });

  test("includes an armed keyboard-interactive toggle", () => {
    const body = authoringRequest(validForm({ keyboardInteractive: true }));
    expect(body?.keyboardInteractive).toBe(true);
    expect(body?.credential).toEqual({
      kind: "mountRef",
      mount: "secrets",
      subPath: ["partner-password"],
      credType: "password",
    });
  });

  test("builds a raw credential from a pasted value, untrimmed", () => {
    const body = authoringRequest(
      validForm({ source: { kind: "raw", value: "  spaced-secret  " } }),
    );
    expect(body?.credential).toEqual({
      kind: "raw",
      value: "  spaced-secret  ",
      credType: "password",
    });
  });

  test("omits an absent port, remote directory, passphrase, and toggle", () => {
    const body = authoringRequest(validForm());
    expect(body?.port).toBeUndefined();
    expect(body?.path).toBeUndefined();
    expect(body?.privateKeyPassphrase).toBeUndefined();
    expect(body?.keyboardInteractive).toBeUndefined();
  });

  test("returns undefined for an invalid form", () => {
    expect(authoringRequest(validForm({ host: "" }))).toBeUndefined();
  });

  test("a named outbound directory sends the pair, never the single path", () => {
    const body = authoringRequest(
      validForm({
        remoteDirectory: "/exchange/in",
        outboundDirectory: "/exchange/out",
      }),
    );
    expect(body?.inboundPath).toBe("/exchange/in");
    expect(body?.outboundPath).toBe("/exchange/out");
    expect(body?.path).toBeUndefined();
  });

  test("one folder sends the single shared path", () => {
    const body = authoringRequest(
      validForm({
        remoteDirectory: "/exchange",
        outboundDirectory: undefined,
      }),
    );
    expect(body?.path).toBe("/exchange");
    expect(body?.inboundPath).toBeUndefined();
    expect(body?.outboundPath).toBeUndefined();
  });

  test("a probe-filled fingerprint flows through identically to a typed one", () => {
    // Probe-to-fill sets hostKeyFingerprint via the SAME update() path typing uses,
    // so the required-pin check and the request build are untouched: a form left
    // without a pin is unsavable, and filling it (as the probe does) produces the
    // exact request a typed pin would -- no separate submit path exists.
    const withoutPin = validForm({ hostKeyFingerprint: "" });
    expect(formError(withoutPin)?.field).toBe("hostKeyFingerprint");
    expect(authoringRequest(withoutPin)).toBeUndefined();

    const probeFilled = { ...withoutPin, hostKeyFingerprint: FINGERPRINT };
    expect(formError(probeFilled)).toBeUndefined();
    expect(authoringRequest(probeFilled)).toEqual(
      authoringRequest(validForm()),
    );
    expect(authoringRequest(probeFilled)?.hostKeyFingerprint).toBe(FINGERPRINT);
  });
});

describe("sftpFormFromLocator (accept-side pre-fill)", () => {
  test("pre-fills ONLY host/port/path; credential and fingerprint stay empty", () => {
    const seeded = sftpFormFromLocator({
      host: "sftp.partner.example",
      port: 2022,
      path: "/drop",
    });
    // The partner-supplied locator pre-fills the three locator fields...
    expect(seeded.host).toBe("sftp.partner.example");
    expect(seeded.port).toBe("2022");
    expect(seeded.remoteDirectory).toBe("/drop");
    // ...and NOTHING else: the operator supplies the username, fingerprint, and
    // credential. No invitation field can populate a credential or the fingerprint.
    expect(seeded.username).toBe("");
    expect(seeded.hostKeyFingerprint).toBe("");
    expect(seeded.source).toBeUndefined();
    expect(seeded.passphrase).toBeUndefined();
    expect(seeded.method).toBe("password");
  });

  test("omits an absent port and path", () => {
    const seeded = sftpFormFromLocator({ host: "sftp.partner.example" });
    expect(seeded.port).toBe("");
    expect(seeded.remoteDirectory).toBe("");
  });

  test("pre-fills a pair as inbound and outbound directories", () => {
    const seeded = sftpFormFromLocator({
      host: "sftp.partner.example",
      inboundPath: "/exchange/to-b",
      outboundPath: "/exchange/to-a",
    });
    expect(seeded.remoteDirectory).toBe("/exchange/to-b");
    expect(seeded.outboundDirectory).toBe("/exchange/to-a");
  });

  test.each(["/drop\u001b[2J", "/drop\u202e", "sftp\u0007.example"])(
    "leaves a field blank whose invitation text holds a control or direction character (%j)",
    (text) => {
      const seeded = sftpFormFromLocator({ host: text, path: text });
      expect(seeded.host).toBe("");
      expect(seeded.remoteDirectory).toBe("");
    },
  );

  test("keeps a directory written in non-ASCII letters", () => {
    expect(
      sftpFormFromLocator({
        host: "sftp.partner.example",
        path: "/donn\u00e9es",
      }).remoteDirectory,
    ).toBe("/donn\u00e9es");
  });

  test.each([
    ["a zero-width space", "sftp\u200b.partner.example"],
    ["a left-to-right mark", "sftp.partner.example\u200e"],
    ["a non-ASCII letter", "sftp.p\u0430rtner.example"],
  ])("leaves the host blank where it holds %s", (_label, host) => {
    expect(sftpFormFromLocator({ host }).host).toBe("");
  });

  test.each([
    ["a zero-width space", "/drop\u200b"],
    ["a zero-width joiner", "/dr\u200dop"],
    ["a byte order mark", "\ufeff/drop"],
    ["a line separator", "/dr\u2028op"],
    ["a paragraph separator", "/drop\u2029"],
  ])("leaves a directory blank where it holds %s", (_label, directory) => {
    const seeded = sftpFormFromLocator({
      host: "sftp.partner.example",
      inboundPath: directory,
      outboundPath: directory,
    });
    expect(seeded.remoteDirectory).toBe("");
    expect(seeded.outboundDirectory).toBe("");
  });

  test.each([
    ["a trailing space", "/data "],
    ["a leading space", " /data"],
    ["a trailing no-break space", "/data\u00a0"],
    ["a leading tab", "\t/data"],
    ["a lone high surrogate", "/dr\uD800op"],
    ["a lone low surrogate", "/dr\uDC00op"],
  ])("leaves a directory blank where it holds %s", (_label, directory) => {
    const seeded = sftpFormFromLocator({
      host: "sftp.partner.example",
      inboundPath: directory,
      outboundPath: directory,
    });
    expect(seeded.remoteDirectory).toBe("");
    expect(seeded.outboundDirectory).toBe("");
  });

  test.each([
    ["a hangul filler", "/data\u3164"],
    ["a combining grapheme joiner", "/da\u034fta"],
    ["a variation selector", "/data\ufe0f"],
  ])(
    "leaves a directory blank and reports it where it holds %s",
    (_label, directory) => {
      const locator = { host: "sftp.partner.example", path: directory };
      expect(sftpFormFromLocator(locator).remoteDirectory).toBe("");
      expect(sftpFieldsBlankedByPrefill(locator)).toEqual(["remoteDirectory"]);
    },
  );

  test("pre-fills a directory holding a symbol drawn as a blank (the stated limit)", () => {
    const locator = { host: "sftp.partner.example", path: "/data\u2800" };
    expect(sftpFormFromLocator(locator).remoteDirectory).toBe("/data\u2800");
    expect(sftpFieldsBlankedByPrefill(locator)).toEqual([]);
  });

  test("pre-fills a directory with a composed accented letter and reports nothing blank", () => {
    const locator = { host: "sftp.partner.example", path: "/donn\u00e9es" };
    expect(sftpFormFromLocator(locator).remoteDirectory).toBe("/donn\u00e9es");
    expect(sftpFieldsBlankedByPrefill(locator)).toEqual([]);
  });

  test("pre-fills the host trimmed", () => {
    expect(
      sftpFormFromLocator({ host: "\u00a0sftp.partner.example " }).host,
    ).toBe("sftp.partner.example");
  });

  const SAVE_CASES: Array<
    [
      string,
      SftpEndpointLocator,
      string,
      string,
      string | undefined,
      Array<string>,
    ]
  > = [
    [
      "a plain host and directory",
      { host: "sftp.partner.example", path: "/drop" },
      "sftp.partner.example",
      "/drop",
      undefined,
      [],
    ],
    [
      "a pair",
      {
        host: "sftp.partner.example",
        inboundPath: "/exchange/to-b",
        outboundPath: "/exchange/to-a",
      },
      "sftp.partner.example",
      "/exchange/to-b",
      "/exchange/to-a",
      [],
    ],
    [
      "a host with a trailing space",
      { host: "sftp.partner.example ", path: "/drop" },
      "sftp.partner.example",
      "/drop",
      undefined,
      [],
    ],
    [
      "a directory with a trailing space",
      { host: "sftp.partner.example", path: "/data " },
      "sftp.partner.example",
      "",
      undefined,
      ["remoteDirectory"],
    ],
    [
      "a directory with a trailing no-break space",
      { host: "sftp.partner.example", path: "/data\u00a0" },
      "sftp.partner.example",
      "",
      undefined,
      ["remoteDirectory"],
    ],
    [
      "a directory with a lone surrogate",
      { host: "sftp.partner.example", path: "/dr\uD800op" },
      "sftp.partner.example",
      "",
      undefined,
      ["remoteDirectory"],
    ],
    [
      "a pair whose outbound directory holds a zero-width space",
      {
        host: "sftp.partner.example",
        inboundPath: "/in",
        outboundPath: "/out\u200b",
      },
      "sftp.partner.example",
      "/in",
      "",
      ["outboundDirectory"],
    ],
    [
      "a host with a non-ASCII letter",
      { host: "sftp.p\u0430rtner.example", path: "/drop" },
      "",
      "/drop",
      undefined,
      ["host"],
    ],
  ];

  test.each(SAVE_CASES)(
    "the form saves exactly what it pre-fills: %s",
    (_label, locator, host, remoteDirectory, outboundDirectory, blanked) => {
      const seeded = sftpFormFromLocator(locator);
      expect(seeded.host).toBe(host);
      expect(seeded.remoteDirectory).toBe(remoteDirectory);
      expect(seeded.outboundDirectory).toBe(outboundDirectory);
      expect(sftpFieldsBlankedByPrefill(locator)).toEqual(blanked);

      const request = authoringRequest({
        ...seeded,
        username: "linkage",
        hostKeyFingerprint: FINGERPRINT,
        source: {
          kind: "mount",
          mount: "secrets",
          subPath: ["partner-password"],
        },
      });
      if (host === "" || outboundDirectory === "") {
        expect(request).toBeUndefined();
        return;
      }
      expect(request?.host).toBe(host);
      expect(request?.path ?? request?.inboundPath ?? "").toBe(remoteDirectory);
      expect(request?.outboundPath).toBe(outboundDirectory);
    },
  );

  test("pre-fills a directory with an accented letter", () => {
    expect(
      sftpFormFromLocator({
        host: "sftp.partner.example",
        inboundPath: "/\u00e9change/entr\u00e9e",
        outboundPath: "/\u00e9change/sortie",
      }),
    ).toMatchObject({
      remoteDirectory: "/\u00e9change/entr\u00e9e",
      outboundDirectory: "/\u00e9change/sortie",
    });
  });
});

describe("acceptorSftpLocator (the invitation's directories from this side)", () => {
  test("mirrors a pair: the inviter's outbound directory is this party's inbound one", () => {
    expect(
      acceptorSftpLocator({
        host: "sftp.partner.example",
        port: 2022,
        inboundPath: "/exchange/inviter-in",
        outboundPath: "/exchange/inviter-out",
      }),
    ).toEqual({
      host: "sftp.partner.example",
      port: 2022,
      inboundPath: "/exchange/inviter-out",
      outboundPath: "/exchange/inviter-in",
    });
  });

  test("keeps one directory, and names none where the invitation names none", () => {
    expect(
      acceptorSftpLocator({ host: "sftp.partner.example", path: "/drop" }),
    ).toEqual({ host: "sftp.partner.example", path: "/drop" });
    expect(acceptorSftpLocator({ host: "sftp.partner.example" })).toEqual({
      host: "sftp.partner.example",
    });
  });
});

describe("sftpDirectoriesMismatch and withLocatorDirectories", () => {
  const ONE = { host: "sftp.partner.example", path: "/drop" };
  const PAIR = {
    host: "sftp.partner.example",
    inboundPath: "/exchange/to-b",
    outboundPath: "/exchange/to-a",
  };

  const keeping = (locator: SftpEndpointLocator) => ({
    locator,
    keepsFiles: true,
  });

  test("compares the kind of directories, never their paths", () => {
    expect(
      sftpDirectoriesMismatch({ outboundDirectory: undefined }, keeping(ONE)),
    ).toBeUndefined();
    expect(
      sftpDirectoriesMismatch(
        { outboundDirectory: "/mine-out" },
        keeping(PAIR),
      ),
    ).toBeUndefined();
    expect(
      sftpDirectoriesMismatch(
        { outboundDirectory: undefined },
        keeping({ host: "sftp.partner.example" }),
      ),
    ).toBeUndefined();
    expect(
      sftpDirectoriesMismatch({ outboundDirectory: undefined }, keeping(PAIR)),
    ).toEqual({ kind: "one-against-pair", refused: false, unfillable: false });
    expect(
      sftpDirectoriesMismatch({ outboundDirectory: "/out" }, keeping(ONE)),
    ).toEqual({ kind: "pair-against-one", refused: false, unfillable: false });
  });

  test("a pair against one directory is refused where the invitation does not keep its files", () => {
    expect(
      sftpDirectoriesMismatch(
        { outboundDirectory: "/out" },
        { locator: ONE, keepsFiles: false },
      ),
    ).toEqual({ kind: "pair-against-one", refused: true, unfillable: false });
    expect(
      sftpDirectoriesMismatch(
        { outboundDirectory: undefined },
        { locator: PAIR, keepsFiles: false },
      )?.refused,
    ).toBe(false);
  });

  test("a directory the pre-fill leaves blank cannot be filled in one click", () => {
    const blanked = { ...PAIR, outboundPath: "/exchange/to\u200b-a" };
    const mismatch = sftpDirectoriesMismatch(
      { outboundDirectory: undefined },
      keeping(blanked),
    );
    expect(mismatch).toEqual({
      kind: "one-against-pair",
      refused: false,
      unfillable: true,
    });
    // The form opened on it keeps the pair, with the outbound half to type.
    expect(formError(withLocatorDirectories(validForm(), blanked))).toEqual({
      field: "outboundDirectory",
      message: SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
    });
    expect(
      sftpDirectoriesMismatch(
        { outboundDirectory: "/out" },
        { locator: { ...ONE, path: "/dr\u200dop" }, keepsFiles: false },
      ),
    ).toEqual({ kind: "pair-against-one", refused: true, unfillable: true });
  });

  test("puts the invitation's directories in place and keeps every other field", () => {
    const own = validForm({
      host: "own.example",
      port: "2200",
      remoteDirectory: "/mine",
      outboundDirectory: undefined,
    });
    const paired = withLocatorDirectories(own, PAIR);
    expect(paired).toEqual({
      ...own,
      remoteDirectory: "/exchange/to-b",
      outboundDirectory: "/exchange/to-a",
    });
    expect(sftpDirectoriesMismatch(paired, keeping(PAIR))).toBeUndefined();
    const single = withLocatorDirectories(
      { ...own, outboundDirectory: "/mine-out" },
      ONE,
    );
    expect(single.remoteDirectory).toBe("/drop");
    expect(single.outboundDirectory).toBeUndefined();
  });

  test("a form built from the locator alone is unsubmittable", () => {
    // The partner locator has no credential or fingerprint, so an authoring
    // request cannot be built from it: the accept guard rejects a launch until the
    // operator adds their own credential and fingerprint.
    const seeded = sftpFormFromLocator({ host: "sftp.partner.example" });
    expect(authoringRequest(seeded)).toBeUndefined();
  });

  test("still rejects a submit that lacks the operator's fingerprint", () => {
    // With the operator's username and credential filled but NO fingerprint, the
    // request is still unbuildable and the blocking error names the fingerprint --
    // the pin-before-credential control is operator-supplied and required.
    const seeded = {
      ...sftpFormFromLocator({ host: "sftp.partner.example" }),
      username: "linkage",
      source: { kind: "raw" as const, value: "hunter2" },
    };
    expect(authoringRequest(seeded)).toBeUndefined();
    expect(formError(seeded)?.field).toBe("hostKeyFingerprint");
  });

  test("the operator's fields, added on top, produce a submittable request", () => {
    const body = authoringRequest({
      ...sftpFormFromLocator({
        host: "sftp.partner.example",
        port: 2022,
        path: "/drop",
      }),
      username: "linkage",
      hostKeyFingerprint: FINGERPRINT,
      source: {
        kind: "mount",
        mount: "secrets",
        subPath: ["partner-password"],
      },
    });
    // The locator rides through as the connection's host/port/path; the operator's
    // username, fingerprint, and credential are the only source of those fields.
    expect(body).toEqual({
      host: "sftp.partner.example",
      port: 2022,
      username: "linkage",
      path: "/drop",
      hostKeyFingerprint: FINGERPRINT,
      credential: {
        kind: "mountRef",
        mount: "secrets",
        subPath: ["partner-password"],
        credType: "password",
      },
    });
  });
});

describe("sftpDirectoriesMismatchMessage", () => {
  test("a pair against one directory kept by the invitation cannot meet it", () => {
    expect(
      sftpDirectoriesMismatchMessage({
        kind: "pair-against-one",
        refused: false,
        unfillable: false,
      }),
    ).toBe(
      "Your partner uses one folder for both directions, so separate " +
        "folders cannot meet theirs.",
    );
  });

  test("a pair against one directory the invitation does not keep says the start will be refused, and what to use", () => {
    expect(
      sftpDirectoriesMismatchMessage({
        kind: "pair-against-one",
        refused: true,
        unfillable: false,
      }),
    ).toBe(
      "Your partner uses one folder for both directions and does not keep " +
        "its exchange files, so starting with separate folders will be " +
        "refused. Use the invitation's folder, or one folder of yours for both.",
    );
  });

  test("a directory the form does not fill is to be typed", () => {
    expect(
      sftpDirectoriesMismatchMessage({
        kind: "one-against-pair",
        refused: false,
        unfillable: true,
      }),
    ).toBe(
      "Your partner reads from one folder and writes to another, so one " +
        "folder for both cannot meet theirs. A folder in the invitation has a " +
        "character this form does not fill in, so type the folder your " +
        "partner writes to and the folder you write to yourself.",
    );
    expect(
      sftpDirectoriesMismatchMessage({
        kind: "pair-against-one",
        refused: true,
        unfillable: true,
      }),
    ).toBe(
      "Your partner uses one folder for both directions and does not keep " +
        "its exchange files, so starting with separate folders will be " +
        "refused. Use one folder for both. The invitation's folder has a " +
        "character this form does not fill in, so type it yourself.",
    );
    expect(
      sftpDirectoriesMismatchMessage({
        kind: "pair-against-one",
        refused: false,
        unfillable: true,
      }),
    ).toContain("so type it yourself.");
  });
});

describe("the form that edits a saved connection", () => {
  test("is filled in with everything but the credential", () => {
    const form = sftpFormFromConnection({
      host: "sftp.partner.example",
      port: 2022,
      username: "linkage",
      hostKeyFingerprint: FINGERPRINT,
      inboundPath: "/in",
      outboundPath: "/out",
    });
    expect(form).toEqual({
      ...EMPTY_SFTP_FORM,
      host: "sftp.partner.example",
      port: "2022",
      username: "linkage",
      hostKeyFingerprint: FINGERPRINT,
      remoteDirectory: "/in",
      outboundDirectory: "/out",
    });
    expect(form.source).toEqual(EMPTY_SFTP_FORM.source);
  });

  test("holds every fingerprint of a server that has several", () => {
    const second = `SHA256:${"E".repeat(43)}`;
    const form = sftpFormFromConnection({
      host: "h",
      username: "linkage",
      hostKeyFingerprint: [FINGERPRINT, second],
    });
    expect(
      authoringRequest({ ...form, source: validForm().source }),
    ).toMatchObject({ hostKeyFingerprint: [FINGERPRINT, second] });
  });

  test("leaves empty what an older console does not name", () => {
    expect(sftpFormFromConnection({ host: "h" })).toEqual({
      ...EMPTY_SFTP_FORM,
      host: "h",
      outboundDirectory: undefined,
    });
  });
});

describe("a saved fingerprint and the server it belongs to", () => {
  const TYPED = `SHA256:${"I".repeat(43)}`;
  const opened = validForm({ port: "2022" });
  const SECOND = `SHA256:${"E".repeat(43)}`;
  // Each patch in turn, as the form makes it: one of the host or port through
  // withFingerprintsOfItsServer, any other to the values alone.
  const edited = (
    from: SftpConnectionFormValues,
    ...patches: ReadonlyArray<Partial<SftpConnectionFormValues>>
  ): SftpConnectionFormValues =>
    patches.reduce<SftpFormWithHeldFingerprints>(
      (form, patch) => {
        const next = { ...form.values, ...patch };
        return "host" in patch || "port" in patch
          ? withFingerprintsOfItsServer(form, next, from)
          : { ...form, values: next };
      },
      { values: from, held: [] },
    ).values;

  test("the same server is the same host and port, whichever way each is written", () => {
    expect(
      sameSftpServer(
        { host: " H.Example ", port: "" },
        {
          host: "h.example",
          port: "22",
        },
      ),
    ).toBe(true);
    expect(
      sameSftpServer({ host: "h", port: "22" }, { host: "h", port: "2022" }),
    ).toBe(false);
  });

  test.each([{ host: "sftp.other.example" }, { port: "22" }, { host: "" }])(
    "is removed when the server changes: %o",
    (patch) => {
      expect(edited(opened, patch).hostKeyFingerprint).toBe("");
    },
  );

  test("comes back with the server it belongs to", () => {
    expect(
      edited(opened, { host: "sftp.other.example" }, { host: opened.host }),
    ).toEqual(opened);
  });

  const AWAY = { port: "2200" };
  const BACK = { port: "2022" };
  const field = (...entries: ReadonlyArray<string>) => ({
    hostKeyFingerprint: entries.join(", "),
  });
  test.each<{
    name: string;
    edits: ReadonlyArray<Partial<SftpConnectionFormValues>>;
    holds: ReadonlyArray<string>;
  }>([
    {
      name: "both come back where none was deleted",
      edits: [AWAY, BACK],
      holds: [FINGERPRINT, SECOND],
    },
    {
      name: "one the operator deleted stays deleted",
      edits: [field(SECOND), AWAY, BACK],
      holds: [SECOND],
    },
    {
      name: "one deleted stays deleted over a second change and return",
      edits: [field(SECOND), AWAY, BACK, AWAY, BACK],
      holds: [SECOND],
    },
    {
      name: "none comes back where the operator deleted them all",
      edits: [field(), AWAY, BACK],
      holds: [],
    },
    {
      name: "one typed beside them stays, and they come back beside it",
      edits: [field(SECOND, TYPED), AWAY, BACK],
      holds: [SECOND, TYPED],
    },
    {
      name: "one typed beside them and deleted for the other server stays deleted",
      edits: [field(SECOND, TYPED), AWAY, field(), BACK],
      holds: [SECOND],
    },
  ])("of two saved, $name", ({ edits, holds }) => {
    const both = validForm({ port: "2022", ...field(FINGERPRINT, SECOND) });
    expect(edited(both, ...edits)).toEqual({ ...both, ...field(...holds) });
  });

  test("one typed for the new server stays, on the way back too", () => {
    for (const host of ["sftp.third.example", opened.host])
      expect(
        edited(
          opened,
          { host: "sftp.other.example" },
          { hostKeyFingerprint: TYPED },
          { host },
        ),
      ).toMatchObject({ host, hostKeyFingerprint: TYPED });
  });

  test("a change of the paste's other parts keeps it", () => {
    expect(
      edited(opened, {
        host: opened.host,
        username: "other",
        remoteDirectory: "/x",
      }),
    ).toMatchObject({ hostKeyFingerprint: FINGERPRINT });
  });
});
