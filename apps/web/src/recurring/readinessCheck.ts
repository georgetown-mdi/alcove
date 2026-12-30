import {
  HandlePermissionError,
  ensureHandlePermission,
  inputFileHandleIn,
} from "@psi/managed/managedInputHandle";
import {
  isOnline,
  isOnlineByRequests,
  recordNetworkReached,
  requestOwnOrigin,
} from "@utils/networkStatus";
import {
  storedWorkingDirectoryUsable,
  workingDirectoryGrantSupported,
} from "@psi/managed/managedWorkingDirectory";
import { ManagedInputFileMissingError } from "@psi/managed/managedInputGuard";
import { OWN_SIGNALING_PATH } from "@psi/transport/signalingAddress";
import { isInstalledRuntime } from "@utils/installedRuntime";
import { managedSignalingEndpoint } from "@psi/managed/managedRendezvous";

import type {
  FolderReadiness,
  ReadinessReport,
  SignalingReadiness,
} from "./keepRunningModel";
import type { HandlePermissionQuery } from "@psi/managed/managedInputHandle";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { OwnOriginReach } from "@utils/networkStatus";
import type { SignalingAddress } from "@psi/transport/signalingAddress";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * The readiness check a scheduled exchange's page offers: the checks the
 * unattended runner's next window depends on, made now without starting a
 * run: it takes no secret and writes no record, and its signaling probe names
 * no peer id and reaches the server the exchange's runs reach.
 */

/** The fields of a saved exchange the readiness check reads. */
export type ReadinessRecord = Pick<
  ManagedExchangeRecord,
  "side" | "exchangeFile" | "label" | "workingDirectoryHandle"
>;

/**
 * The signaling address `record`'s runs reach from a page served with
 * `pageProtocol`: the server {@link managedSignalingEndpoint} reads off the
 * record, with a missing port and path and the scheme taken as both
 * rendezvous flows take them. Undefined where the run would refuse the
 * record before any connection.
 */
export function recordSignalingAddress(
  record: ReadinessRecord,
  pageProtocol: string,
): SignalingAddress | undefined {
  const { side, exchangeFile, label } = record;
  if (side === undefined) return undefined;
  let endpoint: WebRTCEndpoint;
  try {
    endpoint = managedSignalingEndpoint({ side, exchangeFile, label });
  } catch {
    return undefined;
  }
  const secure = pageProtocol === "https:";
  return {
    host: endpoint.host,
    port: endpoint.port ?? (secure ? 443 : 80),
    path: endpoint.path ?? OWN_SIGNALING_PATH,
    secure,
  };
}

/** How long the signaling server has to accept the probe's connection. */
export const SIGNALING_PROBE_TIMEOUT_MS = 10_000;

/** The WebSocket address the PeerJS client dials for `address`. */
export function signalingSocketUrl(address: SignalingAddress): string {
  const scheme = address.secure ? "wss" : "ws";
  const port = address.port ?? (address.secure ? 443 : 80);
  return `${scheme}://${address.host}:${String(port)}${address.path}peerjs`;
}

/** The part of a WebSocket the probe uses. */
interface ProbeSocket {
  addEventListener: (
    type: "open" | "error" | "close",
    listener: () => void,
  ) => void;
  close: () => void;
}

/**
 * Whether the signaling server at `address` answers within `timeoutMs`. The
 * broker completes the upgrade of a connection that names no peer id, then
 * sends an error and closes it without registering a peer
 * (test/liveWebrtc/signalingProbe.test.ts), so the opened connection is the
 * answer and a close after it does not change that. A browser reports a
 * refused upgrade and a network failure alike, so both are no answer.
 */
export function probeSignalingServer(
  address: SignalingAddress,
  options: {
    timeoutMs?: number;
    createSocket?: (url: string) => ProbeSocket;
  } = {},
): Promise<boolean> {
  const createSocket =
    options.createSocket ?? ((url: string) => new WebSocket(url));
  return new Promise((resolve) => {
    let socket: ProbeSocket;
    try {
      socket = createSocket(signalingSocketUrl(address));
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const settle = (answered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve(answered);
    };
    const timer = setTimeout(
      () => settle(false),
      options.timeoutMs ?? SIGNALING_PROBE_TIMEOUT_MS,
    );
    socket.addEventListener("open", () => settle(true));
    socket.addEventListener("error", () => settle(false));
    socket.addEventListener("close", () => settle(false));
  });
}

/**
 * What the next unattended run would find in the exchange's folder: the
 * permission queried without prompting, as the unattended run queries it, and
 * the input file looked up by name without being read.
 */
export async function checkWorkingFolder(
  handle: FileSystemDirectoryHandle | undefined,
  permission?: HandlePermissionQuery,
): Promise<FolderReadiness> {
  if (!workingDirectoryGrantSupported()) return "unsupported";
  if (handle === undefined || !storedWorkingDirectoryUsable(handle))
    return "none";
  try {
    await ensureHandlePermission(handle, "unattended", "read", permission);
  } catch (error) {
    return error instanceof HandlePermissionError ? "notGranted" : "unreadable";
  }
  try {
    await inputFileHandleIn(handle);
    return "ready";
  } catch (error) {
    return error instanceof ManagedInputFileMissingError
      ? "inputMissing"
      : "unreadable";
  }
}

/** The platform readings {@link runReadinessCheck} makes, injectable for
 * tests. */
export interface ReadinessCheckDependencies {
  isInstalledRuntime: () => boolean;
  isOnline: () => boolean;
  /** The status that holds the page's Run button: the browser's signal and
   * what requests to this page's own server found. */
  isOnlineByRequests: () => boolean;
  /** This page's protocol, which decides the scheme and default port. */
  pageProtocol: () => string;
  probeSignalingServer: (address: SignalingAddress) => Promise<boolean>;
  /** One uncached request to this page's own server. */
  requestOwnOrigin: () => Promise<OwnOriginReach>;
  /** Where the page's run hold learns what a request found. */
  recordNetworkReached: (reached: boolean) => void;
  checkWorkingFolder: (
    handle: FileSystemDirectoryHandle | undefined,
  ) => Promise<FolderReadiness>;
}

/** The real platform readings. */
export const browserReadinessCheck: ReadinessCheckDependencies = {
  isInstalledRuntime,
  isOnline,
  isOnlineByRequests,
  pageProtocol: () => window.location.protocol,
  probeSignalingServer: (address) => probeSignalingServer(address),
  requestOwnOrigin: () => requestOwnOrigin(),
  recordNetworkReached,
  checkWorkingFolder: (handle) => checkWorkingFolder(handle),
};

/** The signaling result for `record`: the record's refusal where its runs
 * would refuse it, whether or not this browser is online, else the answer of
 * the server its runs reach ({@link recordSignalingAddress}). Where that server
 * does not answer, one request to this page's own server tells an offline
 * device that still reports a network apart from an unreachable server. */
async function checkRecordSignaling(
  record: ReadinessRecord,
  dependencies: ReadinessCheckDependencies,
): Promise<SignalingReadiness> {
  const address = recordSignalingAddress(record, dependencies.pageProtocol());
  if (address === undefined)
    return record.side === "inviter"
      ? "inviterAddressRefused"
      : "acceptorAddressRefused";
  if (!dependencies.isOnline()) return "offline";
  if (await dependencies.probeSignalingServer(address)) {
    dependencies.recordNetworkReached(true);
    return "answered";
  }
  const ownOrigin = await dependencies.requestOwnOrigin();
  if (ownOrigin === "noAnswer") return "noAnswer";
  dependencies.recordNetworkReached(ownOrigin === "reached");
  return ownOrigin === "reached" ? "noAnswer" : "offline";
}

/** Run every readiness check for the saved exchange `record`. Only a webrtc
 * exchange's runs reach a coordination server, so only its check probes one;
 * any other exchange's check reports only an offline computer, read from the
 * status that holds the Run button so the two agree. */
export async function runReadinessCheck(
  record: ReadinessRecord,
  dependencies: ReadinessCheckDependencies = browserReadinessCheck,
): Promise<ReadinessReport> {
  const [folder, signalingResult] = await Promise.all([
    dependencies.checkWorkingFolder(record.workingDirectoryHandle),
    record.exchangeFile.connection.channel === "webrtc"
      ? checkRecordSignaling(record, dependencies)
      : dependencies.isOnlineByRequests()
        ? undefined
        : ("offline" as const),
  ]);
  return {
    installedRuntime: dependencies.isInstalledRuntime(),
    folder,
    ...(signalingResult !== undefined && { signaling: signalingResult }),
  };
}
