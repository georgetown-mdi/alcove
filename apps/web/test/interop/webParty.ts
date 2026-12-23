import { createReadStream } from "node:fs";

import { prepareForExchange, runExchange } from "@alcove/core/exchange";
import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";
import { decodeInvitation } from "@alcove/core/config/invitation";
import { fromEventConnection } from "@alcove/core/connection/messageConnection";
import { loadCSVFile } from "@alcove/core/file";
import { loadPsiBackend } from "@alcove/core/psi/psiBackend";

import {
  acceptedInvitationPin,
  browserRunSigningOptions,
} from "@psi/browserSigning";
import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import { authenticateExchange } from "@psi/authenticateExchange";
import { generateInvitation } from "@psi/invitation";
import { inviterExchangeDataSpec } from "@psi/authoring/advancedInviteTerms";
import { prepareAcceptorExchange } from "@exchange/acceptorExchange";

import { HarnessFileDropClient } from "./fileDropTransport";

import type { ExchangeResult, PreparedExchange } from "@alcove/core/exchange";
import type { CSVRow } from "@alcove/core/file";
import type { HandshakeRole } from "@alcove/core/connection/handshakeRole";
import type { MessageConnection } from "@alcove/core/connection/messageConnection";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

/** The CSV a party links on, parsed through the same core reader both runtimes
 * use, so a divergence here cannot be mistaken for a protocol one. */
async function readCsv(
  inputCsvPath: string,
): Promise<{ rawRows: Array<CSVRow>; columns: Array<string> }> {
  const parsed = await loadCSVFile(createReadStream(inputCsvPath));
  return { rawRows: parsed.data, columns: parsed.meta.fields ?? [] };
}

/** A web party's credential and prepared half of an exchange, whichever seat it
 * came from. */
export interface WebPartySetup {
  prepared: PreparedExchange;
  sharedSecret: string;
  expires?: string;
  /** The identity a signing party signs its receipt with, from this browser's
   * store; absent, the party signs nothing. */
  signer?: SigningKeyHandle;
  /** The inviter's signing fingerprint the accepted invitation states, which
   * a signing acceptor pins; absent, it pins at first contact. */
  partnerFingerprint?: string;
}

/** What a web party mints when it holds the inviter seat: its own setup plus the
 * token the CLI party accepts. */
export interface WebInvitation extends WebPartySetup {
  encoded: string;
}

/**
 * The web app's acceptor seat: adopt a partner's invitation and assemble this
 * party's half of the exchange from it.
 *
 * Every step is the app's own (apps/web/src/exchange): the confirm-columns editor's
 * seed over this file's header, the recommended per-type cleaning it derives, the
 * launch payload it hands off, and `prepareAcceptorExchange`'s terms adoption
 * with its disclosed-payload and partner-deduplicate commitments. What the harness
 * supplies is the CSV and the name -- an acceptor who opened the file and edited
 * nothing.
 */
export async function acceptAsWebParty(params: {
  token: string;
  identity: string;
  inputCsvPath: string;
}): Promise<WebPartySetup> {
  const { token, identity, inputCsvPath } = params;
  const decoded = await decodeInvitation(token);
  const { rawRows, columns } = await readCsv(inputCsvPath);
  const { edits } = acceptorLaunchPayload(
    acceptorColumnsEditorState(
      acceptorInitialColumnsState(columns),
      decoded.linkageTerms,
      rawRows,
    ),
  );
  return {
    prepared: prepareAcceptorExchange({
      linkageTerms: decoded.linkageTerms,
      acceptorName: identity,
      edits,
      rawRows,
      columns,
      // The interop party leaves this seat's own side closed, the value an
      // accept with no control derives.
      deduplicate: false,
    }),
    sharedSecret: decoded.sharedSecret,
    expires: decoded.expires,
    ...acceptedInvitationPin(decoded),
  };
}

/**
 * The web app's inviter seat: mint an invitation naming the shared file-drop
 * directory, and assemble this party's half on the terms the token holds.
 *
 * `generateInvitation` is the app's own mint, taken on its `profiledColumns`
 * branch (the console's, where columns are known without the browser parsing
 * the file) since that is the branch a node host's CSV handling can reach.
 * It returns no rows on that branch (the console hands the run to the CLI),
 * so the rows this party links on are read here and bound through
 * `inviterExchangeDataSpec`, the app's own inviter spec assembly.
 */
export async function inviteAsWebParty(params: {
  identity: string;
  inputCsvPath: string;
  dropDir: string;
  /** The fingerprint of the identity this party signs with, which the
   * invitation states; absent where it signs nothing. */
  signingFingerprint?: string;
}): Promise<WebInvitation> {
  const { identity, inputCsvPath, dropDir, signingFingerprint } = params;
  const { rawRows, columns } = await readCsv(inputCsvPath);
  const minted = await generateInvitation({
    allowedRelays: undefined,
    inviterName: identity,
    profiledColumns: columns,
    location: {
      origin: "http://127.0.0.1:3000",
      signaling: {
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
        secure: false,
      },
    },
    connectionEndpoint: { channel: "filedrop", path: dropDir },
    ...(signingFingerprint !== undefined
      ? { inviterSigningFingerprint: signingFingerprint }
      : {}),
  });
  return {
    encoded: minted.encoded,
    sharedSecret: minted.sharedSecret,
    expires: minted.expires,
    prepared: prepareForExchange(
      inviterExchangeDataSpec(minted.linkageTerms),
      identity,
      rawRows,
      columns,
    ),
  };
}

/** One web party's completed exchange. */
export interface WebPartyOutcome {
  /** The partner's declared identity, read off the agreed terms. */
  partnerIdentity: string | undefined;
  /** The matched (own row, partner row) pairs, ascending by own row. */
  pairs: Array<[number, number]>;
  /** The next shared secret the terms exchange stored, base64url. */
  nextSecret: string | undefined;
  /** The role the rendezvous gave this party in the handshake. */
  handshakeRole: HandshakeRole;
  /** The whole result, for a test that builds the app's downloads from it. */
  result: ExchangeResult;
}

/** The matched pairs an exchange result holds, ordered so two parties'
 * mirrored tables compare directly. */
function matchedPairs(
  associationTable: [Array<number>, Array<number>] | undefined,
): Array<[number, number]> {
  if (associationTable === undefined) return [];
  const [own, partner] = associationTable;
  return own
    .map((row, index): [number, number] => [row, partner[index]])
    .sort((a, b) => a[0] - b[0]);
}

/**
 * Run one web party's half of a live exchange over the shared file-drop
 * directory: meet the partner at the rendezvous, authenticate, and run the PSI
 * rounds on the browser WASM engine the app selects.
 *
 * The PSI backend is loaded exactly as the app loads it -- `loadPsiBackend` with
 * only a WASM loader and `isNode: false`, over `@openmined/psi.js/psi_wasm_web`
 * -- so this party never reaches the native addon a CLI party may pick. That
 * asymmetry is by design: the two engines agreeing on the wire is the point.
 */
export async function runWebPartyExchange(params: {
  dropDir: string;
  setup: WebPartySetup;
  pollIntervalMs: number;
  peerTimeoutMs: number;
}): Promise<WebPartyOutcome> {
  const { dropDir, setup, pollIntervalMs, peerTimeoutMs } = params;
  const connection = new FileSyncConnection(new HarnessFileDropClient(), {
    verbose: -1,
  });
  try {
    await connection.open({
      channel: "filedrop",
      path: dropDir,
      options: {
        pollIntervalMs,
        peerTimeoutMs,
        inactivityTimeoutMs: peerTimeoutMs,
      },
    });
    await connection.synchronize();
    const handshakeRole = connection.handshakeRole;
    if (handshakeRole === undefined)
      throw new Error("the rendezvous negotiated no handshake role");
    // Polling must be running before the handshake: the bridge below feeds an
    // awaited receive() from the poll loop's inbound frames.
    connection.start();

    const transport = fromEventConnection(connection, {
      inactivityTimeoutMs: peerTimeoutMs,
    });
    return await exchangeOver(transport, handshakeRole, setup);
  } finally {
    await connection.close().catch(() => {});
  }
}

/**
 * Authenticate over `transport` in `handshakeRole` and run the PSI rounds on
 * the browser WASM engine the app selects, as {@link runWebPartyExchange} does
 * over its file-drop directory.
 */
export async function exchangeOver(
  transport: MessageConnection,
  handshakeRole: HandshakeRole,
  setup: WebPartySetup,
): Promise<WebPartyOutcome> {
  const {
    connection: secure,
    nextSecretInputs,
    sessionKey,
  } = await authenticateExchange(
    transport,
    handshakeRole,
    setup.sharedSecret,
    setup.expires,
  );
  const { library } = await loadPsiBackend(
    { loadWasm: () => PSI() as Promise<PackedEngine> },
    { isNode: false },
  );
  // The rotation every authenticated web run passes (runExchangeLifecycle,
  // managedRunDriver), holding the next secret in memory as a one-shot run does.
  let nextSecret: string | undefined;
  const result = await runExchange(secure, handshakeRole, setup.prepared, {
    psiLibrary: library,
    verbosity: -1,
    rotation: {
      inputs: nextSecretInputs,
      store: (stored) => {
        nextSecret = stored;
      },
    },
    ...browserRunSigningOptions(
      setup.signer,
      sessionKey,
      setup.partnerFingerprint,
    ),
  });
  return {
    partnerIdentity: result.partnerTerms.identity,
    pairs: matchedPairs(result.associationTable),
    nextSecret,
    handshakeRole,
    result,
  };
}
