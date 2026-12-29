import { createServer } from "node:http";

import { describe, expect, onTestFinished, test, vi } from "vitest";

import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  SHARED_SIGNING_KEYS_TIMEOUT_MS,
  fetchSharedSigningKeys,
  resolveSigningFingerprint,
} from "@psi/jobClient/signingIdentityClient";

// The console is trusted and its fingerprint body is still re-validated field
// by field on the way in. The stakes are what the card does with it: the
// fingerprint is the value the operator SHARES for a partner to pin, and the two
// file names are what they go looking for in their own folder, so a malformed
// body has to degrade to an accurate failure rather than reach either surface as it
// arrived. These pin that re-validation and the status/HTTP dispatch around it.

/** A canonical 43-character fingerprint (the final character drawn from the
 * aligned set `@alcove/signing`'s regex requires). */
const FINGERPRINT = "B".repeat(42) + "A";

const IDENTITY_FILE = ".alcove-signing-identity.json";
const BOUND_NAME = "Agency A";

/** A fetch answering the one request with the given JSON body and status. */
function answering(body: unknown, status = 200): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );
}

/** The server's 200 envelope for an attempt that produced a fingerprint, with
 * one field replaced (or dropped, by passing undefined). */
function okBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    status: "ok",
    fingerprint: FINGERPRINT,
    created: true,
    identityFileName: IDENTITY_FILE,
    boundIdentity: BOUND_NAME,
    ...overrides,
  };
  for (const [key, value] of Object.entries(body))
    if (value === undefined) delete body[key];
  return body;
}

describe("the request has the label and the toggle only", () => {
  /** Resolve one fingerprint through a fetch that records what it was called
   * with and answers a well-formed body. */
  async function captureRequest(
    identity: string,
    options: Parameters<typeof resolveSigningFingerprint>[1] = {},
  ): Promise<{ url: unknown; init: RequestInit | undefined }> {
    let url: unknown;
    let init: RequestInit | undefined;
    const recording: typeof fetch = (input, requestInit) => {
      url = input;
      init = requestInit;
      return Promise.resolve(
        new Response(JSON.stringify(okBody()), { status: 200 }),
      );
    };
    await resolveSigningFingerprint(identity, options, recording);
    return { url, init };
  }

  test("a plain request POSTs the identity and nothing else", async () => {
    const { url, init } = await captureRequest("Agency A, contact@a.example");
    expect(url).toBe("/api/jobs/signing/fingerprint");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      identity: "Agency A, contact@a.example",
    });
  });

  test("a picked location rides as a locator, and still names no path", async () => {
    // The operator's own identity location is the mount id and the segments
    // they picked. The server resolves it against its own JOB_SECRETS_DIR, so
    // what leaves the browser is what the browse handed it and nothing else.
    const { init } = await captureRequest("Agency A", {
      identityLocation: { mount: "secrets", subPath: [".ssh", "id.json"] },
    });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      identity: "Agency A",
      identityLocation: { mount: "secrets", subPath: [".ssh", "id.json"] },
    });
    expect(String(init?.body)).not.toContain("/.ssh");
  });

  test("a shared-folder exchange names whose folders it shares, and no path", async () => {
    const { init } = await captureRequest("Agency A", {
      sharedFolders: "configuration",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      identity: "Agency A",
      sharedFolders: "configuration",
    });
  });
});

describe("the ok body is re-validated field by field", () => {
  test("a well-formed body crosses whole", async () => {
    expect(
      await resolveSigningFingerprint("Agency A", {}, answering(okBody())),
    ).toEqual({
      kind: "ok",
      fingerprint: FINGERPRINT,
      created: true,
      identityFileName: IDENTITY_FILE,
      boundIdentity: BOUND_NAME,
    });
  });

  test("the key's folder crosses as the path it is, and a malformed one is an error", async () => {
    const identityFolder = "C:\\Users\\dana\\AppData\\Local\\alcove";
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering(okBody({ identityFolder })),
      ),
    ).toMatchObject({ kind: "ok", identityFolder });
    for (const malformed of ["", 7, null])
      expect(
        await resolveSigningFingerprint(
          "Agency A",
          {},
          answering(okBody({ identityFolder: malformed })),
        ),
      ).toEqual({ kind: "error" });
  });

  test.each([
    ["a value that is not a string", 12345],
    ["an absent value", undefined],
    ["a short digest", "B".repeat(41) + "A"],
    ["a long digest", "B".repeat(43) + "A"],
    ["an unaligned final character", "D".repeat(43)],
    ["a character outside base64url", "B".repeat(42) + "+"],
    ["an empty string", ""],
  ])(
    "a fingerprint that is %s is a malformed body, never a value to share",
    async (_label, fingerprint) => {
      expect(
        await resolveSigningFingerprint(
          "Agency A",
          {},
          answering(okBody({ fingerprint })),
        ),
      ).toEqual({ kind: "error" });
    },
  );

  test.each([
    ["a string", "true"],
    ["absent", undefined],
  ])(
    "a created flag that is %s is a malformed body (the card states which happened)",
    async (_label, created) => {
      expect(
        await resolveSigningFingerprint(
          "Agency A",
          {},
          answering(okBody({ created })),
        ),
      ).toEqual({ kind: "error" });
    },
  );

  test.each([
    ["a POSIX separator", "keys/identity.json"],
    ["a Windows separator", "keys\\identity.json"],
    ["a parent reference", ".."],
    ["the current directory", "."],
    ["an empty name", ""],
    ["a name past 255 characters", "a".repeat(256)],
    ["a value that is not a string", 7],
  ])(
    "an identity file name holding %s is a malformed body, not a location to render",
    async (_label, identityFileName) => {
      // The name is rendered as a file the operator goes looking for in one
      // folder, so anything that describes a location instead is refused whole
      // rather than shown.
      expect(
        await resolveSigningFingerprint(
          "Agency A",
          {},
          answering(okBody({ identityFileName })),
        ),
      ).toEqual({ kind: "error" });
    },
  );

  test("an answer without a file name is admitted, for a file alcove.yaml names", async () => {
    const answer = await resolveSigningFingerprint(
      "Agency A",
      {
        identityLocation: {
          mount: "configuration",
          identityFile: "keys/id.json",
        },
      },
      answering(okBody({ identityFileName: undefined, created: false })),
    );
    expect(answer).toEqual({
      kind: "ok",
      fingerprint: FINGERPRINT,
      created: false,
      boundIdentity: BOUND_NAME,
    });
  });

  test("a 255-character name is admitted, so the bound is the limit and not a rounding", async () => {
    const identityFileName = "a".repeat(255);
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering(okBody({ identityFileName })),
      ),
    ).toMatchObject({ kind: "ok", identityFileName });
  });

  test("the bound party name crosses whole", async () => {
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering(okBody({ boundIdentity: "County Registrar" })),
      ),
    ).toMatchObject({ kind: "ok", boundIdentity: "County Registrar" });
  });

  test("an answer without a bound party name is an error", async () => {
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering(okBody({ boundIdentity: undefined })),
      ),
    ).toEqual({ kind: "error" });
  });

  test.each([
    ["a value that is not a string", 12345],
    ["an empty string", ""],
    ["a name past the terms cap", "a".repeat(MAX_TEXT_LENGTH + 1)],
  ])(
    "a bound party name that is %s is a malformed body, not a name to compare",
    async (_label, boundIdentity) => {
      expect(
        await resolveSigningFingerprint(
          "Agency A",
          {},
          answering(okBody({ boundIdentity })),
        ),
      ).toEqual({ kind: "error" });
    },
  );

  test("a name at the terms cap is admitted, so the bound is the limit", async () => {
    const boundIdentity = "a".repeat(MAX_TEXT_LENGTH);
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering(okBody({ boundIdentity })),
      ),
    ).toMatchObject({ kind: "ok", boundIdentity });
  });

  test.each([
    ["null", null],
    ["an array", [{ status: "ok" }]],
    ["a bare string", "ok"],
    ["a number", 200],
  ])("a 200 body that is %s is an error", async (_label, body) => {
    expect(
      await resolveSigningFingerprint("Agency A", {}, answering(body)),
    ).toEqual({ kind: "error" });
  });
});

describe("which signing keys an exchange shares", () => {
  test("POSTs whose folders and which key, and reads the keys named", async () => {
    const sharedKeys = [
      { place: "workingFolder" },
      { place: "signingFolder" },
      { place: "configuration" },
      { place: "picked" },
    ];
    const sent: Array<{ url: unknown; body: unknown }> = [];
    const recording: typeof fetch = (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return Promise.resolve(new Response(JSON.stringify({ sharedKeys })));
    };
    const location = { mount: "secrets" as const, subPath: ["id.json"] };
    await fetchSharedSigningKeys("console", undefined, recording);
    expect(
      await fetchSharedSigningKeys("keptConfiguration", location, recording),
    ).toEqual({ kind: "answered", sharedKeys });
    expect(sent).toEqual([
      { url: "/api/jobs/signing/shared", body: { sharedFolders: "console" } },
      {
        url: "/api/jobs/signing/shared",
        body: {
          sharedFolders: "keptConfiguration",
          identityLocation: location,
        },
      },
    ]);
  });

  test.each([
    ["a failure status", answering({ sharedKeys: [] }, 500)],
    ["no list", answering({})],
    [
      "a key it does not know",
      answering({ sharedKeys: [{ place: "elsewhere" }] }),
    ],
    ["no answer", () => Promise.reject(new TypeError("offline"))],
  ])("%s is unanswered, never an answer of none", async (_name, answered) => {
    expect(
      await fetchSharedSigningKeys("console", undefined, answered),
    ).toEqual({ kind: "unanswered" });
  });

  test.each([
    ["nothing", false],
    ["part of its answer", true],
  ])(
    "a console that sends %s and then stops is unanswered at the time limit",
    async (_sent, startsAnswer) => {
      const server = createServer((_request, response) => {
        if (startsAnswer) {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.write('{"sharedKeys":');
        }
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      onTestFinished(() => {
        server.closeAllConnections();
        server.close();
      });
      const address = server.address();
      const port =
        typeof address === "object" && address !== null ? address.port : 0;
      const limitAfter = AbortSignal.timeout.bind(AbortSignal);
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation(() => limitAfter(200));
      onTestFinished(() => timeout.mockRestore());
      expect(
        await fetchSharedSigningKeys("console", undefined, (url, init) =>
          fetch(`http://127.0.0.1:${port}${String(url)}`, init),
        ),
      ).toEqual({ kind: "unanswered" });
      expect(timeout).toHaveBeenCalledWith(SHARED_SIGNING_KEYS_TIMEOUT_MS);
    },
  );
});

describe("the outcome is read from the body's status, not from the HTTP status", () => {
  test.each([
    ["refused", { kind: "refused" }],
    ["sharedFolder", { kind: "sharedFolder" }],
    ["openExchange", { kind: "openExchange" }],
    ["absent", { kind: "absent" }],
    ["timeout", { kind: "timeout" }],
  ])("a 200 holding status %s is that category", async (status, expected) => {
    expect(
      await resolveSigningFingerprint("Agency A", {}, answering({ status })),
    ).toEqual(expected);
  });

  test.each([
    ["the CLI's reason", "signing key file at /work/id.json is malformed"],
    ["that the CLI gave none", null],
  ])("a refused read states %s", async (_name, cliMessage) => {
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering({ status: "refused", cliMessage }),
      ),
    ).toEqual({ kind: "refused", cliMessage });
  });

  test.each([
    ["a category this client does not know", { status: "noIdentityLabel" }],
    ["no status at all", { fingerprint: FINGERPRINT, created: true }],
    ["a status that is not a string", { status: 0 }],
  ])(
    "a 200 holding %s degrades to an error rather than an empty ok",
    async (_label, body) => {
      expect(
        await resolveSigningFingerprint("Agency A", {}, answering(body)),
      ).toEqual({ kind: "error" });
    },
  );
});

describe("the HTTP status dispatches before the body is read", () => {
  test("a 404 is the disabled build, whatever the body says", async () => {
    // A hosted build serves the whole job API 404, so the status decides even
    // when a body that looks like a success rides along.
    expect(
      await resolveSigningFingerprint("Agency A", {}, answering(okBody(), 404)),
    ).toEqual({ kind: "disabled" });
  });

  test("a 409 is the retryable busy state", async () => {
    expect(
      await resolveSigningFingerprint("Agency A", {}, answering(null, 409)),
    ).toEqual({ kind: "busy" });
  });

  test("a 400 passes the server's field-path reason through", async () => {
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering({ error: "identity: must not begin with '-'" }, 400),
      ),
    ).toEqual({
      kind: "invalid",
      message: "identity: must not begin with '-'",
    });
  });

  test.each([
    ["an empty object", JSON.stringify({})],
    ["an error field that is not a string", JSON.stringify({ error: 400 })],
    ["an empty error field", JSON.stringify({ error: "" })],
    ["a body that is not JSON at all", "<html>bad request</html>"],
  ])(
    "a 400 whose body holds %s falls back to a fixed message",
    async (_label, body) => {
      const outcome = await resolveSigningFingerprint("Agency A", {}, () =>
        Promise.resolve(new Response(body, { status: 400 })),
      );
      expect(outcome).toEqual({
        kind: "invalid",
        message: "Your identity could not be read. Check it and try again.",
      });
    },
  );

  test.each([
    ["a 500", 500],
    ["a 403", 403],
    ["a 502", 502],
  ])("%s is a generic error", async (_label, status) => {
    expect(
      await resolveSigningFingerprint(
        "Agency A",
        {},
        answering({ status: "ok" }, status),
      ),
    ).toEqual({ kind: "error" });
  });

  test("a fetch that never completes is an error, not a rejection the card must catch", async () => {
    expect(
      await resolveSigningFingerprint("Agency A", {}, () =>
        Promise.reject(new Error("network down")),
      ),
    ).toEqual({ kind: "error" });
  });
});
