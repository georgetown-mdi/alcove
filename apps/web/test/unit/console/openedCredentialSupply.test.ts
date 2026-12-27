import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  credentialsToSupply,
  mountedConfigurationRead,
  openedUnreadableCredentials,
  saveDropsCredentials,
  unreadableCredentialPrompt,
  unsuppliedCredentialWithheldReason,
  withSuppliedCredentials,
} from "@console/mountedConfiguration";

import { sftpFormFromServerBlock } from "@console/loadedConfig";

import type {
  DisclosedExchangeDocument,
  DisclosedSftpServer,
} from "@alcove/console-job-api/disclosedConfiguration";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { SftpConnectionFormValues } from "@console/sftpConnectionForm";

// The review step asks for a credential an opened sftp configuration names
// only where the run cannot read its file, and withholds the run until one
// is chosen.

const PASSWORD = "connection.server.password";
const PRIVATE_KEY = "connection.server.private_key";
const PASSPHRASE = "connection.server.private_key_passphrase";

function answer(
  document: Partial<DisclosedExchangeDocument>,
  lists: {
    unreadableCredentials?: Array<string>;
    suppliedCredentials?: Array<string>;
  },
): MountedConfigurationAnswer {
  return {
    kind: "opened",
    document: {
      channel: "sftp",
      server: {
        host: "sftp.partner.example",
        hostKeyFingerprint:
          "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA",
      },
      linkageTerms: getDefaultLinkageTerms("County Health"),
      ...document,
    },
    carriedThrough: [],
    warnings: [],
    ...lists,
  };
}

describe("a credential the run of an opened sftp file cannot read", () => {
  test("is asked for, and the run withheld until it is chosen", () => {
    const { state } = mountedConfigurationRead(
      answer({}, { unreadableCredentials: [PASSWORD] }),
    );
    expect(credentialsToSupply(state)).toEqual([PASSWORD]);
    expect(openedUnreadableCredentials(state)).toEqual({
      settings: [PASSWORD],
      supplied: [],
    });
    expect(unsuppliedCredentialWithheldReason(state)).toContain(PASSWORD);

    const supplied = withSuppliedCredentials(state, [PASSWORD]);
    expect(credentialsToSupply(supplied)).toEqual([]);
    expect(unsuppliedCredentialWithheldReason(supplied)).toBeUndefined();
    expect(openedUnreadableCredentials(supplied)?.supplied).toEqual([PASSWORD]);
    expect(credentialsToSupply(withSuppliedCredentials(supplied, []))).toEqual([
      PASSWORD,
    ]);
  });

  test("a credential the console already holds is not asked for again", () => {
    const { state } = mountedConfigurationRead(
      answer(
        {},
        {
          unreadableCredentials: [PASSWORD, PASSPHRASE],
          suppliedCredentials: [PASSWORD],
        },
      ),
    );
    expect(credentialsToSupply(state)).toEqual([PASSPHRASE]);
  });

  test("a file whose credentials the run reads asks for nothing", () => {
    const { state } = mountedConfigurationRead(answer({}, {}));
    expect(credentialsToSupply(state)).toEqual([]);
    expect(openedUnreadableCredentials(state)).toBeUndefined();
    expect(unsuppliedCredentialWithheldReason(state)).toBeUndefined();
  });

  test("the prompt names the setting and says the file is not changed", () => {
    const prompt = unreadableCredentialPrompt(PASSWORD);
    expect(prompt).toContain(PASSWORD);
    expect(prompt).toContain("not written to alcove.yaml");
  });
});

describe("a save drops a credential held for the run", () => {
  const SERVER: DisclosedSftpServer = {
    host: "sftp.partner.example",
    port: 2222,
    path: "/exchange",
    username: "county",
    credentialMethod: "private_key",
  };
  const OPENED = sftpFormFromServerBlock(SERVER);
  const drops = (
    edit: Partial<SftpConnectionFormValues>,
    unreadableCredentials: Array<string>,
  ): boolean =>
    saveDropsCredentials(
      mountedConfigurationRead(
        answer({ server: SERVER }, { unreadableCredentials }),
      ).state,
      { ...OPENED, ...edit },
    );
  const chosen = { kind: "path", ref: "@/secrets/p" } as const;

  test.each<[string, Partial<SftpConnectionFormValues>]>([
    ["the host", { host: "b.example" }],
    ["the port", { port: "22" }],
    ["no port", { port: "" }],
    ["the username", { username: "x" }],
    ["a credential", { source: chosen }],
    ["a passphrase", { passphrase: chosen }],
  ])("where it writes %s", (_name, edit) => {
    expect(drops(edit, [PASSPHRASE])).toBe(true);
  });

  test.each<[string, Partial<SftpConnectionFormValues>, Array<string>]>([
    ["nothing of the connection", {}, [PASSPHRASE]],
    ["the folder", { remoteDirectory: "/b" }, [PASSPHRASE]],
    ["answering prompts", { keyboardInteractive: true }, [PASSPHRASE]],
    ["a passphrase none is held for", { passphrase: chosen }, [PRIVATE_KEY]],
    ["the host of a file the run can read", { host: "b.example" }, []],
  ])("but not where it writes %s", (_name, edit, unreadable) => {
    expect(drops(edit, unreadable)).toBe(false);
  });
});
