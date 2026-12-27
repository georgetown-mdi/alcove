import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  dropSuppliedCredentials,
  fetchMountedConfiguration,
  saveOpenedConfiguration,
  saveOpenedConfigurationSettings,
  supplyOpenedCredential,
} from "@psi/jobClient/mountedConfigClient";

// The browser's read of the mounted configuration. It fails toward
// `unavailable`: a body this cannot narrow reaches the load control as a read
// that did not answer, never as a document with fields missing, since a
// half-read answer would pre-fill an authoring step with a setting nobody chose.

const DOCUMENT = {
  channel: "sftp",
  server: { host: "sftp.partner.example" },
  linkageTerms: getDefaultLinkageTerms("County Health"),
};

function answering(
  status: number,
  body: unknown,
): { fetchImpl: typeof fetch; urls: Array<string> } {
  const urls: Array<string> = [];
  const fetchImpl = ((url: string) => {
    urls.push(url);
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
      }),
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, urls };
}

describe("a definitive answer", () => {
  test("a mount holding no configuration reads as absent", async () => {
    const { fetchImpl, urls } = answering(200, {
      configured: true,
      present: false,
      carriedThrough: [],
      warnings: [],
    });
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "absent",
    });
    expect(urls).toEqual(["/api/jobs/config"]);
  });

  test("a present configuration reads as opened, with every list", async () => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: DOCUMENT,
      carriedThrough: ["authentication.token_max_age_days"],
      warnings: ["connection.server.password"],
    });
    const answer = await fetchMountedConfiguration(fetchImpl);
    expect(answer.kind).toBe("opened");
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    expect(answer.document.channel).toBe("sftp");
    expect(answer.carriedThrough).toEqual([
      "authentication.token_max_age_days",
    ]);
    expect(answer.warnings).toEqual(["connection.server.password"]);
  });

  const HOLDS = [
    "sharedFolderHoldsWorkingFolder",
    "sharedFolderHoldsKeyFolder",
  ] as const;

  test.each(HOLDS)("%s reaches the answer as judged", async (holds) => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: { ...DOCUMENT, channel: "filedrop", server: undefined },
      carriedThrough: [],
      warnings: [],
      [holds]: true,
    });
    const answer = await fetchMountedConfiguration(fetchImpl);
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    expect(HOLDS.filter((judgment) => answer[judgment] === true)).toEqual([
      holds,
    ]);
  });

  test.each(HOLDS)("%s other than true is not read", async (holds) => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: { ...DOCUMENT, channel: "filedrop", server: undefined },
      carriedThrough: [],
      warnings: [],
      [holds]: "/data",
    });
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });

  test("a webrtc configuration reads as opened, for review", async () => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: {
        channel: "webrtc",
        linkageTerms: getDefaultLinkageTerms("County Health"),
      },
      carriedThrough: [],
      warnings: [],
    });
    const answer = await fetchMountedConfiguration(fetchImpl);
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    expect(answer.document.channel).toBe("webrtc");
  });

  test("a webrtc configuration naming a relay registrar says so", async () => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: {
        channel: "webrtc",
        linkageTerms: getDefaultLinkageTerms("County Health"),
      },
      carriedThrough: [],
      warnings: [],
      relayRegistrarNamed: true,
    });
    const answer = await fetchMountedConfiguration(fetchImpl);
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    expect(answer.relayRegistrarNamed).toBe(true);
  });

  test("the identity file a webrtc configuration run in place signs with reaches the answer", async () => {
    const webrtcBody = (inPlaceSigningIdentity: unknown) =>
      answering(200, {
        configured: true,
        present: true,
        document: {
          channel: "webrtc",
          linkageTerms: getDefaultLinkageTerms("County Health"),
        },
        carriedThrough: [],
        warnings: [],
        inPlaceSigningIdentity,
      }).fetchImpl;
    for (const identity of [
      {
        identityFile: "keys/id.json",
        consoleLocation: {
          mount: "configuration",
          identityFile: "keys/id.json",
        },
      },
      { identityFile: "/data/id.json", consoleLocation: { mount: "folder" } },
      {
        identityFile: "/secrets/keys/id.json",
        consoleLocation: { mount: "secrets", subPath: ["keys", "id.json"] },
      },
    ]) {
      const answer = await fetchMountedConfiguration(webrtcBody(identity));
      if (answer.kind !== "opened")
        throw new Error("expected an opened answer");
      expect(answer.inPlaceSigningIdentity).toEqual(identity);
    }
    for (const unreadable of [
      "/home/operator/id.json",
      { identityFile: "" },
      { identityFile: "/x", consoleLocation: { mount: "secrets" } },
      { identityFile: "/x" },
      {
        identityFile: "/x",
        consoleLocation: { mount: "configuration", identityFile: "/y" },
      },
      { identityFile: "/x", consoleLocation: { mount: "elsewhere" } },
    ])
      expect(await fetchMountedConfiguration(webrtcBody(unreadable))).toEqual({
        kind: "unavailable",
      });
  });

  test("a relay registrar flag that is not true is a body it cannot read", async () => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: DOCUMENT,
      carriedThrough: [],
      warnings: [],
      relayRegistrarNamed: "yes",
    });
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });

  test("a refusal keeps the console's own text", async () => {
    const error = "This configuration runs over ftp.";
    const { fetchImpl } = answering(400, { error });
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "refused",
      error,
    });
  });

  test("a refusal with no readable body still stops the load", async () => {
    const { fetchImpl } = answering(400, undefined);
    const answer = await fetchMountedConfiguration(fetchImpl);
    expect(answer.kind).toBe("refused");
    if (answer.kind !== "refused") throw new Error("expected a refusal");
    expect(answer.error).toMatch(/could not be opened/);
  });
});

describe("an answer this cannot read", () => {
  test.each([
    ["a non-2xx that is not a refusal", 500, { present: true }],
    ["no present field", 200, { configured: true }],
    ["present with no document", 200, { present: true, carriedThrough: [] }],
    [
      "a document on a channel the console does not open",
      200,
      {
        present: true,
        document: { ...DOCUMENT, channel: "ftp" },
        carriedThrough: [],
        warnings: [],
      },
    ],
    [
      "a document with no linkage terms",
      200,
      {
        present: true,
        document: { channel: "sftp" },
        carriedThrough: [],
        warnings: [],
      },
    ],
    [
      "a held list holding something that is not a name",
      200,
      {
        present: true,
        document: DOCUMENT,
        carriedThrough: [{ field: "authentication.token_max_age_days" }],
        warnings: [],
      },
    ],
    [
      "a warning list that is not a list",
      200,
      {
        present: true,
        document: DOCUMENT,
        carriedThrough: [],
        warnings: "connection.server.password",
      },
    ],
  ])("%s reads as unavailable", async (_name, status, body) => {
    const { fetchImpl } = answering(status, body);
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });

  test("a read that threw reads as unavailable", async () => {
    const fetchImpl = (() =>
      Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });
});

describe("saving the opened configuration back", () => {
  const HAND_BACK = {
    linkageTerms: getDefaultLinkageTerms("County Health"),
    signing: { mode: "none" as const },
  };

  test("a written answer reads as written, over PUT to the load's route", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = ((url: string, init?: RequestInit) => {
      requests.push({ url, init });
      return Promise.resolve(
        new Response(JSON.stringify({ written: true }), { status: 200 }),
      );
    }) as unknown as typeof fetch;
    expect(await saveOpenedConfiguration(HAND_BACK, fetchImpl)).toEqual({
      kind: "written",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("/api/jobs/config");
    expect(requests[0].init?.method).toBe("PUT");
    expect(JSON.parse(String(requests[0].init?.body))).toEqual(HAND_BACK);
  });

  test("a refusal reads in the console's own words", async () => {
    const { fetchImpl } = answering(400, { error: "Change them." });
    expect(await saveOpenedConfiguration(HAND_BACK, fetchImpl)).toEqual({
      kind: "refused",
      error: "Change them.",
    });
  });

  test("a save that wrote nothing reads as unchanged", async () => {
    const { fetchImpl } = answering(200, { written: true, unchanged: true });
    expect(await saveOpenedConfiguration(HAND_BACK, fetchImpl)).toEqual({
      kind: "written",
      unchanged: true,
    });
  });

  test("a refusal over a changed file says opening it again is the way on", async () => {
    const { fetchImpl } = answering(400, {
      error: "Open it again.",
      reason: "configuration-changed",
    });
    expect(await saveOpenedConfiguration(HAND_BACK, fetchImpl)).toEqual({
      kind: "refused",
      error: "Open it again.",
      changedSinceOpened: true,
    });
  });

  test("a refusal with no text still says the save stopped", async () => {
    const { fetchImpl } = answering(400, undefined);
    const answer = await saveOpenedConfiguration(HAND_BACK, fetchImpl);
    expect(answer.kind).toBe("refused");
    if (answer.kind !== "refused") throw new Error("expected a refusal");
    expect(answer.error).toContain("did not save");
  });

  test("anything else reads as unavailable", async () => {
    for (const { status, body } of [
      { status: 200, body: { written: "yes" } },
      { status: 200, body: undefined },
      { status: 500, body: { error: "no" } },
    ]) {
      const { fetchImpl } = answering(status, body);
      expect(await saveOpenedConfiguration(HAND_BACK, fetchImpl)).toEqual({
        kind: "unavailable",
      });
    }
    const failing = (() =>
      Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    expect(await saveOpenedConfiguration(HAND_BACK, failing)).toEqual({
      kind: "unavailable",
    });
  });
});

describe("saving an opened configuration's settings", () => {
  test("sends the changed settings over POST to the load's route", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = ((url: string, init?: RequestInit) => {
      requests.push({ url, init });
      return Promise.resolve(
        new Response(JSON.stringify({ written: true }), { status: 200 }),
      );
    }) as unknown as typeof fetch;
    const settings = { pollIntervalMs: 2000, peerId: null };
    expect(await saveOpenedConfigurationSettings(settings, fetchImpl)).toEqual({
      kind: "written",
    });
    expect(requests[0].url).toBe("/api/jobs/config");
    expect(requests[0].init?.method).toBe("POST");
    expect(JSON.parse(String(requests[0].init?.body))).toEqual(settings);
  });

  test("a write the console could not open again is written, with the refusal", async () => {
    const { fetchImpl } = answering(200, {
      written: true,
      reopenRefusal: "Check the file, then open it again.",
    });
    expect(await saveOpenedConfigurationSettings({}, fetchImpl)).toEqual({
      kind: "written",
      reopenRefusal: "Check the file, then open it again.",
    });
  });

  test("a write that warns carries the warnings", async () => {
    const { fetchImpl } = answering(200, {
      written: true,
      warnings: ["the identity file is outside this folder"],
    });
    expect(await saveOpenedConfigurationSettings({}, fetchImpl)).toEqual({
      kind: "written",
      warnings: ["the identity file is outside this folder"],
    });
  });

  test("a save already running is busy", async () => {
    const { fetchImpl } = answering(409, undefined);
    expect(await saveOpenedConfigurationSettings({}, fetchImpl)).toEqual({
      kind: "busy",
    });
  });

  test.each([404, 413])(
    "a %i wrote nothing, so it is a refusal",
    async (status) => {
      const { fetchImpl } = answering(status, undefined);
      expect(await saveOpenedConfigurationSettings({}, fetchImpl)).toEqual({
        kind: "refused",
        error:
          "The console did not save your changes to alcove.yaml. Check the " +
          "settings, then save again.",
      });
    },
  );

  test.each<[string, typeof fetch]>([
    ["a 500", answering(500, undefined).fetchImpl],
    ["a shutdown", answering(503, undefined).fetchImpl],
    ["a body that does not say it was written", answering(200, {}).fetchImpl],
    ["no answer", () => Promise.reject(new TypeError("failed"))],
  ])("%s leaves the write unknown", async (_name, fetchImpl) => {
    expect(await saveOpenedConfigurationSettings({}, fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });

  test("a refused edit carries why", async () => {
    const { fetchImpl } = answering(400, {
      error: "Your changes were not saved to alcove.yaml.",
      detail: "peer_id takes no slash",
    });
    expect(await saveOpenedConfigurationSettings({}, fetchImpl)).toEqual({
      kind: "refused",
      error: "Your changes were not saved to alcove.yaml.",
      detail: "peer_id takes no slash",
    });
  });
});

describe("a shared secret or its expiry the opened file states", () => {
  const body = {
    configured: true,
    present: true,
    document: DOCUMENT,
    carriedThrough: [],
    warnings: [],
  };

  test("the read carries the names", async () => {
    const names = ["authentication.shared_secret"];
    const { fetchImpl } = answering(200, {
      ...body,
      unusedAuthentication: names,
    });
    expect(await fetchMountedConfiguration(fetchImpl)).toMatchObject({
      kind: "opened",
      unusedAuthentication: names,
    });
  });

  test("a malformed list reads as unavailable", async () => {
    const { fetchImpl } = answering(200, {
      ...body,
      unusedAuthentication: "authentication.shared_secret",
    });
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });
});

describe("a credential the run of the opened file cannot read", () => {
  test("the read carries the unreadable and supplied lists", async () => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: DOCUMENT,
      carriedThrough: [],
      warnings: [],
      unreadableCredentials: ["connection.server.password"],
      suppliedCredentials: [],
    });
    const answer = await fetchMountedConfiguration(fetchImpl);
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    expect(answer.unreadableCredentials).toEqual([
      "connection.server.password",
    ]);
    expect(answer.suppliedCredentials).toEqual([]);
  });

  test("a malformed unreadable list reads as unavailable", async () => {
    const { fetchImpl } = answering(200, {
      configured: true,
      present: true,
      document: DOCUMENT,
      carriedThrough: [],
      warnings: [],
      unreadableCredentials: "connection.server.password",
    });
    expect(await fetchMountedConfiguration(fetchImpl)).toEqual({
      kind: "unavailable",
    });
  });

  test("supplying answers the held fields and warnings", async () => {
    const { fetchImpl, urls } = answering(200, {
      supplied: ["connection.server.password"],
      warnings: [],
    });
    expect(
      await supplyOpenedCredential(
        "connection.server.password",
        { kind: "ref", ref: "@secrets/pw" },
        fetchImpl,
      ),
    ).toEqual({
      kind: "supplied",
      supplied: ["connection.server.password"],
      warnings: [],
    });
    expect(urls).toEqual(["/api/jobs/config/sftp-credential"]);
  });

  test("a refusal reaches the caller in the console's words", async () => {
    const { fetchImpl } = answering(400, { error: "Choose another file." });
    expect(
      await supplyOpenedCredential(
        "connection.server.password",
        { kind: "raw", value: "pw" },
        fetchImpl,
      ),
    ).toEqual({ kind: "refused", error: "Choose another file." });
  });

  test("a failed request reads as unavailable", async () => {
    const { fetchImpl } = answering(500, undefined);
    expect(
      await supplyOpenedCredential(
        "connection.server.password",
        { kind: "raw", value: "pw" },
        fetchImpl,
      ),
    ).toEqual({ kind: "unavailable" });
  });

  test("dropping sends a DELETE and never throws", async () => {
    const methods: Array<string | undefined> = [];
    const fetchImpl = ((_url: string, init?: RequestInit) => {
      methods.push(init?.method);
      return Promise.reject(new Error("offline"));
    }) as unknown as typeof fetch;
    await expect(dropSuppliedCredentials(fetchImpl)).resolves.toBeUndefined();
    expect(methods).toEqual(["DELETE"]);
  });
});
