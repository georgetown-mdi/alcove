import { useEffect, useState } from "react";

import { Alert, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { fetchSharedSigningKeys } from "@psi/jobClient/signingIdentityClient";
import styles from "@styles/app.module.css";

import {
  SHARED_SIGNING_KEY_TITLE,
  SHARED_SIGNING_KEY_UNANSWERED,
  sharedSigningKeyParagraphs,
} from "./sharedSigningKeyModel";

import type {
  SharedSigningKey,
  SharedSigningKeysAnswer,
} from "@psi/jobClient/signingIdentityClient";
import type { JobSharedFolders } from "@alcove/console-job-api/intentSchemas";
import type { SigningKeyInUse } from "@psi/receiptsModel";

/**
 * The warning beside the control that starts a shared-folder exchange, where a
 * folder it shares holds one of this party's signing keys. It asks the console
 * when it is shown and again when the key it is told of changes
 * (`fingerprint`, the location in `signingKey`) or the file naming the folders
 * does (`configurationGeneration`), since a key can be made and a folder
 * changed on the same page. It holds nothing back itself.
 */
export function SharedSigningKeyWarning({
  sharedFolders,
  signingKey,
  fingerprint,
  configurationGeneration,
  onSharedKeysShown,
}: {
  /** Whose shared folders the exchange uses. */
  sharedFolders: JobSharedFolders;
  signingKey: SigningKeyInUse;
  /** The fingerprint the page shows for that key, where it has read one. */
  fingerprint?: string | undefined;
  /** Counts the reads and writes of the configuration naming the folders. */
  configurationGeneration?: number;
  /** Told which keys the warning names, none where it is not shown. It must
   * keep its identity between renders. */
  onSharedKeysShown?: (sharedKeys: ReadonlyArray<SharedSigningKey>) => void;
}) {
  const [answer, setAnswer] = useState<SharedSigningKeysAnswer>();
  const locationKey = JSON.stringify(signingKey.location ?? null);
  useEffect(() => {
    let current = true;
    void fetchSharedSigningKeys(sharedFolders, signingKey.location).then(
      (answered) => {
        if (current) setAnswer(answered);
      },
    );
    return () => {
      current = false;
    };
  }, [sharedFolders, locationKey, fingerprint, configurationGeneration]);
  useEffect(() => {
    if (answer?.kind !== "answered") return;
    onSharedKeysShown?.(answer.sharedKeys);
    return () => onSharedKeysShown?.([]);
  }, [answer, onSharedKeysShown]);

  if (answer === undefined) return null;
  if (answer.kind === "unanswered")
    return (
      <Text size="sm" role="status">
        {SHARED_SIGNING_KEY_UNANSWERED}
      </Text>
    );
  if (answer.sharedKeys.length === 0) return null;
  return (
    <Alert
      color="warn"
      icon={<IconAlertTriangle aria-hidden />}
      title={SHARED_SIGNING_KEY_TITLE}
      classNames={{ body: styles.wrapLongText }}
    >
      {sharedSigningKeyParagraphs(answer.sharedKeys, signingKey).map(
        (paragraph) => (
          <Text key={paragraph} size="sm">
            {paragraph}
          </Text>
        ),
      )}
    </Alert>
  );
}
