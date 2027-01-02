import { describe, expect, test } from "vitest";

import {
  UsageError,
  asConnectionError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshKeptMessagesLimitError,
  BrowserSshNoCommonAlgorithmError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
  BrowserSshUnreadLimitError,
  noCommonAlgorithmError,
  serverExcessErrorIn,
} from "@psi/transport/browserSsh/browserSshErrors";

describe("noCommonAlgorithmError", () => {
  test("names the category and both lists from the library's message", () => {
    const original = new Error(
      "Failed KeyExchange negotiation: Server (diffie-hellman-group14-sha256, diffie-hellman-group16-sha512) Client (ecdh-sha2-nistp256)",
    );
    const named = noCommonAlgorithmError(original);
    expect(named).toBeInstanceOf(BrowserSshNoCommonAlgorithmError);
    expect(named).toMatchObject({
      category: "KeyExchange",
      serverAlgorithms: [
        "diffie-hellman-group14-sha256",
        "diffie-hellman-group16-sha512",
      ],
      clientAlgorithms: ["ecdh-sha2-nistp256"],
      cause: original,
    });
    expect(named?.message).toBe(
      "The SFTP server offers no key exchange algorithm this client supports. " +
        "Server: diffie-hellman-group14-sha256, diffie-hellman-group16-sha512. " +
        "Client: ecdh-sha2-nistp256. " +
        "Ask the SFTP server's administrator to enable one of the client's algorithms.",
    );
  });

  test.each([
    ["KeyExchange", "key exchange"],
    ["PublicKey", "host key"],
    ["ClientEncryption", "encryption"],
    ["ServerEncryption", "encryption"],
    ["ClientHmac", "message authentication"],
    ["ServerHmac", "message authentication"],
    ["ClientCompression", "compression"],
    ["ServerCompression", "compression"],
  ])("names %s in plain words", (category, words) => {
    const named = noCommonAlgorithmError(
      new Error(`Failed ${category} negotiation: Server (x) Client (y)`),
    );
    expect(named?.category).toBe(category);
    expect(named?.message).toMatch(
      new RegExp(`^The SFTP server offers no ${words} algorithm `),
    );
    expect(named?.message).not.toContain(category);
  });

  test("reads an empty server list as none", () => {
    const named = noCommonAlgorithmError(
      new Error(
        "Failed ClientEncryption negotiation: Server () Client (aes256-ctr)",
      ),
    );
    expect(named?.serverAlgorithms).toEqual([]);
    expect(named?.message).toContain("Server: (none)");
  });

  test("keeps a server list that spans lines as the server's own text", () => {
    const named = noCommonAlgorithmError(
      new Error("Failed PublicKey negotiation: Server (a\nb) Client (c)"),
    );
    expect(named?.serverAlgorithms).toEqual(["a\nb"]);
  });

  test.each([
    { label: "another error", error: new Error("Connection lost") },
    {
      label: "an unknown category",
      error: new Error("Failed Banner negotiation: Server (x) Client (y)"),
    },
    {
      label: "the message inside a longer one",
      error: new Error(
        "Note: Failed KeyExchange negotiation: Server (x) Client (y)",
      ),
    },
    {
      label: "a non-Error",
      error: "Failed KeyExchange negotiation: Server (x) Client (y)",
    },
  ])("returns null for $label", ({ error }) => {
    expect(noCommonAlgorithmError(error)).toBeNull();
  });
});

const TYPED_USERNAME = "COUNTY\\ana\u001b[2J";

test.each([
  new BrowserSshAuthenticationRefusedError(TYPED_USERNAME),
  new BrowserSshPasswordRefusedError(TYPED_USERNAME),
  new BrowserSshPasswordNotOfferedError(TYPED_USERNAME),
  new BrowserSshSignInUnfinishedError(TYPED_USERNAME, "password"),
  new BrowserSshSignInUnfinishedError(TYPED_USERNAME, "key", {
    serverEnded: true,
  }),
])("$name shows a DOMAIN\\user name as typed", (error) => {
  const shown = sanitizeErrorForDisplay(error);
  expect(shown).toContain("COUNTY\\ana<1b>[2J");
  expect(shown).not.toContain("COUNTY\\\\ana");
});

describe("a sign-in with the person's own key file", () => {
  const unusable = (credential: "key" | "key-file") =>
    new BrowserSshSignInKeyUnusableError({
      cause: new Error("no signature"),
      credential,
    });

  test.each([
    [
      new BrowserSshAuthenticationRefusedError("ana", "key-file"),
      new BrowserSshAuthenticationRefusedError("ana"),
    ],
    [
      new BrowserSshSignInUnfinishedError("ana", "key-file"),
      new BrowserSshSignInUnfinishedError("ana", "key"),
    ],
    [unusable("key-file"), unusable("key")],
  ])(
    "$name speaks of the key file, not of a key of this browser",
    (own, made) => {
      expect(own.message).toContain("key file");
      expect(own.message).not.toMatch(/browser's key|sign-in key/);
      expect(made.message).toMatch(/this browser's key|its SFTP sign-in key/);
      expect(made.message).not.toContain("right key file");
    },
  );

  test("is refused with the username and the file to check", () => {
    expect(
      new BrowserSshAuthenticationRefusedError("ana", "key-file").message,
    ).toBe(
      "The SFTP server refused the key for user ana. Before you run the " +
        "exchange again, check the username and that you chose the right key " +
        "file. If both are right, ask the server's administrator to check that " +
        "the account accepts this key. Repeated failed sign-ins can lock the " +
        "account.",
    );
  });

  test("is refused with the RSA signature to check where it signed one", () => {
    expect(
      new BrowserSshAuthenticationRefusedError("ana", "key-file", true).message,
    ).toBe(
      "The SFTP server refused the key for user ana. Before you run the " +
        "exchange again, check the username and that you chose the right key " +
        "file. If both are right, ask the server's administrator to check that " +
        "the account accepts this key and that the server accepts RSA " +
        "signatures with SHA-512 (rsa-sha2-512). Repeated failed sign-ins can " +
        "lock the account.",
    );
  });

  test("is what a server that takes no password is answered with", () => {
    const { message } = new BrowserSshPasswordNotOfferedError("ana");
    expect(message).toMatch(/Choose a private key file to sign in with/);
    expect(message).toMatch(/If you have none, ask the server's administrator/);
    expect(message).not.toMatch(/command.line/);
  });
});

describe.each([
  new BrowserSshUnreadLimitError(1),
  new BrowserSshKeptMessagesLimitError(1),
])("$name", (error) => {
  test("says what happened and what to do", () => {
    expect(error.message).toBe(
      "The SFTP server made this browser hold more data at once than the " +
        "browser allows, so the run was stopped. Run the exchange again. If " +
        "this keeps happening, tell the SFTP server's administrator.",
    );
    expect(statesItsOwnNextStep(error)).toBe(true);
    expect(error).toBeInstanceOf(UsageError);
  });

  test("is found behind the wraps a run puts on it, and nowhere else", () => {
    expect(serverExcessErrorIn(asConnectionError(error, "transport"))).toBe(
      error,
    );
    expect(serverExcessErrorIn(new Error("other"))).toBeUndefined();
  });
});
