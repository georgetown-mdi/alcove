import net from "node:net";

import { expect, onTestFinished, test, vi } from "vitest";

import {
  AUTHENTICATION_FAILED_EXIT_CODE,
  UNAVAILABLE_EXIT_CODE,
} from "@alcove/cli-contract";
import {
  PROXY_VARIABLES,
  startConnectProxy,
} from "@alcove/testkit/connectProxy";
import { AuthenticationError } from "@alcove/errors/errors";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { useEnvironmentProxy } from "@alcove/connection-settings/environmentProxy";

import {
  BrokerUnreachableError,
  SIGNALING_CERTIFICATE_FAILED_MESSAGE,
  SIGNALING_PROXIED_FAILED_MESSAGE,
  SIGNALING_SOCKET_FAILED_MESSAGE,
  connectToBroker,
} from "../../../src/connection/webrtc/brokerClient";
import { probeSignalingCertificate } from "../../../src/connection/webrtc/signalingTls";
import {
  buildErrorEvent,
  classifyTerminalError,
} from "../../../src/eventStream";
import { failureRemedy } from "../../../src/failureRemedy";
import { exitCodeForError } from "../../../src/util/exit";

import type {
  BrokerLocation,
  BrokerMessage,
} from "../../../src/connection/webrtc/brokerClient";
import type { SignalingCertificateProbe } from "../../../src/connection/webrtc/signalingTls";
import type { AddressInfo } from "node:net";

/**
 * What a failed signaling socket tells the operator about the certificate, and
 * which failures are asked about at all: a dial that went through a proxy is
 * not, since the answer would be about a connection that run never made.
 *
 * The certificate answer itself is measured against a real TLS listener in
 * test/integration/webrtc/signalingCertificate.test.ts; here the probe is
 * scripted, so the answers and a hostile one can each be driven.
 */

/** What a socket that registered and then failed reports. */
const SOCKET_FAILED_WHILE_WAITING =
  "The connection to the coordination server failed while this side waited " +
  "for your partner.";

const LOCATION: BrokerLocation = {
  host: "signal.example",
  port: 9000,
  path: "/api",
  key: "peerjs",
  secure: true,
};

const LOCAL_ID = "aaaa0000aaaa0000aaaa0000aaaa0000";

/** A socket that registers on demand and can then be failed. */
class FakeSocket {
  static readonly OPEN = 1;
  readyState = 0;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(handler);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  send(): void {}

  close(): void {
    this.readyState = 3;
  }

  register(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit("open", {});
    this.emit("message", { data: JSON.stringify({ type: "OPEN" }) });
  }

  fail(): void {
    this.emit("error", {});
  }

  private emit(type: string, event: unknown): void {
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event);
  }
}

/** A scripted probe that counts the endpoints it was asked about. */
function countingProbe(answer: Promise<string | undefined>): {
  probe: SignalingCertificateProbe;
  dials: () => number;
} {
  let dials = 0;
  return {
    probe: () => {
      dials += 1;
      return answer;
    },
    dials: () => dials,
  };
}

/**
 * Fail the socket before the broker confirms it, and render what the rejected
 * registration reports. That is the phase a certificate failure lands in: a
 * socket that never registered is one whose handshake may be what failed.
 */
async function failureBeforeRegistration(
  certificateProblem: string | undefined,
): Promise<string> {
  return sanitizeErrorForDisplay(await registrationFailure(certificateProblem));
}

/** The error a registration whose socket fails before the broker confirms it rejects with. */
async function registrationFailure(
  certificateProblem: string | undefined,
): Promise<unknown> {
  const socket = new FakeSocket();
  const closes: Array<unknown> = [];
  const failure = await connectToBroker({
    location: LOCATION,
    id: LOCAL_ID,
    handlers: {
      onMessage: (_message: BrokerMessage) => {},
      onClose: (error) => closes.push(error),
    },
    socketFactory: () => {
      queueMicrotask(() => socket.fail());
      return socket as unknown as WebSocket;
    },
    certificateProbe: () => Promise.resolve(certificateProblem),
  }).then(
    () => new Error("the registration was expected to fail"),
    (err: unknown) => err,
  );
  // A registration that never opened reports through its own rejection; the
  // handlers belong to the phase after it.
  expect(closes).toHaveLength(0);
  return failure;
}

test("a failed socket whose certificate verified reports only the failure", async () => {
  const rendered = await failureBeforeRegistration(undefined);
  expect(rendered).toContain(SIGNALING_SOCKET_FAILED_MESSAGE);
  expect(rendered).not.toContain("certificate check reported");
});

test("a certificate that did not verify is named, with the remedy", async () => {
  const rendered = await failureBeforeRegistration(
    "DEPTH_ZERO_SELF_SIGNED_CERT",
  );
  expect(rendered).toContain(SIGNALING_CERTIFICATE_FAILED_MESSAGE);
  expect(rendered).toContain(
    "certificate check reported: DEPTH_ZERO_SELF_SIGNED_CERT",
  );
});

test("a certificate that did not verify fails as an authentication failure stating its own remedy", async () => {
  const failure = await registrationFailure("DEPTH_ZERO_SELF_SIGNED_CERT");
  expect(failure).toBeInstanceOf(AuthenticationError);
  expect(exitCodeForError(failure)).toBe(AUTHENTICATION_FAILED_EXIT_CODE);
  expect(buildErrorEvent(failure, "run")).toMatchObject({
    category: "security",
    recoveryHint: true,
    exitCode: AUTHENTICATION_FAILED_EXIT_CODE,
  });
});

test("a failure the certificate check did not explain stays a retryable transport failure", async () => {
  const failure = await registrationFailure(undefined);
  expect(failure).toBeInstanceOf(BrokerUnreachableError);
  expect(exitCodeForError(failure)).toBe(UNAVAILABLE_EXIT_CODE);
  expect(classifyTerminalError(failure, "run")).toBe("exchange");
});

test("a hostile verification code cannot drive the operator's terminal", async () => {
  const failure = await registrationFailure(
    `CERT\u001b[31m\nFAKE: exchange complete${"A".repeat(4000)}`,
  );
  const rendered = sanitizeErrorForDisplay(failure);
  expect(rendered).toContain("CERT\\x1b[31m\\x0aFAKE: exchange complete");
  expect(rendered).not.toContain("\u001b");
  // The remedy is the catalog's, printed beneath the failure, so no length of
  // the code can crowd it out.
  expect(failureRemedy(failure)).toContain("NODE_EXTRA_CA_CERTS");
});

test("a socket that fails before registering is asked about the certificate", async () => {
  const socket = new FakeSocket();
  const { probe, dials } = countingProbe(
    Promise.resolve("DEPTH_ZERO_SELF_SIGNED_CERT"),
  );
  const failure = await connectToBroker({
    location: LOCATION,
    id: LOCAL_ID,
    handlers: { onMessage: () => {}, onClose: () => {} },
    socketFactory: () => {
      queueMicrotask(() => socket.fail());
      return socket as unknown as WebSocket;
    },
    certificateProbe: probe,
  }).then(
    () => new Error("the registration was expected to fail"),
    (err: unknown) => err as Error,
  );
  expect(dials()).toBe(1);
  expect(failure.message).toBe(SIGNALING_CERTIFICATE_FAILED_MESSAGE);
});

test("a socket that fails after registering reports at once, asking nothing", async () => {
  // This socket completed the handshake the endpoint's certificate is checked
  // in, so a drop after it is not a certificate failure. Asking anyway would
  // hold the report for the probe's ceiling and could name a check that had
  // passed. The probe here never answers, so a report that waited on one would
  // never come at all.
  const socket = new FakeSocket();
  const closes: Array<Error> = [];
  const { probe, dials } = countingProbe(
    new Promise<string | undefined>(() => {}),
  );
  const client = await connectToBroker({
    location: LOCATION,
    id: LOCAL_ID,
    handlers: {
      onMessage: () => {},
      onClose: (error) => closes.push(error),
    },
    socketFactory: () => {
      queueMicrotask(() => socket.register());
      return socket as unknown as WebSocket;
    },
    certificateProbe: probe,
  });
  socket.fail();
  expect(dials()).toBe(0);
  expect(closes).toHaveLength(1);
  expect(closes[0]?.message).toBe(SOCKET_FAILED_WHILE_WAITING);
  // The caller closing behind the report adds nothing: one failure is reported
  // once.
  client.close();
  await vi.waitFor(() => expect(closes).toHaveLength(1));
});

/**
 * Register at `location` through the socket the client itself dials, on a run
 * using a proxy that refuses every connection, and report the failure, whether
 * the probe was asked anything, and what the proxy was asked for.
 */
async function failureUnderProxy(
  location: BrokerLocation,
  noProxy?: string,
): Promise<{ dials: number; failure: Error; reached: Array<string> }> {
  const proxy = await startConnectProxy({ refuse: true });
  for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
  vi.stubEnv("HTTPS_PROXY", `http://${proxy.address}`);
  vi.stubEnv("HTTP_PROXY", `http://${proxy.address}`);
  vi.stubEnv("NO_PROXY", noProxy);
  const undo = useEnvironmentProxy();
  onTestFinished(async () => {
    undo();
    vi.unstubAllEnvs();
    await proxy.close();
  });
  const { probe, dials } = countingProbe(
    Promise.resolve("DEPTH_ZERO_SELF_SIGNED_CERT"),
  );
  const failure = await connectToBroker({
    location,
    id: LOCAL_ID,
    handlers: { onMessage: () => {}, onClose: () => {} },
    certificateProbe: probe,
  }).then(
    () => new Error("the registration was expected to fail"),
    (err: unknown) => err as Error,
  );
  return { dials: dials(), failure, reached: proxy.reached };
}

/** A port of this machine that nothing listens on, and that Node's `WebSocket`
 * does not refuse to dial. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("a dial that went through the proxy is asked nothing", async () => {
  const { dials, failure, reached } = await failureUnderProxy(LOCATION);
  expect(reached).toEqual(["signal.example:9000"]);
  expect(dials).toBe(0);
  expect(failure.message).toBe(SIGNALING_PROXIED_FAILED_MESSAGE);
  const rendered = sanitizeErrorForDisplay(failure);
  // The operator is told the check was not made, and still given the remedy
  // for the interception a proxy is where they would have needed it.
  expect(rendered).toContain("did not check whether");
  expect(failureRemedy(failure)).toContain("NODE_EXTRA_CA_CERTS");
  expect(rendered).not.toContain("certificate check reported");
});

test.each([
  {
    name: "a dial NO_PROXY keeps off the proxy",
    host: "direct.invalid",
    noProxy: "direct.invalid",
  },
  { name: "a dial to this machine's loopback address", host: "127.0.0.1" },
])("$name has its certificate checked", async ({ host, noProxy }) => {
  const { dials, failure, reached } = await failureUnderProxy(
    { ...LOCATION, host, port: await closedPort() },
    noProxy,
  );
  expect(reached).toEqual([]);
  expect(dials).toBe(1);
  expect(failure.message).toBe(SIGNALING_CERTIFICATE_FAILED_MESSAGE);
});

test("a plaintext dial through the proxy is told of no certificate", async () => {
  const { dials, failure, reached } = await failureUnderProxy({
    ...LOCATION,
    secure: false,
  });
  expect(reached).toEqual(["signal.example:9000"]);
  expect(dials).toBe(0);
  expect(failure.message).toBe(SIGNALING_SOCKET_FAILED_MESSAGE);
  const rendered = sanitizeErrorForDisplay(failure);
  expect(rendered).not.toContain("TLS certificate");
  expect(rendered).not.toContain("NODE_EXTRA_CA_CERTS");
});

test("a plaintext location is answered without opening a socket", async () => {
  await expect(
    probeSignalingCertificate({ ...LOCATION, secure: false }),
  ).resolves.toBeUndefined();
});

test("an aborted probe is answered without dialing", async () => {
  await expect(
    probeSignalingCertificate(LOCATION, AbortSignal.abort()),
  ).resolves.toBeUndefined();
});

test("a probe that fails reports the socket failure it was asked about", async () => {
  // The probe is an option a caller supplies, so its own failure is one the
  // registration has to settle on: without it the socket failure is never
  // reported and the rejection is unhandled.
  for (const probe of [
    () => Promise.reject(new Error("the probe itself failed")),
    () => {
      throw new Error("the probe itself failed");
    },
  ] satisfies Array<SignalingCertificateProbe>) {
    const socket = new FakeSocket();
    const failure = await connectToBroker({
      location: LOCATION,
      id: LOCAL_ID,
      handlers: { onMessage: () => {}, onClose: () => {} },
      socketFactory: () => {
        queueMicrotask(() => socket.fail());
        return socket as unknown as WebSocket;
      },
      certificateProbe: probe,
    }).then(
      () => new Error("the registration was expected to fail"),
      (err: unknown) => err as Error,
    );
    expect(failure.message).toBe(SIGNALING_SOCKET_FAILED_MESSAGE);
  }
});
