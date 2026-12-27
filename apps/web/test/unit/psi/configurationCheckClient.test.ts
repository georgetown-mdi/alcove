import { describe, expect, test } from "vitest";

import { CHECK_CAUSE_KINDS, CHECK_OUTPUT_VERSION } from "@alcove/cli-contract";

import { fetchConfigurationCheck } from "@psi/jobClient/configurationCheckClient";

import { checkBody } from "../../utils/configurationCheckFixtures";

// The browser's read of what `alcove check --json` found. An answer that is
// no check line is a check that did not run.

async function read(status: number, body: unknown) {
  return fetchConfigurationCheck(new AbortController().signal, () =>
    Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
      }),
    ),
  );
}

describe("fetchConfigurationCheck", () => {
  test("a clean line is a check with no problem", async () => {
    expect(await read(200, checkBody())).toEqual({
      status: "checked",
      problems: [],
      signing: { mode: "none" },
    });
  });

  const WARNING = { setting: "connection.stun", message: "Not used." };

  test("a line's warnings are kept, each with its setting and message", async () => {
    const warnings = [WARNING, { ...WARNING, later: 1 }];
    expect(await read(200, { ...checkBody(), warnings })).toEqual({
      ...(await read(200, checkBody())),
      warnings: [WARNING, WARNING],
    });
  });

  test.each([
    ["no list", WARNING],
    ["one with no message", [WARNING, { setting: "connection.stun" }]],
    ["one with no setting", [WARNING, { message: "Not used." }]],
    ["one that is no object", [WARNING, "Not used."]],
  ])(
    "warnings that are %s are dropped, and the problems kept",
    async (_case, warnings) => {
      const body = checkBody([
        {
          setting: "key_store",
          cause: { kind: "keyMalformed", path: "/a" },
          remedy: { kind: "updateAlcove" },
        },
      ]);
      expect(await read(200, { ...body, warnings })).toEqual(
        await read(200, body),
      );
    },
  );

  test.each([
    [
      { mode: "certificate", identityFile: "./id.json" },
      { mode: "certificate", identityFile: "./id.json" },
    ],
    [{ mode: "certificate", identityFile: 3 }, { mode: "certificate" }],
    [{ mode: "later" }, undefined],
    ["certificate", undefined],
    [undefined, undefined],
  ])("signing settings of %j are read as %j", async (signing, expected) => {
    const answer = await read(200, { ...checkBody(), signing });
    expect(answer).toEqual({
      status: "checked",
      problems: [],
      ...(expected !== undefined ? { signing: expected } : {}),
    });
  });

  test.each([
    [
      { path: "/work/note.txt", startedAt: "2026-11-02T09:00:00Z" },
      { path: "/work/note.txt", startedAt: "2026-11-02T09:00:00Z" },
    ],
    [{ path: "/work/note.txt" }, { path: "/work/note.txt" }],
    [{ path: "/work/note.txt", startedAt: 3 }, { path: "/work/note.txt" }],
    [{ startedAt: "2026-11-02T09:00:00Z" }, undefined],
    ["/work/note.txt", undefined],
    [undefined, undefined],
  ])(
    "an earlier run's note of %j is read as %j",
    async (unfinishedRun, expected) => {
      expect(await read(200, { ...checkBody(), unfinishedRun })).toEqual({
        status: "checked",
        problems: [],
        signing: { mode: "none" },
        ...(expected !== undefined ? { unfinishedRun: expected } : {}),
      });
    },
  );

  test.each(CHECK_CAUSE_KINDS)(
    "%s is read with its subject, or by its setting alone where only a relay check names it",
    async (kind) => {
      const answer = await read(200, {
        present: true,
        version: CHECK_OUTPUT_VERSION,
        problems: [
          {
            setting: "connection.path",
            cause: { kind, path: "/a", reason: "/a", url: "/a" },
            remedy: { kind: "changeSetting", setting: "connection.path" },
          },
        ],
      });
      expect(answer).toEqual({
        status: "checked",
        problems: [
          kind.startsWith("relay")
            ? { setting: "connection.path" }
            : {
                setting: "connection.path",
                found: {
                  cause: kind,
                  subject: kind === "connectionRoleMissing" ? "" : "/a",
                  remedy: { kind: "changeSetting", setting: "connection.path" },
                },
              },
        ],
      });
    },
  );

  test.each([
    ["cause", { kind: "toString", path: "/a" }, { kind: "updateAlcove" }],
    ["remedy", { kind: "fileMissing", path: "/a" }, { kind: "callSomeone" }],
  ])(
    "a problem with an unknown %s is kept by its setting",
    async (_part, cause, remedy) => {
      expect(
        await read(200, {
          ...checkBody(),
          problems: [{ setting: "key_store", cause, remedy }],
        }),
      ).toEqual({
        status: "checked",
        problems: [{ setting: "key_store" }],
        signing: { mode: "none" },
      });
    },
  );

  test("a share the account may have no sign-in to is kept with its path", async () => {
    const remedy = { kind: "signInToShare" as const, path: "//host/share" };
    const answer = await read(
      200,
      checkBody([
        {
          setting: "connection.path",
          cause: { kind: "folderUnreachable", path: "//host/share" },
          remedy,
        },
      ]),
    );
    expect(answer).toMatchObject({
      problems: [{ setting: "connection.path", found: { remedy } }],
    });
  });

  test("a mount point beside a folder to mount is kept", async () => {
    const remedy = {
      kind: "mountFolder" as const,
      folder: "/a",
      mountPoint: "/rendezvous",
    };
    expect(
      await read(
        200,
        checkBody([
          {
            setting: "connection.path",
            cause: { kind: "folderMissing", path: "/a" },
            remedy,
          },
        ]),
      ),
    ).toEqual({
      status: "checked",
      problems: [
        {
          setting: "connection.path",
          found: { cause: "folderMissing", subject: "/a", remedy },
        },
      ],
      signing: { mode: "none" },
    });
  });

  test("a refusal keeps the CLI's reason", async () => {
    expect(await read(400, { error: "no", cliMessage: "bad file" })).toEqual({
      status: "not-run",
      cliMessage: "bad file",
    });
  });

  test.each([
    ["a failure", 500, undefined],
    ["a folder with no file", 200, { present: false }],
    ["another version", 200, { ...checkBody(), version: 99 }],
    ["no list", 200, { present: true, version: CHECK_OUTPUT_VERSION }],
    ["a problem with no setting", 200, { ...checkBody(), problems: [{}] }],
  ])("%s is a check that did not run", async (_case, status, body) => {
    expect(await read(status, body)).toEqual({ status: "not-run" });
  });

  test("a request that never answers is a check that did not run", async () => {
    expect(
      await fetchConfigurationCheck(new AbortController().signal, () =>
        Promise.reject(new Error("offline")),
      ),
    ).toEqual({ status: "not-run" });
  });
});
