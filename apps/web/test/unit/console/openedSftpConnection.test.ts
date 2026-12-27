import { describe, expect, test } from "vitest";

import { jobConfigurationSettingsSaveSchema } from "@alcove/console-job-api/intentSchemas";

import {
  dropsSuppliedCredentials,
  editedSftpServer,
  openedServerChange,
  sftpFormError,
} from "@console/sftpConnectionForm";
import { saveOpenedConfigurationSettings } from "@psi/jobClient/mountedConfigClient";
import { sftpFormFromServerBlock } from "@console/loadedConfig";

import type { DisclosedSftpServer } from "@alcove/console-job-api/disclosedConfiguration";
import type { SftpConnectionFormValues } from "@console/sftpConnectionForm";

const FINGERPRINT = `SHA256:${"A".repeat(43)}`;
const OTHER_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;

const SERVER: DisclosedSftpServer = {
  host: "sftp.partner.example",
  port: 2222,
  path: "/exchange",
  username: "county",
  hostKeyFingerprint: FINGERPRINT,
  credentialMethod: "password",
};

const OPENED = sftpFormFromServerBlock(SERVER);

/** The change the form sends for `edit`, held to the save's own schema. */
function changeFor(
  edit: Partial<SftpConnectionFormValues>,
  opened = OPENED,
): unknown {
  const server = openedServerChange(opened, { ...opened, ...edit });
  if (server !== undefined)
    expect(jobConfigurationSettingsSaveSchema.safeParse({ server }).error).toBe(
      undefined,
    );
  return server;
}

describe("the change a save sends for an opened connection", () => {
  test.each<[string, DisclosedSftpServer]>([
    ["one folder", SERVER],
    [
      "separate folders",
      {
        host: SERVER.host,
        inboundPath: "/in",
        outboundPath: "/out",
        hostKeyFingerprint: [FINGERPRINT, OTHER_FINGERPRINT],
        keyboardInteractive: true,
        credentialMethod: "password",
      },
    ],
    ["only a host", { host: SERVER.host, keyboardInteractive: false }],
  ])("is none for an untouched form over %s", (_name, server) => {
    expect(changeFor({}, sftpFormFromServerBlock(server))).toBeUndefined();
  });

  test.each<[string, Partial<SftpConnectionFormValues>, unknown]>([
    ["the host", { host: "b.example" }, { host: "b.example" }],
    ["the port", { port: "22" }, { port: 22 }],
    ["no port", { port: "" }, { port: null }],
    ["the username", { username: "x" }, { username: "x" }],
    ["the folder", { remoteDirectory: "/b" }, { path: "/b" }],
    ["no folder", { remoteDirectory: "" }, { path: null }],
    [
      "separate folders",
      { remoteDirectory: "/in", outboundDirectory: "/out" },
      { path: null, inboundPath: "/in", outboundPath: "/out" },
    ],
    [
      "a second fingerprint",
      { hostKeyFingerprint: `${FINGERPRINT}, ${OTHER_FINGERPRINT}` },
      { hostKeyFingerprint: [FINGERPRINT, OTHER_FINGERPRINT] },
    ],
    [
      "answering prompts",
      { keyboardInteractive: true },
      { keyboardInteractive: true },
    ],
    [
      "a key file and its passphrase",
      {
        method: "private_key",
        source: { kind: "mount", mount: "secrets", subPath: ["id_key"] },
        passphrase: { kind: "path", ref: " @/secrets/phrase " },
      },
      {
        credential: {
          kind: "mountRef",
          mount: "secrets",
          subPath: ["id_key"],
          credType: "private_key",
        },
        privateKeyPassphrase: { kind: "ref", ref: "@/secrets/phrase" },
      },
    ],
    [
      "a passphrase file for the key it names",
      {
        passphrase: { kind: "mount", mount: "folder", subPath: ["phrase"] },
      },
      {
        privateKeyPassphrase: {
          kind: "mountRef",
          mount: "folder",
          subPath: ["phrase"],
        },
      },
    ],
    [
      "a pasted passphrase",
      { passphrase: { kind: "raw", value: " pasted " } },
      { privateKeyPassphrase: { kind: "raw", value: " pasted " } },
    ],
    [
      "nothing for an empty passphrase paste",
      { passphrase: { kind: "raw", value: "" } },
      undefined,
    ],
    [
      "a pasted password",
      { source: { kind: "raw", value: " pasted " } },
      { credential: { kind: "raw", value: " pasted ", credType: "password" } },
    ],
  ])("is only %s", (_name, edit, expected) => {
    expect(changeFor(edit)).toEqual(expected);
  });

  test("removes the separate folders for one", () => {
    const opened = sftpFormFromServerBlock({
      host: SERVER.host,
      inboundPath: "/in",
      outboundPath: "/out",
    });
    expect(changeFor({ outboundDirectory: undefined }, opened)).toEqual({
      path: "/in",
      inboundPath: null,
      outboundPath: null,
    });
  });
});

describe("whether a save drops a credential held for the run", () => {
  const change = (
    edit: Partial<SftpConnectionFormValues>,
  ): ReturnType<typeof openedServerChange> =>
    openedServerChange(OPENED, { ...OPENED, ...edit });

  test.each<[string, Partial<SftpConnectionFormValues>]>([
    ["the host", { host: "b.example" }],
    ["the port", { port: "22" }],
    ["no port", { port: "" }],
    ["the username", { username: "x" }],
    ["a credential", { source: { kind: "path", ref: "@/secrets/p" } }],
    ["a passphrase", { passphrase: { kind: "path", ref: "@/secrets/p" } }],
  ])("it does where it writes %s", (_name, edit) => {
    expect(dropsSuppliedCredentials(change(edit))).toBe(true);
  });

  test.each<[string, Partial<SftpConnectionFormValues>]>([
    ["nothing of the connection", {}],
    ["the folder", { remoteDirectory: "/b" }],
    ["the fingerprint", { hostKeyFingerprint: OTHER_FINGERPRINT }],
    ["answering prompts", { keyboardInteractive: true }],
  ])("it does not where it writes %s", (_name, edit) => {
    expect(dropsSuppliedCredentials(change(edit))).toBe(false);
  });
});

describe("the credential an opened connection keeps", () => {
  const kept = { method: "password" } as const;

  test("needs no choice while the sign-in method is the file's", () => {
    expect(sftpFormError(OPENED, false, kept)).toBeUndefined();
    expect(sftpFormError(OPENED)?.field).toBe("credential");
  });

  test("is asked for under another sign-in method", () => {
    expect(
      sftpFormError({ ...OPENED, method: "private_key" }, false, kept)?.field,
    ).toBe("credential");
  });

  test("needs no choice where the file states none", () => {
    expect(sftpFormError(OPENED, false, { method: undefined })).toBeUndefined();
  });

  test("is shown until another is chosen", () => {
    expect(editedSftpServer(SERVER, { ...OPENED, host: "b.example" })).toEqual({
      ...SERVER,
      host: "b.example",
    });
    expect(
      editedSftpServer(SERVER, {
        ...OPENED,
        method: "private_key",
        source: { kind: "path", ref: "@/secrets/id_key" },
      }).credentialMethod,
    ).toBe("private_key");
  });
});

describe("the connection a save answers with", () => {
  const answerTo = (connection: unknown) =>
    saveOpenedConfigurationSettings({ server: { host: "b.example" } }, () =>
      Promise.resolve(
        new Response(JSON.stringify({ written: true, connection })),
      ),
    );

  test("is taken with its credential fields", async () => {
    const connection = {
      server: { host: "b.example" },
      warnings: ["connection.server.password"],
      unreadableCredentials: ["connection.server.password"],
    };
    expect(await answerTo(connection)).toEqual({ kind: "written", connection });
  });

  test.each([[undefined], [{ server: {}, warnings: [] }], [{ server: 1 }]])(
    "is left out where it is not one: %j",
    async (connection) => {
      expect(await answerTo(connection)).toEqual({ kind: "written" });
    },
  );
});
