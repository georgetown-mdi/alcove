import { describe, expect, test } from "vitest";

import { ConnectionConfigSchema } from "@alcove/connection-settings/connection";

import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  acceptedHostedSftpConnection,
  hostedSftpConnection,
  hostedSftpConnectionErrors,
  hostedSftpCreateHeld,
  hostedSftpPasted,
  hostedSftpStartHeld,
  invitingHostedSftpConnection,
} from "@exchange/hostedSftpConnection";
import {
  SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
  SPLIT_DIRECTORY_DISTINCT_REQUIREMENT,
  SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
} from "@psi/sftpServerFields";
import { acceptorHostedSftpValues } from "@web/AcceptorHostedSftpCard";
import { emptySftpSignIn } from "@exchange/sftpSignIn";

import type { SFTPEndpoint } from "@alcove/exchange-file/invitation";
import type { SftpRelayForExchange } from "@psi/transport/sftpRelaySetting";

const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";

const PASSWORD = { method: "password", password: "pw" } as const;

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

describe("hostedSftpPasted", () => {
  test("changes only the fields the address states", () => {
    expect(
      hostedSftpPasted({
        host: "sftp.example.gov",
        username: "ana",
        directory: "/drop",
      }),
    ).toEqual({
      host: "sftp.example.gov",
      username: "ana",
      path: "/drop",
    });
  });
});

describe("a separate outbound directory", () => {
  const SPLIT = { ...FILLED, path: " /in ", outboundPath: " /out " };
  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };

  test("asks for the inbound half under the first directory", () => {
    const values = { ...FILLED, outboundPath: "/out" };
    expect(hostedSftpConnectionErrors(values)).toEqual({
      path: SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
    });
    expect(hostedSftpCreateHeld(values, PASSWORD, true)).toEqual({
      line: "Enter the folder your partner writes to above to create the invitation.",
      kind: "waiting",
    });
  });

  test("requires the outbound half once separate folders are chosen", () => {
    for (const path of ["", "/in"])
      for (const outboundPath of ["", "  "]) {
        const values = { ...FILLED, path, outboundPath };
        expect(hostedSftpConnectionErrors(values)).toEqual({
          ...(path === ""
            ? { path: SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT }
            : {}),
          outboundPath: SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
        });
        expect(hostedSftpCreateHeld(values, PASSWORD, true)).toEqual({
          line:
            path === ""
              ? "Enter the folder your partner writes to above to create the invitation."
              : "Enter the folder you write to above to create the invitation.",
          kind: "waiting",
        });
        expect(invitingHostedSftpConnection(values, true)).toBeUndefined();
      }
  });

  test("refuses one directory named twice", () => {
    const values = { ...FILLED, path: "/one", outboundPath: "/one/" };
    expect(hostedSftpConnectionErrors(values)).toEqual({
      outboundPath: SPLIT_DIRECTORY_DISTINCT_REQUIREMENT,
    });
    expect(hostedSftpCreateHeld(values, PASSWORD, true)).toEqual({
      line: "Correct the SFTP connection above to create the invitation.",
      kind: "refused",
    });
  });

  test.each([
    ["chose to", true],
    ["did not choose to", false],
  ])(
    "separate folders keep the files where the inviter %s",
    (_label, keeps) => {
      const connection = invitingHostedSftpConnection(SPLIT, keeps);
      expect(connection).toEqual({
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          inboundPath: "/in",
          outboundPath: "/out",
          username: "ana",
        },
        options: RETAIN,
      });
      expect(ConnectionConfigSchema.safeParse(connection).success).toBe(true);
    },
  );

  test("keeps the files in one directory where the inviter chose to", () => {
    expect(
      invitingHostedSftpConnection({ ...FILLED, path: "/exchange" }, true),
    ).toEqual({
      channel: "sftp",
      server: { host: "sftp.example.org", path: "/exchange", username: "ana" },
      options: RETAIN,
    });
  });

  test("states no file handling by default", () => {
    expect(invitingHostedSftpConnection(FILLED, false)).toEqual({
      channel: "sftp",
      server: { host: "sftp.example.org", username: "ana" },
    });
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

describe("hostedSftpCreateHeld", () => {
  // In the card's reading order: the relay, then each field.
  test.each([
    {
      name: "no relay",
      values: FILLED,
      password: "pw",
      relaySet: false,
      held: "Set the SFTP relay above to create the invitation.",
    },
    {
      name: "no server",
      values: EMPTY_HOSTED_SFTP_CONNECTION,
      password: "",
      relaySet: true,
      held: "Enter the SFTP server address above to create the invitation.",
    },
    {
      name: "a server address it refuses",
      values: { ...FILLED, host: "sftp://sftp.example.org" },
      password: "",
      relaySet: true,
      held: "Correct the SFTP connection above to create the invitation.",
    },
    {
      name: "a port it refuses",
      values: { ...FILLED, port: "70000", username: "" },
      password: "",
      relaySet: true,
      held: "Correct the SFTP connection above to create the invitation.",
    },
    {
      name: "no username",
      values: { ...FILLED, username: " " },
      password: "",
      relaySet: true,
      held: "Enter the username above to create the invitation.",
    },
    {
      name: "no password",
      values: FILLED,
      password: "",
      relaySet: true,
      held: "Enter the password above to create the invitation.",
    },
    {
      name: "a fingerprint it refuses",
      values: { ...FILLED, hostKeyFingerprint: "SHA256:short" },
      password: "pw",
      relaySet: true,
      held: "Correct the SFTP connection above to create the invitation.",
    },
  ])("names $name", ({ values, password, relaySet, held }) => {
    expect(
      hostedSftpCreateHeld(values, { method: "password", password }, relaySet),
    ).toEqual({
      line: held,
      kind: held.startsWith("Correct") ? "refused" : "waiting",
    });
  });

  test("holds nothing once the relay, the connection and the password are set", () => {
    expect(hostedSftpCreateHeld(FILLED, PASSWORD, true)).toBeUndefined();
  });
});

describe("hostedSftpStartHeld", () => {
  const RELAY: SftpRelayForExchange = {
    kind: "invitation",
    url: "wss://relay.example.org/sftp",
  };

  test.each([
    [
      "no relay is set here or named by the invitation",
      FILLED,
      "pw",
      { kind: "none" },
      "Set the SFTP relay above to start the exchange.",
    ],
    [
      "this browser's relay setting cannot be read",
      FILLED,
      "pw",
      { kind: "unreadable" },
      "Change or remove the SFTP relay setting above to start the exchange.",
    ],
    [
      "the username is blank",
      { ...FILLED, username: " " },
      "pw",
      RELAY,
      "Enter the username above to start the exchange.",
    ],
    [
      "the password is blank",
      FILLED,
      "",
      RELAY,
      "Enter the password above to start the exchange.",
    ],
    [
      "the fingerprint does not read",
      { ...FILLED, hostKeyFingerprint: "not a fingerprint" },
      "pw",
      RELAY,
      "Correct the server fingerprint above to start the exchange.",
    ],
  ] as const)(
    "holds the start where %s",
    (_, values, password, relay, held) => {
      expect(
        hostedSftpStartHeld(values, { method: "password", password }, relay),
      ).toBe(held);
    },
  );

  test("holds nothing through either party's relay once the account is typed", () => {
    expect(hostedSftpStartHeld(FILLED, PASSWORD, RELAY)).toBeUndefined();
    expect(
      hostedSftpStartHeld(FILLED, PASSWORD, { kind: "own", url: RELAY.url }),
    ).toBeUndefined();
  });
});

test("a key-file sign-in holds the run until its file is open", () => {
  const signIn = emptySftpSignIn("key-file");
  expect(hostedSftpCreateHeld(FILLED, signIn, true)?.line).toBe(
    "Choose and open your private key file above to create the invitation.",
  );
  expect(
    hostedSftpStartHeld(FILLED, signIn, {
      kind: "own",
      url: "wss://relay.example.org/sftp",
    }),
  ).toBe("Choose and open your private key file above to start the exchange.");
});

describe("acceptedHostedSftpConnection", () => {
  const ACCOUNT = { username: "ana", hostKeyFingerprint: "" };
  const ONE_FOLDER: SFTPEndpoint = {
    channel: "sftp",
    host: "sftp.example.org",
    path: "/exchange",
  };
  const SPLIT: SFTPEndpoint = {
    channel: "sftp",
    host: "sftp.example.org",
    inboundPath: "/inviter-in",
    outboundPath: "/inviter-out",
  };
  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };
  const accepted = (endpoint: SFTPEndpoint, inviterRetainsFiles?: boolean) =>
    acceptedHostedSftpConnection(acceptorHostedSftpValues(endpoint, ACCOUNT), {
      connectionEndpoint: endpoint,
      ...(inviterRetainsFiles !== undefined && { inviterRetainsFiles }),
    });

  test.each([true, undefined])(
    "reads the inviter's outbound folder, writes its inbound one and keeps the files (declared: %s)",
    (declared) => {
      const connection = accepted(SPLIT, declared);
      expect(connection).toEqual({
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          inboundPath: "/inviter-out",
          outboundPath: "/inviter-in",
          username: "ana",
        },
        options: RETAIN,
      });
      expect(ConnectionConfigSchema.safeParse(connection).success).toBe(true);
    },
  );

  test.each([" /exchange ", " "])(
    "uses the invitation's one folder %j as it is written",
    (path) => {
      expect(accepted({ ...ONE_FOLDER, path })?.server.path).toBe(path);
    },
  );

  test("keeps the files in one folder where the inviter declares it keeps them", () => {
    const connection = accepted(ONE_FOLDER, true);
    expect(connection).toEqual({
      channel: "sftp",
      server: { host: "sftp.example.org", path: "/exchange", username: "ana" },
      options: RETAIN,
    });
    expect(ConnectionConfigSchema.safeParse(connection).success).toBe(true);
  });

  test.each([false, undefined])(
    "runs Alcove's default file handling where the declaration is %s",
    (declared) => {
      expect(accepted(ONE_FOLDER, declared)).toEqual({
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          path: "/exchange",
          username: "ana",
        },
      });
    },
  );
});
