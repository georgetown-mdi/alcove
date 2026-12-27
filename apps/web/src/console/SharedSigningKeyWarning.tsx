import { useEffect, useRef, useState } from "react";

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
  JobSharedFolders,
  JobSigningIdentityLocation,
} from "@alcove/console-job-api/intentSchemas";
import type { SharedSigningKeysAnswer } from "@psi/jobClient/signingIdentityClient";
import type { SigningKeyInUse } from "@psi/receiptsModel";

/** Asks which signing keys the folders share. */
export type AskSharedSigningKeys = (
  sharedFolders: JobSharedFolders,
  identityLocation: JobSigningIdentityLocation | undefined,
) => Promise<SharedSigningKeysAnswer>;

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
  ask = fetchSharedSigningKeys,
}: {
  /** Whose shared folders the exchange uses. */
  sharedFolders: JobSharedFolders;
  signingKey: SigningKeyInUse;
  /** The fingerprint the page shows for that key, where it has read one. */
  fingerprint?: string | undefined;
  /** Counts the reads and writes of the configuration naming the folders. */
  configurationGeneration?: number;
  /** Asks the console; read each time it asks, and never a reason to ask. */
  ask?: AskSharedSigningKeys;
}) {
  const [answer, setAnswer] = useState<SharedSigningKeysAnswer>();
  const askNow = useRef(ask);
  askNow.current = ask;
  const locationKey = JSON.stringify(signingKey.location ?? null);
  useEffect(() => {
    let current = true;
    void askNow.current(sharedFolders, signingKey.location).then((answered) => {
      if (current) setAnswer(answered);
    });
    return () => {
      current = false;
    };
  }, [sharedFolders, locationKey, fingerprint, configurationGeneration]);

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
