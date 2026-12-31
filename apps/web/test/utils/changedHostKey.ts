import { HostKeyRefusedError } from "@alcove/errors/errors";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import { PRESENTED_FINGERPRINT } from "./managedFailureTierEvidence";
import { SFTP_RECORD_FINGERPRINT } from "./sftpNoShow";

/** What a run fails with where the SFTP server presents another key than the
 * one `SFTP_RECORD_FIELDS` pins: at its first connection, or `acceptedBefore`,
 * as it connects again. */
export function changedHostKeyError(acceptedBefore = false): Error {
  return new Error("the run failed", {
    cause: markFailureCause(
      new HostKeyRefusedError("SFTP host-key verification failed", {
        changedKey: {
          pinned: [SFTP_RECORD_FINGERPRINT],
          presented: PRESENTED_FINGERPRINT,
          acceptedBefore,
        },
      }),
      { kind: "sftp-host-key-changed", presented: PRESENTED_FINGERPRINT },
    ),
  });
}
