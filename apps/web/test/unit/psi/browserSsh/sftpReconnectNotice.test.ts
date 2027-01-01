import { expect, test } from "vitest";

import {
  SFTP_RECONNECTING_RUN_NOTICE,
  SFTP_SESSION_PER_POLL_RUN_NOTICE,
  sftpReconnectNotices,
} from "@psi/transport/sftpReconnectNotice";

import type { SftpReconnectState } from "@psi/transport/browserSsh/browserSftpTransport";

/** The lines on the page after each of `states`. */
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

test("the notice of a dropped SFTP connection shows during each reconnect alone", () => {
  expect(
    shownAfter([
      "started",
      "succeeded",
      "started",
      "succeeded",
      "started",
      "failed",
    ]),
  ).toEqual([
    [SFTP_RECONNECTING_RUN_NOTICE],
    [],
    [SFTP_RECONNECTING_RUN_NOTICE],
    [],
    [SFTP_RECONNECTING_RUN_NOTICE],
    [],
  ]);
});

test("the notice that the run signs in for each look follows the reconnect that made it so, and stays", () => {
  expect(shownAfter(["started", "switched", "started", "succeeded"])).toEqual([
    [SFTP_RECONNECTING_RUN_NOTICE],
    [SFTP_SESSION_PER_POLL_RUN_NOTICE],
    [SFTP_SESSION_PER_POLL_RUN_NOTICE, SFTP_RECONNECTING_RUN_NOTICE],
    [SFTP_SESSION_PER_POLL_RUN_NOTICE],
  ]);
});
