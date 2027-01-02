import { useState } from "react";

import { Alert, Button } from "@mantine/core";

import {
  showInstallPrompt,
  useHoldsInstallOffer,
  useInstallPrompt,
} from "@utils/installPrompt";
import {
  storedWorkingDirectoryUsable,
  workingDirectoryGrantSupported,
} from "@psi/managed/managedWorkingDirectory";
import { isInstalledRuntime as installedRuntime } from "@utils/installedRuntime";
import { betweenVisitNotificationState as notificationState } from "@psi/managed/betweenVisitNotifier";

import { BusyButton } from "@components/BusyButton";
import { alertRoleFor } from "@theme";
import styles from "@styles/app.module.css";

import {
  NOTIFICATIONS_IN_INSTALLED_APP,
  READINESS_LIMIT_NOTE,
  installBrowser,
  installOffer,
  installOfferText,
  keepRunningChecklist,
  readinessLines,
  readinessReady,
  readinessTitle,
  separateStorageNote,
} from "./keepRunningModel";
import { browserReadinessCheck, runReadinessCheck } from "./readinessCheck";
import { BetweenVisitNotifications } from "./BetweenVisitNotifications";

import type { InstallBrowser, ReadinessReport } from "./keepRunningModel";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ReadinessCheckDependencies } from "./readinessCheck";

/**
 * What a scheduled exchange needs to run with nobody present, on its page: the
 * install offer until it is the installed app (a button where the browser
 * offered to install, that browser's own steps otherwise), the keep-running
 * checklist with the notifications switch at its end, and a readiness check of
 * the next window that starts no run (see {@link ./readinessCheck.ts}).
 */
export function KeepRunningSection({
  record,
  sftpSignInSaved,
  onNotReady = () => undefined,
  isInstalledRuntime = installedRuntime,
  browser = installBrowser(navigator),
  readinessCheck = browserReadinessCheck,
}: {
  record: ManagedExchangeRecord;
  /** Whether this browser holds what an SFTP exchange signs in with; absent
   * for any other exchange. */
  sftpSignInSaved?: boolean | undefined;
  /** Told the lines of each check that are not ready, which can name another
   * section of the page. */
  onNotReady?: (lines: ReadonlyArray<string>) => void;
  /** Whether this page is the installed app. Defaults to
   * {@link installedRuntime}. */
  isInstalledRuntime?: () => boolean;
  /** The browser whose install steps show. Defaults to this one. */
  browser?: InstallBrowser;
  /** The platform readings the readiness check makes. */
  readinessCheck?: ReadinessCheckDependencies;
}) {
  useHoldsInstallOffer();
  const install = useInstallPrompt();
  const [installAnswer, setInstallAnswer] = useState<"dismissed">();
  const [checking, setChecking] = useState(false);
  const [report, setReport] = useState<ReadinessReport>();
  const installed = isInstalledRuntime();
  const offer = installOffer({
    installedRuntime: installed,
    installedFromThisPage: install.installedFromThisPage,
    promptAvailable: install.available,
  });
  const offerText = installOfferText(offer, browser);
  const storageNote = separateStorageNote(offer, browser);
  const checklist = keepRunningChecklist({
    folderGrantSupported: workingDirectoryGrantSupported(),
    hasWorkingFolder: storedWorkingDirectoryUsable(
      record.workingDirectoryHandle,
    ),
    ...(sftpSignInSaved !== undefined && { sftpSignInSaved }),
  });

  async function promptInstall() {
    const outcome = await showInstallPrompt();
    if (outcome === "dismissed") setInstallAnswer("dismissed");
  }

  async function check() {
    setChecking(true);
    onNotReady([]);
    try {
      const checked = await runReadinessCheck(record, readinessCheck);
      setReport(checked);
      onNotReady(
        readinessLines(checked)
          .filter((line) => !line.ok)
          .map((line) => line.message),
      );
    } finally {
      setChecking(false);
    }
  }

  const resultColor =
    report === undefined
      ? undefined
      : readinessReady(report)
        ? "success"
        : "warn";

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>Keep it running</h2>
      {offerText !== undefined && <p className={styles.small}>{offerText}</p>}
      {storageNote !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{storageNote}</p>
      )}
      {offer === "button" && (
        <Button variant="default" onClick={() => void promptInstall()}>
          Install Alcove
        </Button>
      )}
      {offer === "instructions" && installAnswer === "dismissed" && (
        <p className={`${styles.small} ${styles.sub}`}>
          You closed the install prompt. Install Alcove later from your
          browser&apos;s menu.
        </p>
      )}
      <h3 className={styles.eyebrow}>For runs with nobody present</h3>
      <ul className={styles.small}>
        {checklist.map((item) => (
          <li key={item.id}>
            {item.instruction}
            {item.done !== undefined && (
              <strong>{item.done ? " Done." : " Not yet."}</strong>
            )}
          </li>
        ))}
        {notificationState() !== "unsupported" && (
          <li>
            {installed ? (
              <BetweenVisitNotifications
                isInstalledRuntime={isInstalledRuntime}
              />
            ) : (
              NOTIFICATIONS_IN_INSTALLED_APP
            )}
          </li>
        )}
      </ul>
      <BusyButton
        variant="default"
        busy={checking}
        onClick={() => void check()}
        mt="xs"
      >
        Check readiness for next window
      </BusyButton>
      {report !== undefined && resultColor !== undefined && (
        <Alert
          color={resultColor}
          role={alertRoleFor(resultColor)}
          title={readinessTitle(report)}
          mt="sm"
        >
          <ul className={styles.small}>
            {readinessLines(report).map((line) => (
              <li key={line.id}>
                <strong>{line.ok ? "Ready: " : "Not ready: "}</strong>
                {line.message}
              </li>
            ))}
          </ul>
          <p className={`${styles.small} ${styles.sub}`}>
            {READINESS_LIMIT_NOTE}
          </p>
        </Alert>
      )}
    </div>
  );
}
