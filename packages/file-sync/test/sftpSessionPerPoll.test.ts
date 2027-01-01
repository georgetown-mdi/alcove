// When an SFTP run goes over to a session for each look at the folder, and how
// often it looks from then on
// (docs/spec/SFTP_SESSION_RECOVERY.md, "The switch to a session for each poll").

import { describe, expect, test } from "vitest";

import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";

import {
  FileSyncConnection,
  TERMINAL_FRAME_DRAIN_TIMEOUT_MS,
} from "../src/fileSyncConnection.ts";
import {
  SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS,
  SWITCHED_POLL_INTERVAL_MS,
  switchedPollIntervalMs,
  switchesToSessionPerPoll,
} from "../src/sftpSessionPerPoll.ts";
import { makeMockClient } from "../src/testing/memoryFileTransport.ts";

test.each([
  { allowed: 0, switchesAt: undefined },
  { allowed: 1, switchesAt: 1 },
  { allowed: 3, switchesAt: 3 },
])(
  "a run that may lose $allowed sessions switches at loss $switchesAt",
  ({ allowed, switchesAt }) => {
    const first = [1, 2, 3, 4].find((lost) =>
      switchesToSessionPerPoll(lost, allowed),
    );
    expect(first).toBe(switchesAt);
  },
);

describe("the interval between two looks after the switch", () => {
  const interval = (
    run: Partial<Parameters<typeof switchedPollIntervalMs>[0]>,
  ) =>
    switchedPollIntervalMs({
      configuredMs: 1_000,
      inactivityLimitMs: DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
      keyExchangeDone: true,
      ...run,
    });

  test("leaves a closing partner's wait for its last file time for a look", () => {
    expect(interval({})).toBe(SWITCHED_POLL_INTERVAL_MS);
    expect(SWITCHED_POLL_INTERVAL_MS).toBeLessThan(
      TERMINAL_FRAME_DRAIN_TIMEOUT_MS,
    );
  });

  test("is shorter until the key exchange is done", () => {
    expect(interval({ keyExchangeDone: false })).toBe(
      SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS,
    );
  });

  test("is the run's own where that is longer", () => {
    expect(interval({ configuredMs: 300_000 })).toBe(300_000);
  });

  test("gives the inactivity limit four looks", () => {
    expect(interval({ inactivityLimitMs: 60_000 })).toBe(15_000);
  });
});

test("a connection keeps its interval until its transport switches", () => {
  let switched = false;
  const { client } = makeMockClient();
  const connection = new FileSyncConnection(
    Object.assign(client, { switchedToSessionPerPoll: () => switched }),
    { pollingFrequency: 1_000, verbose: -1 },
  );
  expect(connection.inboundPollIntervalMs()).toBe(1_000);
  switched = true;
  expect(connection.inboundPollIntervalMs()).toBe(
    SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS,
  );
});
