import { useCallback, useEffect, useRef, useState } from "react";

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
 * caller renders `dialog`. Closing the dialog answers no, as do a newer
 * request, for the one it replaces, and the holder unmounting.
 */
export function useHostKeyConfirmation(): {
  confirmPresentedKey: (presented: PresentedHostKey) => Promise<boolean>;
  dialog: ReactElement;
} {
  const [pending, setPending] = useState<Pending>();
  // Kept apart from the state so a request answered no by its replacement or
  // by the unmount is found even before a render shows it.
  const open = useRef<Pending | undefined>(undefined);

  const confirmPresentedKey = useCallback(
    (presented: PresentedHostKey) =>
      new Promise<boolean>((resolve) => {
        open.current?.answer(false);
        const request: Pending = {
          presented,
          answer: (trusted) => {
            if (open.current !== request) return;
            open.current = undefined;
            setPending(undefined);
            resolve(trusted);
          },
        };
        open.current = request;
        setPending(request);
      }),
    [],
  );

  useEffect(
    () => () => {
      open.current?.answer(false);
    },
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
