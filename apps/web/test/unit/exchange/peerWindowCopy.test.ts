import { describe, expect, test } from "vitest";

import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { DEFAULT_WEBRTC_PEER_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { ProcessState } from "@alcove/psi/participant";

import {
  browserListeningBody,
  browserSftpRunKeepOpenBody,
  peerWindowDurationPhrase,
  serverJobPeerWindowBody,
} from "@exchange/RunSurface";
import { initialRun, runWithStages } from "@exchange/exchangeRun";

describe("browserListeningBody", () => {
  test("asks for the SFTP password beside the file where a reload needs it", () => {
    expect(browserListeningBody(undefined, true, true)).toContain(
      "Closing the tab cancels the invitation; if you reload, enter your " +
        "SFTP password or choose your private key file, then choose your CSV " +
        "file again to keep waiting.",
    );
    expect(browserListeningBody(undefined, true)).toContain(
      "if you reload, choose your file again to keep waiting.",
    );
    expect(browserListeningBody(undefined, false)).toContain(
      "Closing the tab cancels the invitation; reloading cancels it too, and " +
        "you would create a new one.",
    );
  });
});

describe("browserSftpRunKeepOpenBody", () => {
  const closing = "Closing or reloading this tab stops it for both of you.";
  const withKeys = (count: number) =>
    runWithStages(
      initialRun(),
      Array.from({ length: count }, (_, key) => ({
        id: `stage ${key + 1} / ${count}`,
        label: `Matching records (key ${key + 1} of ${count})`,
        state: ProcessState.BeforeStart,
      })),
    );

  const takes = (length: string) =>
    `An exchange over SFTP can take ${length}, and longer with large files. ` +
    closing;

  test("states how long the keys of this exchange can take", () => {
    expect(browserSftpRunKeepOpenBody(withKeys(30))).toBe(
      takes("about 15 minutes with 30 keys"),
    );
    expect(browserSftpRunKeepOpenBody(withKeys(1))).toBe(
      takes("about a minute with 1 key"),
    );
  });

  test("states a few minutes where all the keys are matched at once", () => {
    expect(browserSftpRunKeepOpenBody(withKeys(0))).toBe(
      takes("a few minutes"),
    );
  });

  test("states no time before the keys are known", () => {
    expect(browserSftpRunKeepOpenBody(initialRun())).toBe(
      `Your browser is running the exchange with your partner. ${closing}`,
    );
  });
});

describe("serverJobPeerWindowBody", () => {
  test("states the file-sync default wait for SFTP and a shared folder", () => {
    for (const channel of ["sftp", "filedrop"] as const) {
      expect(serverJobPeerWindowBody(channel)).toBe(
        "Your partner must run their side at the same time. This side waits " +
          `about ${peerWindowDurationPhrase(DEFAULT_PEER_TIMEOUT_MS)}.`,
      );
    }
  });

  test("states the WebRTC default wait, never the file-sync one", () => {
    expect(serverJobPeerWindowBody("webrtc")).toBe(
      "Your partner must run their side at the same time. This side waits " +
        `about ${peerWindowDurationPhrase(DEFAULT_WEBRTC_PEER_TIMEOUT_MS)}.`,
    );
    expect(serverJobPeerWindowBody("webrtc")).toContain("10 minutes");
    expect(serverJobPeerWindowBody("webrtc")).not.toContain("an hour");
    expect(serverJobPeerWindowBody("sftp")).toContain("an hour");
  });

  test("states the run's configured peer timeout over the channel default", () => {
    expect(serverJobPeerWindowBody("webrtc", 30 * 60_000)).toContain(
      "waits about 30 minutes.",
    );
    expect(serverJobPeerWindowBody("sftp", 2 * 3_600_000)).toContain(
      "waits about 2 hours.",
    );
  });

  test("formats durations, with an hour displayed as 'an hour'", () => {
    expect(peerWindowDurationPhrase(3_600_000)).toBe("an hour");
    expect(peerWindowDurationPhrase(2 * 3_600_000)).toBe("2 hours");
    expect(peerWindowDurationPhrase(60_000)).toBe("a minute");
    expect(peerWindowDurationPhrase(30 * 60_000)).toBe("30 minutes");
  });
});
