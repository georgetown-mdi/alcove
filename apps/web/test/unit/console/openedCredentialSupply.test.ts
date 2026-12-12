import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/core";

import {
  credentialsToSupply,
  mountedConfigurationRead,
  openedUnreadableCredentials,
  unreadableCredentialPrompt,
  unsuppliedCredentialWithheldReason,
  withSuppliedCredentials,
} from "@console/mountedConfiguration";

import type { DisclosedExchangeDocument } from "@jobContract/disclosedConfiguration";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";

// The review step asks for a credential an opened sftp configuration names
// only where the run cannot read its file, and withholds the run until one
// is chosen.

const PASSWORD = "connection.server.password";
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

  test("a configuration the console composes asks for nothing", () => {
    const { state } = mountedConfigurationRead(
      answer(
        { channel: "filedrop", server: undefined },
        { unreadableCredentials: [PASSWORD] },
      ),
    );
    expect(credentialsToSupply(state)).toEqual([]);
    expect(openedUnreadableCredentials(state)).toBeUndefined();
  });

  test("the prompt names the setting and says the file is not changed", () => {
    const prompt = unreadableCredentialPrompt(PASSWORD);
    expect(prompt).toContain(PASSWORD);
    expect(prompt).toContain("not written to alcove.yaml");
  });
});
