import { CopyableCode } from "@components/CopyableCode";
import styles from "@styles/app.module.css";

import { PODMAN_USER_NAMESPACE_FLAG } from "@alcove/printed-run-commands/containerAccount";

import {
  PODMAN_CRON_LINGERING_COMMAND,
  PODMAN_CRON_LINGERING_NOTE,
} from "@psi/scheduledRunCommand";

import type { ShownRunLines } from "@psi/scheduledRunCommand";

/**
 * The command and cron line for rootless Podman, which maps the operator onto
 * the image's account with a user namespace where Docker takes `--user`. Shown
 * after the Docker lines; renders nothing where those lines are not shown.
 */
export function PodmanLines({
  lines,
}: {
  lines: Pick<ShownRunLines, "podmanRunCommand" | "podmanCronLine">;
}) {
  const { podmanRunCommand, podmanCronLine } = lines;
  if (podmanRunCommand === undefined || podmanCronLine === undefined)
    return null;
  return (
    <>
      <p className={styles.small}>
        With rootless Podman, use these in place of the Docker command and cron
        line above. They run Alcove as you with {PODMAN_USER_NAMESPACE_FLAG}:
      </p>
      <CopyableCode
        code={podmanRunCommand}
        ariaLabel="exchange command for rootless Podman"
      />
      <CopyableCode
        code={podmanCronLine}
        ariaLabel="cron schedule line for rootless Podman"
      />
      <p className={styles.small}>{PODMAN_CRON_LINGERING_NOTE}</p>
      <CopyableCode
        code={PODMAN_CRON_LINGERING_COMMAND}
        ariaLabel="command to enable lingering for your account"
      />
    </>
  );
}
