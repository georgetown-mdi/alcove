import { describe, expect, test } from "vitest";

import { EMPTY_HOSTED_SFTP_CONNECTION } from "@exchange/hostedSftpConnection";
import { mintPlanFor } from "@exchange/mintPlan";

import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { MintPlanInputs } from "@exchange/mintPlan";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { SignalingServerProjection } from "@alcove/console-job-api/signalingServer";

const RELAY_URL = "wss://relay.example.org/sftp";

const HOSTED: NonNullable<MintPlanInputs["hostedSftp"]> = {
  values: {
    ...EMPTY_HOSTED_SFTP_CONNECTION,
    host: "sftp.example.org",
    path: "/exchange",
    username: "ana",
  },
  relay: { kind: "set", url: RELAY_URL },
  signInReady: true,
};

const CONSOLE_SFTP: SftpConnectionProjection = {
  host: "sftp.console.example",
  port: 2222,
  path: "/drop",
};

const SERVER: SignalingServerProjection = {
  host: "signal.example.org",
  port: 8443,
  path: "/api/",
  secure: true,
  warnings: [],
};

const FOLDER: JobRendezvousConfig = {
  configured: true,
  locator: "partner-share",
  folderName: "partner-share",
};

const SPLIT_FOLDER: JobRendezvousConfig = {
  configured: true,
  split: true,
  locator: "from-partner",
  folderName: "from-partner",
  outboundLocator: "to-partner",
  outboundFolderName: "to-partner",
};

// Every transport's settings are held, so a plan that read another transport's
// would show it.
function planFor(
  transport: MintPlanInputs["transport"],
  overrides: Partial<MintPlanInputs> = {},
) {
  return mintPlanFor({
    transport,
    signalingServer: SERVER,
    hostedSftp: undefined,
    sftpConnection: CONSOLE_SFTP,
    rendezvous: FOLDER,
    retainFiles: false,
    ...overrides,
  });
}

describe("mintPlanFor", () => {
  test("a browser exchange names no endpoint of its own", () => {
    expect(planFor("browser")).toEqual({ transport: "browser" });
  });

  describe("webrtc", () => {
    test("names the coordination server the console's run dials", () => {
      expect(planFor("webrtc")).toEqual({
        transport: "webrtc",
        connectionEndpoint: {
          channel: "webrtc",
          host: "signal.example.org",
          port: 8443,
          path: "/api/",
        },
        linkOrigin: undefined,
      });
    });

    test("opens the link in the web app the server was found through", () => {
      expect(
        planFor("webrtc", {
          signalingServer: { ...SERVER, webAppOrigin: "https://app.example" },
        }),
      ).toMatchObject({ linkOrigin: "https://app.example" });
    });

    test.each([null, undefined])(
      "is refused with a server of %s",
      (signalingServer) => {
        expect(planFor("webrtc", { signalingServer })).toBeUndefined();
      },
    );
  });

  describe("sftp in this browser", () => {
    test("names the relay in the invitation and not on the accept kit", () => {
      const located = {
        channel: "sftp",
        host: "sftp.example.org",
        path: "/exchange",
      };
      expect(planFor("sftp", { hostedSftp: HOSTED })).toEqual({
        transport: "sftp",
        connectionEndpoint: { ...located, relayUrl: RELAY_URL },
        kitEndpoint: located,
        hostedSftp: {
          connection: {
            channel: "sftp",
            server: {
              host: "sftp.example.org",
              path: "/exchange",
              username: "ana",
            },
          },
          relayUrl: RELAY_URL,
        },
      });
    });

    test("keeps every exchange file where the run does", () => {
      expect(
        planFor("sftp", { hostedSftp: HOSTED, retainFiles: true }),
      ).toMatchObject({
        hostedSftp: { connection: { options: { retainFiles: true } } },
      });
    });

    test.each<[string, Partial<typeof HOSTED>]>([
      [
        "a connection that cannot be used",
        { values: { ...HOSTED.values, host: "" } },
      ],
      ["no relay", { relay: { kind: "none" } }],
      [
        "a relay setting that cannot be read",
        { relay: { kind: "unreadable" } },
      ],
      ["nothing to sign in with", { signInReady: false }],
    ])("is refused with %s", (_case, change) => {
      expect(
        planFor("sftp", { hostedSftp: { ...HOSTED, ...change } }),
      ).toBeUndefined();
    });
  });

  describe("sftp on the console", () => {
    test("names the connection the console holds, on the accept kit too", () => {
      const located = {
        channel: "sftp",
        host: "sftp.console.example",
        port: 2222,
        path: "/drop",
      };
      expect(planFor("sftp")).toEqual({
        transport: "sftp",
        connectionEndpoint: located,
        kitEndpoint: located,
        hostedSftp: undefined,
      });
    });

    test.each([null, undefined])(
      "is refused with a connection of %s",
      (sftpConnection) => {
        expect(planFor("sftp", { sftpConnection })).toBeUndefined();
      },
    );
  });

  describe("a shared folder", () => {
    test("names the folder in the invitation and on the accept kit", () => {
      const located = { channel: "filedrop", path: "partner-share" };
      expect(planFor("filedrop")).toEqual({
        transport: "filedrop",
        connectionEndpoint: located,
        kitEndpoint: located,
      });
    });

    test("prints no name where the console has only a mount point", () => {
      expect(
        planFor("filedrop", {
          rendezvous: { configured: true, locator: "rendezvous" },
        }),
      ).toEqual({
        transport: "filedrop",
        connectionEndpoint: { channel: "filedrop", path: "rendezvous" },
        kitEndpoint: { channel: "filedrop" },
      });
    });

    test("names both folders of a pair", () => {
      expect(
        planFor("filedrop", { rendezvous: SPLIT_FOLDER, retainFiles: true }),
      ).toMatchObject({
        connectionEndpoint: {
          channel: "filedrop",
          inboundPath: "from-partner",
          outboundPath: "to-partner",
        },
      });
    });

    test("is refused for a pair whose run does not keep its files", () => {
      expect(planFor("filedrop", { rendezvous: SPLIT_FOLDER })).toBeUndefined();
    });

    test.each<[string, JobRendezvousConfig | undefined]>([
      ["no answer yet", undefined],
      ["no folder set", { configured: false }],
      ["a folder with no name to send", { configured: true }],
    ])("is refused with %s", (_case, rendezvous) => {
      expect(planFor("filedrop", { rendezvous })).toBeUndefined();
    });
  });
});
