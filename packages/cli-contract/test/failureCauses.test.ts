import { describe, expect, it } from "vitest";

import {
  FAILURE_CAUSE_PATH_MAX_LENGTH,
  INVALID_TERM_MAX_LENGTH,
  failureCauseFromUntrusted,
  FAILURE_CAUSE_KINDS,
} from "@alcove/failure-causes/failureCause";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { FailureCause } from "@alcove/failure-causes/failureCause";

import {
  FAILURE_CAUSE_STREAM_FIELDS,
  FAILURE_CAUSE_STREAM_KINDS,
  failureCauseStreamField,
  isFailureCauseStreamKind,
} from "../src/failureCauses.ts";

describe("the kind list", () => {
  it("is the record's keys", () => {
    expect([...FAILURE_CAUSE_STREAM_KINDS]).toEqual(
      Object.keys(FAILURE_CAUSE_STREAM_FIELDS),
    );
  });

  it("holds every kind the failure-cause catalog allows, and no other", () => {
    expect([...FAILURE_CAUSE_STREAM_KINDS].sort()).toEqual(
      [...FAILURE_CAUSE_KINDS].sort(),
    );
  });

  it("does not take an inherited property for a kind", () => {
    for (const kind of [
      "toString",
      "constructor",
      "__proto__",
      "hasOwnProperty",
    ])
      expect(isFailureCauseStreamKind(kind)).toBe(false);
    expect(isFailureCauseStreamKind(undefined)).toBe(false);
    expect(isFailureCauseStreamKind(7)).toBe(false);
  });
});

describe("the stream field", () => {
  it("copies a no-show's facts and floors its wait to a whole count", () => {
    expect(
      failureCauseStreamField({
        kind: "partner-never-arrived",
        channel: "sftp",
        waitedMs: 1500.7,
      }),
    ).toEqual({
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 1500,
    });
    expect(
      failureCauseStreamField({ kind: "partner-never-arrived", waitedMs: -3 }),
    ).toEqual({ kind: "partner-never-arrived", waitedMs: 0 });
    expect(failureCauseStreamField({ kind: "partner-never-arrived" })).toEqual({
      kind: "partner-never-arrived",
    });
  });

  it.each([
    { kind: "key-file-unusable", problem: "missing" },
    { kind: "result-file-not-written" },
  ] as const)(
    "states the path of a $kind cause as typed, however often it is relayed",
    (facts) => {
      const relayedTwice = (path: string) => {
        const once = failureCauseStreamField({ ...facts, path })!;
        expect(failureCauseStreamField(once)).toEqual(once);
        return (once as { path: string }).path;
      };
      const typed = "C:\\Users\\Jos\u00e9\\exchange";
      expect(relayedTwice(typed)).toBe(typed);
      expect(relayedTwice("/a\u001b[2Jb\nc\u2028d")).toBe(
        "/a<1b>[2Jb<0a>c<2028>d",
      );
      const deep = relayedTwice("\\d".repeat(FAILURE_CAUSE_PATH_MAX_LENGTH));
      expect(deep.length).toBeLessThanOrEqual(
        FAILURE_CAUSE_PATH_MAX_LENGTH + 40,
      );
      expect(deep.startsWith("\\d\\d")).toBe(true);
    },
  );

  it("renders and bounds a key file's path, and keeps its problem", () => {
    const field = failureCauseStreamField({
      kind: "key-file-unusable",
      path: `/data/\u001b[2J${"k".repeat(FAILURE_CAUSE_PATH_MAX_LENGTH)}`,
      problem: "unreadable",
      accessRefused: true,
    });
    expect(field).toMatchObject({ problem: "unreadable", accessRefused: true });
    const { path } = field as { path: string };
    expect(path).not.toContain("\u001b");
    expect(path.length).toBeLessThanOrEqual(FAILURE_CAUSE_PATH_MAX_LENGTH + 40);
    expect(failureCauseFromUntrusted(field)).toEqual(field);
  });

  it("round trips the shared-name fact through a stream line and the validator", () => {
    const cause: FailureCause = {
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
      sharedName: true,
    };
    const field = failureCauseStreamField(cause);
    expect(field).toEqual(cause);
    const line = JSON.stringify({ v: 1, type: "error", cause: field });
    const read = (parseBoundedJson(line) as { cause: unknown }).cause;
    expect(failureCauseFromUntrusted(read)).toEqual(cause);
    expect(
      failureCauseStreamField({
        kind: "partner-never-arrived",
        channel: "sftp",
      }),
    ).not.toHaveProperty("sharedName");
  });

  it("round trips the ignored-hello fact, its age and window floored", () => {
    const cause: FailureCause = {
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 90_000,
      ignoredHello: { ageMs: 10_800_000.75, windowMs: 90_000 },
    };
    const field = failureCauseStreamField(cause);
    expect(field).toEqual({
      ...cause,
      ignoredHello: { ageMs: 10_800_000, windowMs: 90_000 },
    });
    const line = JSON.stringify({ v: 1, type: "error", cause: field });
    const read = (parseBoundedJson(line) as { cause: unknown }).cause;
    expect(failureCauseFromUntrusted(read)).toEqual(field);
    expect(
      failureCauseStreamField({
        kind: "partner-never-arrived",
        channel: "filedrop",
      }),
    ).not.toHaveProperty("ignoredHello");
  });

  // A consumer older than the shared-name fact rebuilt the cause from the
  // facts it knew; the same rule here drops a fact newer than this build.
  it("a consumer that does not know a fact drops it and keeps the cause", () => {
    const line = JSON.stringify({
      v: 1,
      type: "error",
      cause: {
        kind: "partner-never-arrived",
        channel: "filedrop",
        waitedMs: 90_000,
        sharedName: true,
        laterFact: { nested: 1 },
      },
    });
    const read = (parseBoundedJson(line) as { cause: unknown }).cause;
    const rebuilt = failureCauseFromUntrusted(read);
    expect(rebuilt).toEqual({
      kind: "partner-never-arrived",
      channel: "filedrop",
      waitedMs: 90_000,
      sharedName: true,
    });
    expect(failureCauseStreamField(rebuilt!)).toEqual(rebuilt);
  });

  it("escapes a folder path and leaves every fact off the kind behind", () => {
    const path = "/data/\u001b[2Jdrop\u202e";
    const tagged = Object.assign(
      { kind: "folder-missing", path, code: "ENOENT" } as const,
      { extra: "not a fact" },
    );
    expect(failureCauseStreamField(tagged)).toEqual({
      kind: "folder-missing",
      path: sanitizeForDisplay(path, {
        maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
      }),
      code: "ENOENT",
    });
  });

  it("copies which certificate the partner refused and nothing else", () => {
    const tagged = Object.assign(
      { kind: "partner-refused-certificate", certificate: "absent" } as const,
      { extra: "not a fact" },
    );
    expect(failureCauseStreamField(tagged)).toEqual({
      kind: "partner-refused-certificate",
      certificate: "absent",
    });
  });

  it("escapes a registrar host and copies only its failure class's facts", () => {
    const host = "relay\u001b[2J.example.org";
    const cause = Object.assign(
      {
        kind: "relay-registrar-unreachable",
        host,
        port: 8443,
        failure: "no-answer",
        timedOutMs: 2000.9,
      } as const,
      { code: "ECONNRESET" },
    );
    expect(failureCauseStreamField(cause as FailureCause)).toEqual({
      kind: "relay-registrar-unreachable",
      host: sanitizeForDisplay(host, {
        maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
      }),
      port: 8443,
      failure: "no-answer",
      timedOutMs: 2000,
    });
  });

  it.each([
    [
      "host",
      {
        kind: "sftp-server-unreachable",
        host: "sftp\u001b[2J.example.org",
        port: 22,
        failure: "name-not-resolved",
        code: "ENOTFOUND",
      },
    ],
    [
      "path",
      { kind: "sftp-folder-missing", path: "/exchange/\u001b[2Jcounty" },
    ],
  ] as const)("escapes the %s of a cause that states one", (field, cause) => {
    const raw = (cause as unknown as Record<string, string>)[field];
    expect(failureCauseStreamField(cause)).toEqual({
      ...cause,
      [field]: sanitizeForDisplay(raw, {
        maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
      }),
    });
  });

  it.each(["sftp-sign-in-refused", "sftp-sign-in-unfinished"] as const)(
    "states the SFTP username of %s as typed, its control characters replaced",
    (kind) => {
      const stated = (username: string) =>
        failureCauseStreamField({ kind, username });
      expect(stated("COUNTY\\ana")).toEqual({
        kind,
        username: "COUNTY\\ana",
      });
      expect(stated("COUNTY\\ana\u001b[2J")).toEqual({
        kind,
        username: "COUNTY\\ana<1b>[2J",
      });
    },
  );

  it.each(["own", "invitation"] as const)(
    "states an %s relay as the source of a failed relay connection",
    (relaySource) => {
      const causes = [
        { kind: "relay-connection-failed", relaySource, failure: "full" },
        {
          kind: "relay-connection-failed",
          relaySource,
          failure: "lost",
          closeCode: 1006,
        },
      ] as const;
      for (const cause of causes)
        expect(failureCauseStreamField(cause)).toEqual(cause);
    },
  );

  it("floors a lost relay connection's close code and copies no close code for another failure", () => {
    expect(
      failureCauseStreamField({
        kind: "relay-connection-failed",
        failure: "lost",
        closeCode: 4999.7,
      }),
    ).toEqual({
      kind: "relay-connection-failed",
      failure: "lost",
      closeCode: 4999,
    });
    const full = Object.assign(
      { kind: "relay-connection-failed", failure: "full" } as const,
      { closeCode: 4008, reason: "relay text" },
    );
    expect(failureCauseStreamField(full as FailureCause)).toEqual({
      kind: "relay-connection-failed",
      failure: "full",
    });
  });

  it("copies a set-size cause's facts, floors its counts, and drops another limit's", () => {
    const counted = Object.assign(
      {
        kind: "set-over-limit",
        stage: "after-terms",
        limit: "partner-ceiling",
        valueCount: 12.9,
        limitValues: 11,
        scope: "every-key",
      } as const,
      { extra: "not a fact" },
    );
    expect(failureCauseStreamField(counted)).toEqual({
      kind: "set-over-limit",
      stage: "after-terms",
      limit: "partner-ceiling",
      valueCount: 12,
      limitValues: 11,
      scope: "every-key",
    });
    const uncounted = Object.assign(
      {
        kind: "set-over-limit",
        stage: "before-contact",
        limit: "uncounted",
      } as const,
      { valueCount: 3 },
    );
    expect(failureCauseStreamField(uncounted as FailureCause)).toEqual({
      kind: "set-over-limit",
      stage: "before-contact",
      limit: "uncounted",
    });
    const inRound: FailureCause = {
      kind: "set-over-limit",
      stage: "in-round",
      limit: "set-maximum",
      valueCount: 16_777_217,
      limitValues: 16_777_216,
    };
    const line = JSON.stringify({
      v: 1,
      type: "error",
      cause: failureCauseStreamField(inRound),
    });
    const read = (parseBoundedJson(line) as { cause: unknown }).cause;
    expect(failureCauseFromUntrusted(read)).toEqual(inRound);
  });

  it("copies a single-pass cause's facts, its party sizes one by one, and drops every other key", () => {
    const slots = Object.assign(
      {
        kind: "single-pass-over-limit",
        limit: "value-slots",
        local: Object.assign(
          { effectiveKeyCount: 2, recordCount: 5.5 },
          { name: "not a fact" },
        ),
        partner: { effectiveKeyCount: 2, recordCount: 2 },
        limitSlots: 6,
        localFansOut: true,
        cascadeFits: true,
      } as const,
      { recordCount: 9 },
    );
    expect(failureCauseStreamField(slots)).toEqual({
      kind: "single-pass-over-limit",
      limit: "value-slots",
      local: { effectiveKeyCount: 2, recordCount: 5 },
      partner: { effectiveKeyCount: 2, recordCount: 2 },
      limitSlots: 6,
      localFansOut: true,
      cascadeFits: true,
    });
    const browser = {
      kind: "single-pass-over-limit",
      limit: "browser-dataset",
      recordCount: 5,
      linkageKeyCount: 2,
      cascadeFits: true,
    } as const;
    expect(failureCauseStreamField(browser)).toEqual(browser);
    const resolved = Object.assign(
      {
        kind: "matches-over-limit",
        list: "resolved",
        matchCount: 5,
        limitMatches: 4,
      } as const,
      { list2: "grouping" },
    );
    expect(failureCauseStreamField(resolved)).toEqual({
      kind: "matches-over-limit",
      list: "resolved",
      matchCount: 5,
      limitMatches: 4,
    });
  });

  it("escapes a path that is not a regular file and copies nothing else", () => {
    const path = "/exchange/\u001b[2Jhello\u202e.json";
    const tagged = Object.assign(
      { kind: "exchange-file-not-regular", path } as const,
      { code: "EISDIR" },
    );
    expect(failureCauseStreamField(tagged as FailureCause)).toEqual({
      kind: "exchange-file-not-regular",
      path: sanitizeForDisplay(path, {
        maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
      }),
    });
  });

  it("floors an SFTP connect timeout's wait and copies its phase", () => {
    expect(
      failureCauseStreamField({
        kind: "sftp-connect-timed-out",
        phase: "sftp-start",
        timedOutMs: 30_000.6,
      }),
    ).toEqual({
      kind: "sftp-connect-timed-out",
      phase: "sftp-start",
      timedOutMs: 30_000,
    });
  });

  it("copies a non-SSH answer's shape only where the server sent bytes", () => {
    const closed = Object.assign(
      { kind: "sftp-server-not-ssh", answer: "closed-unanswered" } as const,
      { shape: "http" },
    );
    expect(failureCauseStreamField(closed as FailureCause)).toEqual({
      kind: "sftp-server-not-ssh",
      answer: "closed-unanswered",
    });
    expect(
      failureCauseStreamField({
        kind: "sftp-server-not-ssh",
        answer: "non-ssh",
        shape: "tls-alert",
      }),
    ).toEqual({
      kind: "sftp-server-not-ssh",
      answer: "non-ssh",
      shape: "tls-alert",
    });
  });

  it("round trips the SFTP key-exchange and file-handling causes through a stream line and the validator", () => {
    for (const cause of [
      { kind: "sftp-key-exchange-unsupported", missing: ["X25519"] },
      {
        kind: "file-handling-mismatch",
        setting: "lockless-rendezvous",
        thisSideOn: true,
      },
      {
        kind: "file-handling-mismatch",
        setting: "retain-files",
        thisSideOn: true,
        channel: "filedrop",
        separateFolders: true,
      },
      { kind: "other-run-files-at-entry", keptFiles: true },
      { kind: "shared-name-at-entry", keptFiles: true },
      { kind: "sftp-host-key-not-pinned" },
      {
        kind: "sftp-host-key-changed",
        presented: `SHA256:${"A".repeat(43)}`,
      },
      { kind: "partner-not-verified" },
      { kind: "sftp-lock-file-not-created" },
      { kind: "sftp-connections-refused" },
      { kind: "sftp-sessions-cut-off" },
      {
        kind: "sftp-server-unreachable",
        host: "sftp.example.org",
        port: 2222,
        failure: "no-connection",
        code: "ECONNREFUSED",
      },
      {
        kind: "sftp-server-unreachable",
        host: "sftp.example.org",
        port: 2222,
        failure: "no-answer",
        timedOutMs: 30_000,
      },
      { kind: "sftp-sign-in-refused", username: "ana", credential: "key" },
      { kind: "sftp-sign-in-refused", username: "ana" },
      { kind: "sftp-sign-in-unfinished", username: "ana", credential: "key" },
      {
        kind: "sftp-sign-in-unfinished",
        username: "ana",
        credential: "password",
        timedOutMs: 30_000,
      },
      { kind: "sftp-folder-missing", path: "/exchange/county" },
    ] as const satisfies ReadonlyArray<FailureCause>) {
      const line = JSON.stringify({
        v: 1,
        type: "error",
        cause: failureCauseStreamField(cause),
      });
      const read = (parseBoundedJson(line) as { cause: unknown }).cause;
      expect(failureCauseFromUntrusted(read)).toEqual(cause);
    }
  });

  it("floors an undelivered result's wait and states a failed write with none", () => {
    expect(
      failureCauseStreamField({
        kind: "result-not-delivered",
        failure: "stalled",
        timedOutMs: 60_000.9,
      }),
    ).toEqual({
      kind: "result-not-delivered",
      failure: "stalled",
      timedOutMs: 60_000,
    });
    const writeFailed = Object.assign(
      { kind: "result-not-delivered", failure: "write-failed" } as const,
      { timedOutMs: 60_000, code: "EPIPE" },
    );
    expect(failureCauseStreamField(writeFailed as FailureCause)).toEqual({
      kind: "result-not-delivered",
      failure: "write-failed",
    });
  });

  it("round trips a wait that ran out and a refused rename through a stream line and the validator", () => {
    for (const cause of [
      { kind: "key-exchange-timed-out", atInactivityLimit: true },
      { kind: "key-exchange-timed-out", unconfirmedHello: true },
      { kind: "inactivity-limit-reached", wait: "message", waitedMs: 30_000 },
      {
        kind: "inactivity-limit-reached",
        wait: "file-operation",
        waitedMs: 3_600_000,
        limit: "setting",
        replacesMatchingWait: true,
      },
      {
        kind: "inactivity-limit-reached",
        wait: "delivery",
        waitedMs: 28_800_000,
        limit: "record-counts",
        unconfirmedHello: true,
      },
      { kind: "rename-refused" },
    ] as const satisfies ReadonlyArray<FailureCause>) {
      const line = JSON.stringify({
        v: 1,
        type: "error",
        cause: failureCauseStreamField(cause),
      });
      const read = (parseBoundedJson(line) as { cause: unknown }).cause;
      expect(failureCauseFromUntrusted(read)).toEqual(cause);
    }
  });

  it("round trips a terms change and declined payload columns through a stream line and the validator", () => {
    for (const cause of [
      { kind: "terms-change-not-taken", reason: "unattended" },
      {
        kind: "terms-change-not-taken",
        reason: "would-not-load",
        invalidTerm: "linkage_terms.payload",
      },
      { kind: "payload-columns-declined", configuration: "not-written" },
      { kind: "payload-columns-not-recorded" },
    ] as const satisfies ReadonlyArray<FailureCause>) {
      const line = JSON.stringify({
        v: 1,
        type: "error",
        cause: failureCauseStreamField(cause),
      });
      const read = (parseBoundedJson(line) as { cause: unknown }).cause;
      expect(failureCauseFromUntrusted(read)).toEqual(cause);
    }
  });

  it("states a terms change's term escaped and cut, and drops a term from any other reason", () => {
    const term = `bell\u0007${"a".repeat(200)}`;
    expect(
      failureCauseStreamField({
        kind: "terms-change-not-taken",
        reason: "would-not-load",
        invalidTerm: term,
      }),
    ).toEqual({
      kind: "terms-change-not-taken",
      reason: "would-not-load",
      invalidTerm: sanitizeForDisplay(term, {
        maxLength: INVALID_TERM_MAX_LENGTH,
      }),
    });
    const declined = Object.assign(
      { kind: "terms-change-not-taken", reason: "declined" } as const,
      { invalidTerm: "linkage_terms" },
    );
    expect(failureCauseStreamField(declined as FailureCause)).toEqual({
      kind: "terms-change-not-taken",
      reason: "declined",
    });
  });

  it("round trips an undelivered result through a stream line and the validator", () => {
    for (const cause of [
      { kind: "result-not-delivered", failure: "stalled", timedOutMs: 60_000 },
      { kind: "result-not-delivered", failure: "write-failed" },
      { kind: "result-file-not-written", path: "/work/results" },
    ] as const satisfies ReadonlyArray<FailureCause>) {
      const line = JSON.stringify({
        v: 1,
        type: "error",
        cause: failureCauseStreamField(cause),
      });
      const read = (parseBoundedJson(line) as { cause: unknown }).cause;
      expect(failureCauseFromUntrusted(read)).toEqual(cause);
    }
  });

  it("round trips a memory shortfall and an unconfirmed last message through a stream line and the validator", () => {
    for (const cause of [
      {
        kind: "memory-shortfall",
        check: "own-input",
        records: 40_000_000,
        needBytes: 5_760_000_000,
        heapLimitBytes: 4_395_630_592,
        suggestedHeapMiB: 35_668,
      },
      {
        kind: "memory-shortfall",
        check: "partner-message",
        messageBytes: 52_428_800,
        needBytes: 3_000_000_000,
        availableBytes: 1_000_000_000,
      },
      { kind: "final-message-unconfirmed", ending: "wait-expired" },
      { kind: "final-message-unconfirmed", ending: "link-lost" },
    ] as const satisfies ReadonlyArray<FailureCause>) {
      const line = JSON.stringify({
        v: 1,
        type: "error",
        cause: failureCauseStreamField(cause),
      });
      const read = (parseBoundedJson(line) as { cause: unknown }).cause;
      expect(failureCauseFromUntrusted(read)).toEqual(cause);
    }
  });

  it("round trips blank matching columns, each name escaped and only its own facts stated", () => {
    const stray = {
      kind: "matching-column-blank",
      columns: [
        { name: "ssn\u001b[2J", type: "ssn", rows: 12 },
        { name: "phone", type: "phone_number" },
        { name: "SSN", type: "ssn", lastFourOnly: true },
      ],
    } as const;
    const line = JSON.stringify({
      v: 1,
      type: "error",
      cause: failureCauseStreamField(stray),
    });
    const read = (parseBoundedJson(line) as { cause: unknown }).cause;
    expect(read).toEqual({
      kind: "matching-column-blank",
      columns: [
        { name: "ssn\\x1b[2J", type: "ssn" },
        { name: "phone", type: "phone_number" },
        { name: "SSN", type: "ssn", lastFourOnly: true },
      ],
    });
    expect(failureCauseFromUntrusted(read)).toEqual(read);
  });

  it("states a memory shortfall's figures as whole counts, and only the facts of its check", () => {
    const stray = Object.assign(
      {
        kind: "memory-shortfall",
        check: "partner-message",
        messageBytes: 52_428_800.5,
        needBytes: 3_000_000_000.75,
        availableBytes: Number.NaN,
      } as const,
      { records: 5, suggestedHeapMiB: 4096 },
    );
    const field = failureCauseStreamField(stray as FailureCause);
    expect(field).toEqual({
      kind: "memory-shortfall",
      check: "partner-message",
      messageBytes: 52_428_800,
      needBytes: 3_000_000_000,
      availableBytes: 0,
    });
    expect(failureCauseFromUntrusted(field)).toEqual(field);
  });

  it("states a heap shortfall's suggested heap as a whole count the reader accepts only when positive", () => {
    const heapShortfall = {
      kind: "memory-shortfall",
      check: "own-input",
      records: 2_000_000,
      needBytes: 390_000_000,
      heapLimitBytes: 268_435_456,
      suggestedHeapMiB: 4096.7,
    } as const;
    const field = failureCauseStreamField(heapShortfall);
    expect(field).toMatchObject({ suggestedHeapMiB: 4096 });
    expect(failureCauseFromUntrusted(field)).toEqual(field);
    expect(
      failureCauseFromUntrusted(
        failureCauseStreamField({ ...heapShortfall, suggestedHeapMiB: 0 }),
      ),
    ).toBeUndefined();
  });

  it("drops a cause whose kind has no row rather than throwing", () => {
    for (const kind of ["partner-went-away", "toString", "__proto__", ""]) {
      const unknown = { kind } as unknown as FailureCause;
      expect(() => failureCauseStreamField(unknown)).not.toThrow();
      expect(failureCauseStreamField(unknown)).toBeUndefined();
    }
  });
});
