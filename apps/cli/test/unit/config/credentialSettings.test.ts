import { describe, expect, test } from "vitest";

import { isCredentialSetting } from "../../../src/config/credentialSettings";

describe("isCredentialSetting", () => {
  test.each([
    "connection.server.password",
    "connection.server.private_key",
    "connection.server.private_key_passphrase",
    "connection.turn.0.credential",
    "connection.server.provision.auth.bearer",
    "connection.turn.0.api_token",
    "connection.server.key",
    "connection.server.provision.auth",
    "connection.server.provision.auth.username",
  ])("%s is a credential", (setting) => {
    expect(isCredentialSetting(setting.split("."))).toBe(true);
  });

  test.each([
    "connection.server.host",
    "connection.server.username",
    "connection.turn.0.username",
    "connection.server.provision.host",
    "connection.turn.0.key_id",
    // A credential's name outside the connection.
    "key_store.auth.password",
    "linkage_terms.identity",
  ])("%s is not", (setting) => {
    expect(isCredentialSetting(setting.split("."))).toBe(false);
  });
});
