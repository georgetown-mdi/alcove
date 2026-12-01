import { describe, expect, test } from "vitest";

import {
  inviterServerJobConfig,
  inviterServerJobTransport,
} from "@exchange/useInviterExchange";
import { intentFor } from "@psi/jobClient/serverJobExchangeDriver";
import { jobExchangeIntentSchema } from "@jobContract/intentSchemas";

import { VALID_SHARED_SECRET } from "../../utils/jobFixtures";

import type { LinkageTerms, Metadata, Standardization } from "@alcove/core";

// The terms embedded in the minted token: this party is the identity, it SENDS
// `program_code` and requests nothing back. The inviter's server-job config runs
// on these verbatim -- the acceptor is the side that mirrors them.
const mintedTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: false, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "firstName", type: "first_name" },
    { name: "lastName", type: "last_name" },
  ],
  linkageKeys: [
    { name: "first", elements: [{ field: "firstName" }] },
    { name: "last", elements: [{ field: "lastName" }] },
  ],
  payload: {
    send: [{ name: "program_code" }],
  },
};

// The inviter's OWN authored column metadata, as the mint resolved it. `secret` is
// roled `ignored`: the server-job path must hold these edits so the console's
// CLI honors them rather than inferring metadata from the column names.
const mintedMetadata: Metadata = [
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  { name: "program_code", type: "other", role: "payload", isPayload: true },
  { name: "secret", type: "other", role: "ignored", isPayload: true },
];

const mintedStandardization: Standardization = [
  {
    output: "firstName",
    input: "first_name",
    steps: [{ function: "trim" }, { function: "to_lowercase" }],
  },
];

const sharedSecret = "a".repeat(43);

const minted = {
  linkageTerms: mintedTerms,
  sharedSecret,
  metadata: mintedMetadata,
  standardization: mintedStandardization,
};

/** The id `POST /api/jobs/invitation` answered for a console WebRTC mint. */
const CONSOLE_INVITATION = "0b5f3a52-6c1d-4e8f-9a2b-3c4d5e6f7a8b";

/** A console WebRTC mint: the CLI holds the secret, so the browser does not. */
const consoleMinted = {
  ...minted,
  sharedSecret: undefined,
  consoleInvitation: CONSOLE_INVITATION,
};

const inputCsv =
  "first_name,last_name,program_code,secret\nAlice,Smith,42,shh\n";

function configFor() {
  return inviterServerJobConfig({
    minted,
    inputSource: { kind: "inline", csv: inputCsv },
    transport: { channel: "filedrop" },
  });
}

describe("inviterServerJobConfig includes the party's own field delimiter", () => {
  // The console reads the operator's mounted file, so the choice made at the file
  // step only takes effect if it reaches the intent the driver POSTs. Absent, the
  // run reads and writes commas, so the config states nothing rather than a
  // default nobody chose.
  test("holds the operator's choice for the driver to state in the intent", () => {
    const config = inviterServerJobConfig({
      minted,
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "filedrop" },
      csvDelimiter: "\t",
    });
    expect(config.csvDelimiter).toBe("\t");
  });

  test("holds the detect choice as the value of its own", () => {
    const config = inviterServerJobConfig({
      minted,
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "filedrop" },
      csvDelimiter: "detect",
    });
    expect(config.csvDelimiter).toBe("detect");
  });

  test("holds none when the operator named none", () => {
    expect(configFor().csvDelimiter).toBeUndefined();
  });
});

describe("inviterServerJobConfig", () => {
  test("states the inviter side", () => {
    expect(configFor().side).toBe("inviter");
  });

  test("runs on the minted terms verbatim, not a re-derived set", () => {
    // The set the partner adopts from the token and the set this run executes on
    // must be one and the same, or the terms-compatibility handshake fails.
    const config = configFor();

    expect(config.linkageTerms).toBe(mintedTerms);
    expect(config.linkageTerms.identity).toBe("County Health Department");
    expect(config.linkageTerms.output).toStrictEqual({
      expectsOutput: false,
      shareWithPartner: true,
    });
  });

  test("holds the inline CSV source and the mint's shared secret verbatim", () => {
    const config = configFor();

    expect(config.inputSource).toEqual({ kind: "inline", csv: inputCsv });
    expect(config.sharedSecret).toBe(sharedSecret);
  });

  test("sends no secret for a run of the opened configuration", () => {
    // That run uses the key file beside the configuration on the server, so
    // the minted secret never leaves the browser and the intent states none.
    const config = inviterServerJobConfig({
      minted,
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "filedrop" },
      mountedConfigurationOpened: true,
    });
    expect(config.sharedSecret).toBeUndefined();
    expect(config.mountedConfigurationOpened).toBe(true);
    const intent = intentFor(config);
    expect("sharedSecret" in intent).toBe(false);
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("builds the webrtc arm, which names no server", () => {
    const config = inviterServerJobConfig({
      minted: consoleMinted,
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "webrtc" },
      options: { peerTimeoutMs: 60_000 },
    });
    const intent = intentFor(config);
    expect(intent.channel).toBe("webrtc");
    expect(intent.side).toBe("inviter");
    expect(intent).toMatchObject({ invitation: CONSOLE_INVITATION });
    expect("sharedSecret" in intent).toBe(false);
    expect("server" in intent).toBe(false);
    expect(
      jobExchangeIntentSchema.safeParse(intent).error?.issues,
    ).toBeUndefined();
  });

  test("a webrtc run of the opened configuration sends no secret", () => {
    const intent = intentFor(
      inviterServerJobConfig({
        minted: { ...minted, sharedSecret: VALID_SHARED_SECRET },
        inputSource: { kind: "inline", csv: inputCsv },
        transport: { channel: "webrtc" },
        mountedConfigurationOpened: true,
      }),
    );
    expect(intent).toMatchObject({
      channel: "webrtc",
      mountedConfigurationOpened: true,
    });
    expect(intent.sharedSecret).toBeUndefined();
    expect(
      jobExchangeIntentSchema.safeParse(intent).error?.issues,
    ).toBeUndefined();
  });

  test("the webrtc arm names the server its invitation names", () => {
    const transport = inviterServerJobTransport("webrtc", {
      connectionEndpoint: {
        channel: "webrtc",
        host: "peers.test",
        port: 8443,
        path: "/psi/",
      },
    });
    expect(transport).toEqual({
      channel: "webrtc",
      signalingServer: { host: "peers.test", port: 8443, path: "/psi/" },
    });
    const intent = intentFor(
      inviterServerJobConfig({
        minted: consoleMinted,
        inputSource: { kind: "inline", csv: inputCsv },
        transport,
      }),
    );
    expect(intent).toMatchObject({
      channel: "webrtc",
      signalingServer: { host: "peers.test", port: 8443, path: "/psi/" },
    });
    expect(
      jobExchangeIntentSchema.safeParse(intent).error?.issues,
    ).toBeUndefined();
    // An invitation naming no server names none, which the console refuses.
    expect(inviterServerJobTransport("webrtc", {})).toEqual({
      channel: "webrtc",
    });
    // An endpoint the console cannot mint is a defect, never a guessed path.
    expect(() =>
      inviterServerJobTransport("webrtc", {
        connectionEndpoint: { channel: "webrtc", host: "peers.test" },
      }),
    ).toThrow("no host or no path");
    expect(() =>
      inviterServerJobTransport("webrtc", {
        connectionEndpoint: { channel: "webrtc", host: "", path: "/psi/" },
      }),
    ).toThrow("no host or no path");
    expect(inviterServerJobTransport("sftp", {})).toEqual({ channel: "sftp" });
  });

  test("the webrtc arm names the relay its invitation names", () => {
    const relay = { turn: ["turns:relay.example.org:443?transport=tcp"] };
    const transport = inviterServerJobTransport("webrtc", {
      connectionEndpoint: {
        channel: "webrtc",
        host: "peers.test",
        path: "/psi/",
        relay,
      },
    });
    expect(transport).toEqual({
      channel: "webrtc",
      signalingServer: { host: "peers.test", path: "/psi/", relay },
    });
    const intent = intentFor(
      inviterServerJobConfig({
        minted: consoleMinted,
        inputSource: { kind: "inline", csv: inputCsv },
        transport,
      }),
    );
    expect(
      jobExchangeIntentSchema.safeParse(intent).error?.issues,
    ).toBeUndefined();
  });

  test("a run of the opened configuration names no server, dialing its file's", () => {
    const transport = inviterServerJobTransport(
      "webrtc",
      {
        connectionEndpoint: {
          channel: "webrtc",
          host: "elsewhere.test",
          path: "/",
        },
      },
      true,
    );
    expect(transport).toEqual({ channel: "webrtc" });
    const intent = intentFor(
      inviterServerJobConfig({
        minted: { ...minted, sharedSecret: VALID_SHARED_SECRET },
        inputSource: { kind: "inline", csv: inputCsv },
        transport,
        mountedConfigurationOpened: true,
      }),
    );
    expect(intent).not.toHaveProperty("signalingServer");
    expect(intent).toMatchObject({ mountedConfigurationOpened: true });
    expect(
      jobExchangeIntentSchema.safeParse(intent).error?.issues,
    ).toBeUndefined();
  });

  test("forwards the operator's conversion of the opened configuration", () => {
    const config = inviterServerJobConfig({
      minted,
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "filedrop" },
      mountedConfigurationOpened: true,
      mountedConfigurationConverted: true,
    });
    const intent = intentFor(config);
    expect(intent.mountedConfigurationConverted).toBe(true);
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("threads a console workFile reference through as the input source verbatim", () => {
    // The console invite sources from the operator-mounted file: the driver config
    // holds only the reference (name + profiled freshness pair), never content, so
    // the console's create can resolve and freshness-check the mounted file.
    const workFile = {
      kind: "workFile" as const,
      name: "clients.csv",
      sizeBytes: 4096,
      modifiedAt: 1_700_000_000_000,
    };
    const config = inviterServerJobConfig({
      minted,
      inputSource: workFile,
      transport: { channel: "filedrop" },
    });
    expect(config.inputSource).toEqual(workFile);
  });

  test("rides the transport it is given (filedrop)", () => {
    expect(configFor().transport).toEqual({ channel: "filedrop" });
  });

  test("rides the sftp transport for a console SFTP invite", () => {
    // The console SFTP invite runs the same server job on the sftp intent arm; the
    // arm holds no connection field (the console reads the operator-authored
    // connection off GET /api/jobs/sftp), so only the channel changes here.
    const config = inviterServerJobConfig({
      minted,
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "sftp" },
    });
    expect(config.transport).toEqual({ channel: "sftp" });
    // Everything below the transport discriminant is channel-independent.
    expect(config.side).toBe("inviter");
    expect(config.linkageTerms).toBe(mintedTerms);
  });

  test("holds the mint's authored metadata and standardization", () => {
    const config = configFor();

    expect(config.metadata).toEqual(mintedMetadata);
    expect(config.standardization).toEqual(mintedStandardization);
  });

  test("forwards an unresolved metadata or standardization as absent", () => {
    // The mint's own guards leave these undefined; forwarding the key with an
    // undefined value would send an explicit null through the intent schema.
    const config = inviterServerJobConfig({
      minted: { linkageTerms: mintedTerms, sharedSecret },
      inputSource: { kind: "inline", csv: inputCsv },
      transport: { channel: "filedrop" },
    });
    expect(config).not.toHaveProperty("metadata");
    expect(config).not.toHaveProperty("standardization");
  });
});
