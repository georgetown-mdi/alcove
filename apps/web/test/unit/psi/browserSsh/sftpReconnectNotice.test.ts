import { describe, expect, test } from "vitest";

import {
  SFTP_RECONNECTED_RUN_NOTICE,
  SFTP_RECONNECTING_RUN_NOTICE,
  sftpReconnectNotices,
} from "@psi/transport/sftpReconnectNotice";

import type { SftpReconnectState } from "@psi/transport/browserSsh/browserSftpTransport";

/** The notices on the page after each of `states`. */
function shownAfter(states: Array<SftpReconnectState>): Array<Array<string>> {
  let shown: Array<string> = [];
  const report = sftpReconnectNotices(
    (message) => (shown = [...shown, message]),
    (message) => (shown = shown.filter((notice) => notice !== message)),
  );
  return states.map((state) => {
    report(state);
    return shown;
  });
}

describe("the notices of a dropped SFTP connection", () => {
  test("say that it is being made again, then that it was", () => {
    expect(shownAfter(["started", "succeeded"])).toEqual([
      [SFTP_RECONNECTING_RUN_NOTICE],
      [SFTP_RECONNECTED_RUN_NOTICE],
    ]);
  });

  test("go when it cannot be made again", () => {
    expect(shownAfter(["started", "failed"])).toEqual([
      [SFTP_RECONNECTING_RUN_NOTICE],
      [],
    ]);
  });

  test("show once in a run that connects again many times", () => {
    const states = Array.from({ length: 5 }).flatMap(
      () => ["started", "succeeded"] as const,
    );
    expect(shownAfter([...states, "started", "failed"]).slice(1)).toEqual(
      Array.from({ length: 11 }).fill([SFTP_RECONNECTED_RUN_NOTICE]),
    );
  });
});
