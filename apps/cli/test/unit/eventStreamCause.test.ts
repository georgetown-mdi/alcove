import { execFileSync } from "node:child_process";

import { describe, expect, onTestFinished, test, vi } from "vitest";

import {
  PROXY_VARIABLES,
  startConnectProxy,
} from "@alcove/testkit/connectProxy";
import {
  ConnectionError,
  InternalConsistencyError,
} from "@alcove/errors/errors";
import {
  failureCauseFromUntrusted,
  failureCauseSentence,
  markFailureCause,
  FAILURE_CAUSE_KINDS,
} from "@alcove/failure-causes/failureCause";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import {
  shellWord,
  shownWholePath,
  wholeCommandArgument,
} from "@alcove/party-files/commandLine";
import { messageFromReceivedSpans } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  sanitizeErrorForDisplay,
  sanitizeSpansKeepingLineBreaks,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { useEnvironmentProxy } from "@alcove/connection-settings/environmentProxy";
import type { FailureCause } from "@alcove/failure-causes/failureCause";

import { buildErrorEvent } from "../../src/eventStream";
import {
  markConfigLeftWithoutKey,
  markRemedyContext,
  markKeyFileSavedConfigNotWritten,
  markSigningKey,
  markTermsApplyCommand,
  remedyForCause,
} from "../../src/failureRemedy";
import { driveRoots } from "../../src/missingDrive";
import { renderFailureForOperator } from "../../src/util/exit";

function causeError(cause: FailureCause): Error {
  return markFailureCause(new Error(failureCauseSentence(cause)), cause);
}

test("a catalog cause is emitted as its kind and facts, marked as stating its step", () => {
  const cause: FailureCause = {
    kind: "partner-never-arrived",
    channel: "filedrop",
    waitedMs: 90_000,
  };
  const event = buildErrorEvent(causeError(cause), "prepare");
  expect(event.cause).toEqual(cause);
  expect(event.recoveryHint).toBe(true);
  expect(event.message).toBe(
    `${failureCauseSentence(cause)}\n${remedyForCause(cause)}`,
  );
  expect(event.message).toBe(renderFailureForOperator(causeError(cause)));
  expect(event.nextStep).toBe(remedyForCause(cause));
});

test("the next step is its own field, and the message is the report, a line break and that step", () => {
  const countFailure =
    "Map maximum size exceeded\nwhile counting the second key";
  const err = markFailureCause(
    new Error(
      failureCauseSentence({
        kind: "set-over-limit",
        stage: "before-contact",
        limit: "uncounted",
      }),
      { cause: new Error(countFailure) },
    ),
    { kind: "set-over-limit", stage: "before-contact", limit: "uncounted" },
  );
  const event = buildErrorEvent(err, "prepare");
  expect(event.nextStep).toBe(
    remedyForCause({
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "uncounted",
    }),
  );
  expect(event.message).toBe(
    `${sanitizeErrorForDisplay(err)}\n${event.nextStep}`,
  );
});

test("a failure with no next step has no nextStep field", () => {
  const event = buildErrorEvent(
    new ConnectionError("read ECONNRESET", "transport"),
    "run",
  );
  expect(event.nextStep).toBeUndefined();
  expect(event.recoveryHint).toBeUndefined();
  expect("nextStep" in event).toBe(false);
});

describe("the parts of the next step this party chose", () => {
  const CONFIG = "C:\\work\\alcove.yaml";
  const KEY = "C:\\work\\alcove.key";
  const COMMAND = `alcove terms apply --config-file='${CONFIG}'`;

  /** The marked parts of `err`'s next step, having checked that all its parts
   * join to the step and the message ends with it. */
  function ownParts(err: Error): string[] {
    const { message, nextStep, nextStepSpans } = buildErrorEvent(err, "run");
    expect(message).toBe(`${sanitizeErrorForDisplay(err)}\n${nextStep}`);
    expect(nextStepSpans?.map((span) => span.text).join("")).toBe(nextStep);
    return (nextStepSpans ?? [])
      .filter((span) => span.operatorSupplied)
      .map((span) => span.text);
  }

  test.each<[string, () => Error, string[]]>([
    [
      "each command line a message lists",
      () => withCommandsToCopy(new Error("refused"), [COMMAND, "alcove x"]),
      [`  ${COMMAND}`, "  alcove x"],
    ],
    [
      "a key file this account cannot read",
      () =>
        causeError({
          kind: "key-file-unusable",
          path: KEY,
          problem: "unreadable",
          accessRefused: true,
        }),
      [KEY],
    ],
    [
      "the folder of a key file to mount",
      () =>
        causeError({
          kind: "key-file-unusable",
          path: "/srv/a\\b/alcove.key",
          problem: "unreadable",
        }),
      ["/srv/a\\b"],
    ],
    [
      "the results folder",
      () => causeError({ kind: "result-file-not-written", path: "C:\\out" }),
      ["C:\\out"],
    ],
    [
      "the command that applies the partner's terms",
      () =>
        markTermsApplyCommand(
          causeError({ kind: "terms-change-not-taken", reason: "unattended" }),
          COMMAND,
        ),
      [COMMAND],
    ],
    [
      "the flag naming this party's signing key",
      () =>
        markSigningKey(
          causeError({
            kind: "partner-refused-certificate",
            certificate: "divergent",
          }),
          ` --identity-file='${KEY}'`,
        ),
      [` --identity-file='${KEY}'`],
    ],
    [
      "a configuration left without its key",
      () => markConfigLeftWithoutKey(new Error("EIO"), CONFIG),
      [CONFIG],
    ],
    [
      "the two files of a setup that stopped",
      () => {
        const err = new Error("stopped");
        markKeyFileSavedConfigNotWritten(err, {
          state: "configuration-not-written",
          writeFailed: true,
          configPath: CONFIG,
          keyPath: KEY,
        });
        return err;
      },
      [KEY, CONFIG, KEY],
    ],
  ])("mark %s", (_case, make, own) => {
    expect(ownParts(make())).toEqual(own);
  });

  test("mark the example path of a step for a drive this session lacks", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.spyOn(driveRoots, "exists").mockReturnValue(false);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    expect(
      ownParts(
        causeError({
          kind: "key-file-unusable",
          path: "V:\\alcove.key",
          problem: "missing",
        }),
      ),
    ).toEqual(["\\\\server\\share\\folder\\file"]);
  });

  test.each<[string, FailureCause]>([
    [
      "a column",
      {
        kind: "matching-column-blank",
        columns: [{ name: "a\\b", type: "first_name" }],
      },
    ],
    [
      "a host",
      {
        kind: "relay-registrar-unreachable",
        failure: "name-not-resolved",
        code: "ENOTFOUND",
        host: "C:\\host",
        port: 443,
      },
    ],
    [
      "no path",
      { kind: "partner-never-arrived", channel: "filedrop", waitedMs: 1 },
    ],
  ])("are absent from a step that names %s", (_case, cause) => {
    const event = buildErrorEvent(causeError(cause), "run");
    expect(event.nextStep).toBe(remedyForCause(cause));
    expect(event).not.toHaveProperty("nextStepSpans");
  });

  test.each(["linux", "win32"] as const)(
    "keep a command that names a backslash path whole through the console's two escapes: %s",
    (platform) => {
      const argument = shellWord(
        shownWholePath("C:\\it's\\alcove.yaml"),
        platform,
      );
      const command = `alcove exchange --config-file=${argument}`;
      const { nextStep, nextStepSpans } = buildErrorEvent(
        withCommandsToCopy(new Error("refused"), [command]),
        "run",
      );
      let shown = messageFromReceivedSpans(nextStep!, nextStepSpans)!;
      for (const _pass of ["relay", "page"]) {
        const { text, spans } = sanitizeSpansKeepingLineBreaks(shown, 4096);
        shown = messageFromReceivedSpans(text, spans)!;
      }
      expect(shown.text).toBe(`  ${command}`);
    },
  );

  test.skipIf(process.platform === "win32")(
    "name the typed file where a shell reads the shown command",
    () => {
      const typed = "C:\\it's\\alcove.yaml";
      expect(
        execFileSync("sh", ["-c", `printf %s ${wholeCommandArgument(typed)}`], {
          encoding: "utf8",
        }),
      ).toBe(typed);
    },
  );
});

/** A dial of `http://peers.invalid` that failed at a proxy whose address holds
 * a password; returns the proxy's own address. */
async function failAtProxy(): Promise<string> {
  const proxy = await startConnectProxy({ refuse: true });
  for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
  vi.stubEnv("HTTP_PROXY", `http://proxyuser:pr0xy-secret@${proxy.address}`);
  const undo = useEnvironmentProxy();
  onTestFinished(async () => {
    undo();
    vi.unstubAllEnvs();
    await proxy.close();
  });
  const socket = new WebSocket("ws://peers.invalid/");
  await new Promise((resolve) => socket.addEventListener("error", resolve));
  return proxy.address;
}

test("a step about the proxy is its own field, ends the next step, and holds no password", async () => {
  const cause: FailureCause = {
    kind: "coordination-server-connection-failed",
    failure: "no-connection",
  };
  const address = await failAtProxy();
  const event = buildErrorEvent(causeError(cause), "prepare");
  expect(event.proxySteps).toEqual([
    `The connection to peers.invalid:80 went through the proxy ${address}, ` +
      "which HTTP_PROXY names. Check that the proxy allows it. If " +
      "peers.invalid must be reached directly, list it in NO_PROXY.",
  ]);
  expect(event.nextStep).toBe(
    [remedyForCause(cause), ...event.proxySteps!].join("\n"),
  );
  expect(event.message.endsWith(`\n${event.nextStep}`)).toBe(true);
  expect(JSON.stringify(event)).not.toMatch(/pr0xy-secret|proxyuser/);
});

test("a failure the proxy had no part in has no proxySteps field", async () => {
  const unreached = new ConnectionError("read ECONNRESET", "transport");
  expect(buildErrorEvent(unreached, "run")).not.toHaveProperty("proxySteps");
  await failAtProxy();
  expect(buildErrorEvent(unreached, "run")).toHaveProperty("proxySteps");
  expect(
    buildErrorEvent(new InternalConsistencyError("a fault in Alcove"), "run"),
  ).not.toHaveProperty("proxySteps");
});

test("a no-show with a file of this side's name emits the shared-name fact and the peer_id remedy", () => {
  const cause: FailureCause = {
    kind: "partner-never-arrived",
    channel: "sftp",
    waitedMs: 90_000,
    sharedName: true,
  };
  const event = buildErrorEvent(causeError(cause), "prepare");
  expect(event.cause).toEqual(cause);
  expect(event.message).toContain("set a different peer_id on one side");
  expect(event.message).not.toContain("--peer-timeout");
  expect(failureCauseFromUntrusted(event.cause)).toEqual(cause);
});

test("a no-show after an ignored partner hello emits the fact and the window remedy", () => {
  const cause: FailureCause = {
    kind: "partner-never-arrived",
    channel: "filedrop",
    waitedMs: 90_000,
    ignoredHello: { ageMs: 7_200_000, windowMs: 90_000 },
  };
  const event = buildErrorEvent(causeError(cause), "prepare");
  expect(event.cause).toEqual(cause);
  expect(event.message).toContain("nobody had answered for 2 hours");
  expect(event.message).toContain(
    "ignore_files_older_than_ms (or --ignore-files-older-than)",
  );
  expect(failureCauseFromUntrusted(event.cause)).toEqual(cause);
});

test("the cause is read through a wrap, as the remedy is", () => {
  const cause: FailureCause = {
    kind: "folder-missing",
    path: "/data/drop",
    code: "ENOENT",
  };
  const wrapped = new ConnectionError("connect failed", "transport", {
    cause: causeError(cause),
  });
  const event = buildErrorEvent(wrapped, "prepare");
  expect(event.cause).toEqual(cause);
  expect(event.recoveryHint).toBe(true);
});

test("an online invitation's no-show emits the same cause", () => {
  const cause: FailureCause = { kind: "partner-never-arrived" };
  const err = markRemedyContext(causeError(cause), {
    arrivalWait: "online-invitation",
  });
  const event = buildErrorEvent(err, "prepare");
  expect(event.cause).toEqual(cause);
  expect(event.message).toContain("--accept-timeout");
});

test("an online setup's failure after its key-file save ends its message with the step for that state, marked as stating its step", () => {
  const err = markKeyFileSavedConfigNotWritten(
    new ConnectionError("the exchange directory went away", "transport"),
    {
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
      state: "configuration-kept",
    },
  );
  const event = buildErrorEvent(err, "run");
  expect(event.recoveryHint).toBe(true);
  expect(event.cause).toBeUndefined();
  expect(event.message).toBe(renderFailureForOperator(err));
  expect(event.message).toContain("Run 'alcove exchange' again");
});

test("a failure the catalog does not name has no cause field", () => {
  const event = buildErrorEvent(new Error("boom"), "run");
  expect("cause" in event).toBe(false);
  expect(event.recoveryHint).toBeUndefined();
});

test("a tagged cause of a kind with no row is dropped rather than thrown on", () => {
  const unknown = { kind: "partner-went-away" } as unknown as FailureCause;
  const err = markFailureCause(new Error("the partner went away"), unknown);
  const event = buildErrorEvent(err, "run");
  expect("cause" in event).toBe(false);
  expect(event.recoveryHint).toBeUndefined();
  expect(event.message).toBe("the partner went away");
});

test("a folder path is escaped and every fact off the kind is left behind", () => {
  const path = "/data/\u001b[2Jdrop\u202e";
  const tagged = Object.assign(
    { kind: "folder-missing", path, code: "ENOTDIR" } as const,
    { extra: "not a fact" },
  );
  const event = buildErrorEvent(causeError(tagged), "prepare");
  expect(event.cause).toEqual({
    kind: "folder-missing",
    path: sanitizeForDisplay(path),
    code: "ENOTDIR",
  });
  expect(JSON.stringify(event.cause)).not.toContain("\u001b");
});

test("a registrar host is escaped and every fact off its class is left behind", () => {
  const host = "relay\u001b[2J.example.org";
  const tagged = Object.assign(
    {
      kind: "relay-registrar-unreachable",
      host,
      port: 8443,
      failure: "no-answer",
      timedOutMs: 15_000.9,
    } as const,
    { code: "ECONNRESET", extra: "not a fact" },
  );
  const event = buildErrorEvent(causeError(tagged), "prepare");
  expect(event.cause).toEqual({
    kind: "relay-registrar-unreachable",
    host: sanitizeForDisplay(host),
    port: 8443,
    failure: "no-answer",
    timedOutMs: 15_000,
  });
  expect(JSON.stringify(event.cause)).not.toContain("\u001b");
});

test("a wait is floored to a whole count of milliseconds", () => {
  const event = buildErrorEvent(
    causeError({ kind: "partner-never-arrived", waitedMs: 1500.7 }),
    "prepare",
  );
  expect(event.cause).toEqual({
    kind: "partner-never-arrived",
    waitedMs: 1500,
  });
});

test("every emitted cause passes the allowlist a consumer checks it against", () => {
  const emitted: FailureCause[] = [
    { kind: "partner-never-arrived" },
    { kind: "partner-never-arrived", channel: "sftp", waitedMs: 60_000 },
    { kind: "partner-never-arrived", channel: "webrtc" },
    { kind: "partner-never-arrived", channel: "filedrop", sharedName: true },
    {
      kind: "partner-never-arrived",
      channel: "filedrop",
      ignoredHello: { ageMs: 7_200_000, windowMs: 90_000 },
    },
    { kind: "folder-missing", path: "/data", code: "ENOENT" },
    { kind: "folder-missing", path: "/data", code: "ENOTDIR" },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "no-connection",
      code: "ECONNREFUSED",
    },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "no-connection",
      code: "UND_ERR_CONNECT_TIMEOUT",
    },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "name-not-resolved",
      code: "ENOTFOUND",
    },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "no-answer",
      code: "ECONNRESET",
    },
    {
      kind: "relay-registrar-unreachable",
      host: "relay.example.org",
      port: 8443,
      failure: "no-answer",
      timedOutMs: 15_000,
    },
    { kind: "partner-stopped-responding", silentMs: 120_000 },
    {
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "set-maximum",
      valueCount: 301,
      limitValues: 300,
      scope: "first-key",
    },
    {
      kind: "set-over-limit",
      stage: "in-round",
      limit: "partner-ceiling",
      valueCount: 3,
      limitValues: 2,
    },
    { kind: "set-over-limit", stage: "after-terms", limit: "uncounted" },
    {
      kind: "single-pass-over-limit",
      limit: "browser-dataset",
      recordCount: 1_200_000,
      linkageKeyCount: 3,
      fansOut: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 2, recordCount: 2 },
      partner: { effectiveKeyCount: 2, recordCount: 5 },
      limitSlots: 6,
      localFansOut: true,
      partnerFansOut: true,
    },
    {
      kind: "single-pass-over-limit",
      limit: "frame",
      frame: "request",
      frameBytes: 70_001,
      limitBytes: 65_536,
    },
    {
      kind: "single-pass-over-limit",
      limit: "distinct-values",
      limitValues: 122_713_351,
    },
    { kind: "matches-over-limit", list: "grouping" },
    {
      kind: "matches-over-limit",
      list: "resolved",
      matchCount: 5,
      limitMatches: 4,
    },
    { kind: "shared-secret-unusable", problem: "malformed" },
    {
      kind: "shared-secret-unusable",
      problem: "expired",
      expires: "2026-07-08T19:32:00.000Z",
      stage: "before-next-saved",
    },
    { kind: "key-file-unusable", path: "/data/.alcove.key", problem: "newer" },
    {
      kind: "key-file-unusable",
      path: "/data/.alcove.key",
      problem: "unreadable",
      accessRefused: true,
    },
    { kind: "partner-not-verified" },
    { kind: "partner-stopped-at-matching" },
    { kind: "partner-refused-certificate", certificate: "absent" },
    { kind: "partner-refused-certificate", certificate: "divergent" },
    { kind: "message-write-unconfirmed", failure: "rename-unconfirmed" },
    { kind: "message-write-unconfirmed", failure: "write-incomplete" },
    { kind: "message-write-unconfirmed", failure: "sequence-spent", seq: 4 },
    { kind: "shared-name-at-entry" },
    { kind: "other-run-files-at-entry" },
    { kind: "other-run-files-at-entry", severalPartnerHellos: true },
    { kind: "other-run-files-at-entry", keptFiles: true },
    { kind: "key-exchange-timed-out" },
    {
      kind: "inactivity-limit-reached",
      wait: "message",
      waitedMs: 120_000,
      limit: "setting",
    },
    { kind: "rename-refused" },
    {
      kind: "unread-messages-over-limit",
      limit: "bytes",
      limitBytes: 1_879_048_192,
    },
    {
      kind: "unread-messages-over-limit",
      limit: "messages",
      limitMessages: 1_024,
    },
    { kind: "coordination-server-connection-failed", failure: "no-connection" },
    {
      kind: "coordination-server-connection-failed",
      failure: "server-error",
      waiting: true,
    },
    {
      kind: "coordination-server-connection-failed",
      failure: "no-confirmation",
      timedOutMs: 30_000,
    },
    { kind: "role-taken", at: "coordination-server" },
    { kind: "role-taken", at: "relay", heldMs: 30_000 },
    { kind: "coordination-key-refused" },
    { kind: "coordination-certificate-unverified", check: "failed" },
    { kind: "coordination-certificate-unverified", check: "skipped-proxy" },
    { kind: "partner-left-before-start", at: "coordination-server" },
    { kind: "partner-left-before-start", at: "relay" },
    { kind: "partner-connection-closed" },
    { kind: "no-direct-connection", relay: "none" },
    { kind: "no-direct-connection", relay: "turn" },
    { kind: "no-direct-connection", relay: "websocket" },
    { kind: "no-direct-connection", relay: "left-out" },
    { kind: "turn-key-refused", provider: "cloudflare", status: 403 },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "refused",
      status: 429,
    },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "no-answer",
      timedOutMs: 15_000,
    },
    {
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "no-usable-server",
    },
    { kind: "relay-key-not-registered", failure: "other-key" },
    { kind: "relay-key-not-registered", failure: "not-confirmed" },
    {
      kind: "relay-key-refused",
      state: "not-enrolled",
      relaySource: "invitation",
    },
    { kind: "relay-key-refused", state: "other-key-after-rotation" },
    { kind: "relay-proof-expired" },
    { kind: "relay-proof-expired", relayClock: "used" },
    { kind: "relay-proof-expired", relayClock: "unusable" },
    { kind: "relay-connection-failed", failure: "partner-dropped" },
    { kind: "relay-connection-failed", failure: "lost", closeCode: 4999 },
    { kind: "partner-channel-not-reliable" },
    { kind: "sftp-host-key-not-pinned" },
    { kind: "sftp-host-key-not-trusted" },
    { kind: "sftp-host-key-not-read" },
    { kind: "sftp-host-key-changed", presented: `SHA256:${"A".repeat(43)}` },
    { kind: "sftp-server-not-ssh", answer: "closed-unanswered" },
    { kind: "sftp-server-not-ssh", answer: "non-ssh", shape: "tls-alert" },
    { kind: "sftp-connections-refused" },
    { kind: "sftp-sessions-cut-off" },
    {
      kind: "sftp-server-unreachable",
      host: "sftp.example.org",
      port: 22,
      failure: "no-connection",
      code: "ECONNREFUSED",
    },
    { kind: "sftp-sign-in-refused", username: "ana", credential: "password" },
    {
      kind: "sftp-sign-in-unfinished",
      username: "ana",
      credential: "password",
    },
    { kind: "sftp-folder-missing", path: "/exchange/county" },
    { kind: "sftp-key-exchange-unsupported", missing: ["X25519"] },
    { kind: "sftp-connect-timed-out", phase: "sftp-start", timedOutMs: 30_000 },
    { kind: "sftp-lock-file-not-created" },
    { kind: "exchange-file-not-regular", path: "/data/drop/hello.json" },
    {
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: true,
    },
    { kind: "result-not-delivered", failure: "stalled", timedOutMs: 60_000 },
    { kind: "result-file-not-written", path: "/work/results" },
    {
      kind: "terms-change-not-taken",
      reason: "would-not-load",
      invalidTerm: "linkage_terms.payload",
    },
    { kind: "payload-columns-declined", configuration: "not-written" },
    { kind: "payload-columns-not-recorded" },
    {
      kind: "memory-shortfall",
      check: "partner-message",
      messageBytes: 480_000_000,
      needBytes: 1_920_000_000,
      availableBytes: 1_200_000_000,
    },
    {
      kind: "matching-column-blank",
      columns: [
        { name: "ssn", type: "ssn" },
        { name: "home phone", type: "phone_number" },
      ],
    },
    { kind: "final-message-unconfirmed", ending: "link-lost" },
  ];
  expect(new Set(emitted.map((cause) => cause.kind))).toEqual(
    new Set(FAILURE_CAUSE_KINDS),
  );
  for (const cause of emitted) {
    const line = JSON.parse(
      JSON.stringify(buildErrorEvent(causeError(cause), "prepare")),
    ) as { cause?: unknown };
    expect(failureCauseFromUntrusted(line.cause)).toEqual(cause);
  }
});
