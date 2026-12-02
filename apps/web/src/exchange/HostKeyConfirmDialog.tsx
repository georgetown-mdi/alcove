import { useCallback, useState } from "react";

import { Button, Group, Modal, Text } from "@mantine/core";
import { sanitizeForDisplay } from "@alcove/core";

import styles from "@styles/app.module.css";

import type { PresentedHostKey } from "@alcove/core";
import type { ReactElement } from "react";

/** The question the dialog asks, as its title. */
export const HOST_KEY_CONFIRM_TITLE = "Trust this SFTP server's key?";

interface Pending {
  presented: PresentedHostKey;
  answer: (trusted: boolean) => void;
}

/**
 * The first-use check of an SFTP server reached through this browser's own
 * relay: `confirmPresentedKey` shows the key the server presented and resolves
 * true only on the operator's yes, for `establishBrowserHostKeyTrust`. The
 * caller renders `dialog`. Closing the dialog answers no.
 */
export function useHostKeyConfirmation(): {
  confirmPresentedKey: (presented: PresentedHostKey) => Promise<boolean>;
  dialog: ReactElement;
} {
  const [pending, setPending] = useState<Pending>();

  const confirmPresentedKey = useCallback(
    (presented: PresentedHostKey) =>
      new Promise<boolean>((resolve) => {
        setPending({
          presented,
          answer: (trusted) => {
            setPending(undefined);
            resolve(trusted);
          },
        });
      }),
    [],
  );

  const dialog = (
    <Modal
      opened={pending !== undefined}
      onClose={() => pending?.answer(false)}
      title={HOST_KEY_CONFIRM_TITLE}
      centered
      transitionProps={{ duration: 0 }}
    >
      {pending !== undefined && (
        <>
          <Text size="sm">
            No fingerprint is set for this server. Ask its administrator for the
            fingerprint, and trust the key only if the two match.
          </Text>
          <dl>
            <dt>Key type</dt>
            <dd className={styles.mono}>
              {sanitizeForDisplay(pending.presented.keyType)}
            </dd>
            <dt>Fingerprint</dt>
            <dd className={styles.mono}>
              {sanitizeForDisplay(pending.presented.fingerprint)}
            </dd>
          </dl>
          <Group mt="md">
            <Button variant="default" onClick={() => pending.answer(false)}>
              Do not trust it
            </Button>
            <Button onClick={() => pending.answer(true)}>Trust this key</Button>
          </Group>
        </>
      )}
    </Modal>
  );

  return { confirmPresentedKey, dialog };
}
