import { describe, expect, test } from "vitest";

import { ConnectionConfigSchema } from "@alcove/core";

import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  hostedSftpConnection,
  hostedSftpConnectionErrors,
  runPasswordError,
} from "@exchange/hostedSftpConnection";

const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";

const FILLED = {
  ...EMPTY_HOSTED_SFTP_CONNECTION,
  host: " sftp.example.org ",
  username: " ana ",
};

describe("hostedSftpConnectionErrors", () => {
  test("asks for the server and the username", () => {
    expect(hostedSftpConnectionErrors(EMPTY_HOSTED_SFTP_CONNECTION)).toEqual({
      host: "Enter the SFTP server address.",
      username: "Enter the username for the SFTP account.",
    });
  });

  test.each([
    ["host", { host: "sftp://ana@sftp.example.org" }],
    ["port", { port: "70000" }],
    ["hostKeyFingerprint", { hostKeyFingerprint: "SHA256:short" }],
  ] as const)("refuses a bad %s", (field, change) => {
    expect(
      Object.keys(hostedSftpConnectionErrors({ ...FILLED, ...change })),
    ).toEqual([field]);
  });

  test.each(["1e1", "0x16", "22.0", "+22", "-22"])(
    "refuses the port %s, which is not decimal digits",
    (port) => {
      expect(hostedSftpConnectionErrors({ ...FILLED, port })).toEqual({
        port: "Enter a port number between 1 and 65535.",
      });
    },
  );

  test("takes a port of decimal digits around which spaces were typed", () => {
    expect(hostedSftpConnectionErrors({ ...FILLED, port: " 2222 " })).toEqual(
      {},
    );
  });
});

describe("hostedSftpConnection", () => {
  test("builds an SFTP connection with no credential and no pin from the required fields", () => {
    const connection = hostedSftpConnection(FILLED);
    expect(connection).toEqual({
      channel: "sftp",
      server: { host: "sftp.example.org", username: "ana" },
    });
    expect(ConnectionConfigSchema.parse(connection)).toEqual(connection);
  });

  test("states the port, the directory and each fingerprint given", () => {
    expect(
      hostedSftpConnection({
        ...FILLED,
        port: "2222",
        path: "/exchange",
        hostKeyFingerprint: ` ${FINGERPRINT}, `,
      })?.server,
    ).toEqual({
      host: "sftp.example.org",
      port: 2222,
      path: "/exchange",
      username: "ana",
      hostKeyFingerprint: [FINGERPRINT],
    });
  });

  test("builds nothing while a field has an error", () => {
    expect(hostedSftpConnection(EMPTY_HOSTED_SFTP_CONNECTION)).toBeUndefined();
  });
});

describe("runPasswordError", () => {
  test("asks for a password only when none is typed; a space is a password", () => {
    expect(runPasswordError("")).toBe(
      "Enter the password for the SFTP account.",
    );
    expect(runPasswordError(" ")).toBeUndefined();
  });
});
