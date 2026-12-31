import { managedRecordFixture } from "./managedRecordFixture";

import { SFTP_RECORD_FIELDS } from "./sftpNoShow";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** The parts of a record a setting no run can use may be in. */
type HeldFields = Partial<
  Pick<
    ManagedExchangeRecord,
    "exchangeFile" | "ownRelay" | "sftpRelayUrl" | "side"
  >
>;

/** One kind of setting that holds a saved exchange's runs. */
export interface HeldRecordCase {
  /** The kind, as a test names it. */
  kind: string;
  fields: HeldFields;
  /** The setting as the page and the row name it. */
  names: { page: string; row: string };
  /** Where the page sends the operator to correct it. */
  remedy: string;
}

const { exchangeFile: WEBRTC_FILE } = managedRecordFixture();
const { exchangeFile: SFTP_FILE, sftpRelayUrl } = SFTP_RECORD_FIELDS;

function webrtc(
  connection: Partial<
    Extract<ExchangeSpec["connection"], { channel: "webrtc" }>
  >,
): ExchangeSpec {
  return {
    ...WEBRTC_FILE,
    connection: { ...WEBRTC_FILE.connection, ...connection },
  } as ExchangeSpec;
}

function sftp(
  server: Record<string, unknown>,
  options?: Record<string, unknown>,
): HeldFields {
  const { connection } = SFTP_FILE;
  if (connection.channel !== "sftp") throw new Error("the fixture is sftp");
  return {
    sftpRelayUrl,
    exchangeFile: {
      ...SFTP_FILE,
      connection: {
        ...connection,
        server: { ...connection.server, ...server },
        ...(options !== undefined && { options }),
      },
    },
  };
}

const EXPORT_AND_IMPORT = "Export it for the command line, and correct that in";
const ASK_AGAIN = "until your partner invites you again";

const BAD_HOST = webrtc({
  server: { host: "signaling.example.org/exchange" },
});

/** A case for every kind of setting that holds a saved exchange's runs. */
export const HELD_RECORD_CASES: ReadonlyArray<HeldRecordCase> = [
  {
    kind: "a url in its own relay",
    fields: { ownRelay: { turn: ["turns:relay.example.org:443,"], stun: [] } },
    names: {
      page: "TURN server urls under Connection settings",
      row: "TURN server urls",
    },
    remedy: "under Connection settings",
  },
  {
    kind: "a port in its own relay",
    fields: { ownRelay: { turn: [], stun: ["stun:stun.example.org:99999"] } },
    names: {
      page: "STUN server urls under Connection settings",
      row: "STUN server urls",
    },
    remedy: "under Connection settings",
  },
  {
    kind: "a relay port in its exchange file",
    fields: {
      exchangeFile: webrtc({ stun: ["stun:stun.example.org:99999"] }),
    },
    names: {
      page: "STUN",
      row: "the STUN server list this exchange was set up with",
    },
    remedy: "until you set up this exchange again",
  },
  {
    kind: "a TURN url in its exchange file",
    fields: {
      exchangeFile: webrtc({ turn: [{ url: "turn:relay.example.org:0" }] }),
    },
    names: {
      page: "TURN",
      row: "the TURN server list this exchange was set up with",
    },
    remedy: "until you set up this exchange again",
  },
  {
    kind: "a url in the relay its partner's invitation named",
    fields: {
      side: "acceptor",
      exchangeFile: webrtc({
        invitationRelay: { turn: ["turns:relay.example.org:443,"] },
      }),
    },
    names: {
      page: "TURN",
      row: "the TURN server list in your partner's invitation",
    },
    remedy: "invit",
  },
  {
    kind: "the coordination server of the inviting party",
    fields: { exchangeFile: BAD_HOST },
    names: {
      page: "The Coordination server under Connection settings",
      row: "the coordination server",
    },
    remedy: "until you correct it there and save",
  },
  {
    kind: "the coordination server of the accepting party",
    fields: { exchangeFile: BAD_HOST, side: "acceptor" },
    names: {
      page: "The coordination server in your partner's invitation",
      row: "the coordination server in your partner's invitation",
    },
    remedy: ASK_AGAIN,
  },
  {
    kind: "the SFTP host",
    fields: sftp({ host: "sftp://sftp.example.org" }),
    names: { page: "the SFTP server address", row: "the SFTP server address" },
    remedy: "until you correct this there and save",
  },
  {
    kind: "the SFTP username",
    fields: sftp({ username: "" }),
    names: { page: "the SFTP username", row: "the SFTP username" },
    remedy: "until you correct this there and save",
  },
  {
    kind: "an SFTP host key pin naming no file",
    fields: sftp({ hostKeyFingerprint: "@" }),
    names: {
      page: "connection.server.host_key_fingerprint",
      row: "connection.server.host_key_fingerprint",
    },
    remedy: EXPORT_AND_IMPORT,
  },
  {
    kind: "the SFTP folder",
    fields: sftp({ path: "/drop\0in" }),
    names: { page: "the SFTP folder", row: "the SFTP folder" },
    remedy: "until you correct this there and save",
  },
  {
    kind: "the SFTP peer id",
    fields: sftp({}, { peerId: "site/one", timestampInFilename: true }),
    names: {
      page: "connection.options.peer_id",
      row: "connection.options.peer_id",
    },
    remedy: EXPORT_AND_IMPORT,
  },
  {
    kind: "a standardization step",
    fields: {
      exchangeFile: {
        ...WEBRTC_FILE,
        standardization: [
          {
            output: "last_name",
            input: "last_name",
            steps: [{ function: "substring", params: { start: 0, length: 3 } }],
          },
        ],
      },
    },
    names: {
      page: 'standardization, step 1 for "last_name"',
      row: 'standardization, step 1 for "last_name"',
    },
    remedy: EXPORT_AND_IMPORT,
  },
  {
    kind: "a standardization output",
    fields: {
      exchangeFile: {
        ...WEBRTC_FILE,
        standardization: [{ output: "no_such_field", input: "last_name" }],
      },
    },
    names: {
      page: 'standardization, the output "no_such_field"',
      row: 'standardization, the output "no_such_field"',
    },
    remedy: EXPORT_AND_IMPORT,
  },
];

/** The fields of the case named `kind`. */
export function heldRecordFields(kind: string): HeldFields {
  const found = HELD_RECORD_CASES.find((each) => each.kind === kind);
  if (found === undefined) throw new Error(`no held case named ${kind}`);
  return found.fields;
}
