import { useCallback, useEffect, useRef, useState } from "react";

import { Button, Group, Text } from "@mantine/core";
import { flushSync } from "react-dom";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { QuestionDialog } from "@components/QuestionDialog";
import { enteredRelayCheck } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import styles from "@styles/app.module.css";

import type {
  BrowserHostKeyServer,
  BrowserHostKeyTrustDeps,
} from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { ReactElement, ReactNode } from "react";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";

/** The question the dialog asks, as its title. */
export const HOST_KEY_CONFIRM_TITLE = "Trust this SFTP server's fingerprint?";

/** The question's title where a saved exchange holds another fingerprint. */
export const HOST_KEY_REPLACE_TITLE = "Use the SFTP server's new fingerprint?";

/**
 * What trusting the key does for a one-off run, whose page keeps the key in
 * memory for that invitation (`ConfirmedHostKeyMemory`), and which a save of the
 * completed exchange stores with it.
 */
export const HOST_KEY_TRUST_EFFECT =
  "Trusting it lets this exchange sign in to the server. Alcove keeps the " +
  "fingerprint for this invitation until you close this page, and saves it " +
  "only if you save the exchange to run again.";

/**
 * What trusting the key does for a recurring exchange, which stores it with
 * the exchange (`persistManagedExchangeHostKeyPin`).
 */
export const SAVED_HOST_KEY_TRUST_EFFECT =
  "Trusting it lets this exchange sign in to the server. Alcove saves the " +
  "fingerprint with this exchange, and later runs, scheduled ones too, " +
  "check the server against it.";

/** The key a server presented, to ask about. */
export interface HostKeyAsked {
  presented: PresentedHostKey;
  server: BrowserHostKeyServer;
  /** The fingerprints a yes replaces, none at first use. */
  saved: ReadonlyArray<string>;
}

interface Pending extends HostKeyAsked {
  answer: (trusted: boolean) => void;
}

/**
 * The first-use check of an SFTP server, for a one-off run through either
 * party's relay: `confirmPresentedKey` shows the server and the key it
 * presented and resolves true only on the operator's yes, for
 * `establishBrowserHostKeyTrust`. The caller renders `dialog`. Closing the
 * dialog answers no, as do a newer request, for the one it replaces, and the
 * holder unmounting; a request after that is answered no unasked. A saved
 * exchange's run asks over every page instead (`askAboutServerKey`).
 * `relayEntered` is {@link HostKeyQuestion}'s.
 */
export function useHostKeyConfirmation(relayEntered = false): {
  confirmPresentedKey: BrowserHostKeyTrustDeps["confirmPresentedKey"];
  dialog: ReactElement;
} {
  const [pending, setPending] = useState<Pending>();
  // Kept apart from the state so a request answered no by its replacement or
  // by the unmount is found even before a render shows it.
  const open = useRef<Pending | undefined>(undefined);
  const mounted = useRef(false);

  const confirmPresentedKey = useCallback(
    (
      presented: PresentedHostKey,
      server: BrowserHostKeyServer,
      saved: ReadonlyArray<string> = [],
    ) =>
      new Promise<boolean>((resolve) => {
        if (!mounted.current) {
          resolve(false);
          return;
        }
        open.current?.answer(false);
        const request: Pending = {
          presented,
          server,
          saved,
          answer: (trusted) => {
            if (open.current !== request) return;
            open.current = undefined;
            setPending(undefined);
            resolve(trusted);
          },
        };
        open.current = request;
        // Rendered at once, since the dialog returns focus on closing to what
        // had it when its open effect ran, and an effect left for later runs
        // after the dialog has taken focus itself.
        flushSync(() => setPending(request));
      }),
    [],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      open.current?.answer(false);
    };
  }, []);

  const dialog = (
    <HostKeyQuestion
      asked={pending}
      trustEffect={HOST_KEY_TRUST_EFFECT}
      relayEntered={relayEntered}
      onAnswer={(trusted) => pending?.answer(trusted)}
    />
  );

  return { confirmPresentedKey, dialog };
}

/**
 * The dialog that shows an SFTP server's key and asks whether to trust it,
 * closed while `asked` is absent. `about` leads its text, for a question shown
 * over a page that is not the exchange's (`QuestionDialog`, `overPages`).
 */
export function HostKeyQuestion({
  asked,
  trustEffect,
  relayEntered = false,
  about,
  onAnswer,
}: {
  asked: HostKeyAsked | undefined;
  /** What a yes keeps, where it replaces no fingerprint. */
  trustEffect: string;
  /** Whether the person entered the relay the key came through for this
   * exchange, which the question then asks them to check. */
  relayEntered?: boolean;
  about?: ReactNode;
  onAnswer: (trusted: boolean) => void;
}) {
  const savedCount = asked?.saved.length ?? 0;
  const replaces = savedCount > 0;
  const several = savedCount > 1;
  const savedOnes = several ? "saved ones" : "saved one";
  return (
    <QuestionDialog
      opened={asked !== undefined}
      onClose={() => onAnswer(false)}
      overPages={about !== undefined}
      title={replaces ? HOST_KEY_REPLACE_TITLE : HOST_KEY_CONFIRM_TITLE}
      says={
        asked !== undefined && (
          <>
            {about}
            <Text size="sm">
              {replaces
                ? `The server presented a fingerprint other than the ${savedOnes}. ` +
                  "Ask its administrator for the current fingerprint, and use " +
                  "the new one only if the two match. If they do not, keep " +
                  `the ${savedOnes} and ask whoever runs the SFTP relay: it ` +
                  "may lead to another server."
                : "No fingerprint is set for this server. Ask its " +
                  "administrator for the fingerprint, and trust this one " +
                  "only if the two match."}
            </Text>
            {relayEntered && (
              <Text size="sm" mt="xs" className={styles.wrapLongText}>
                {enteredRelayCheck(asked.server.host)}
              </Text>
            )}
            <Text size="sm" mt="xs">
              {!replaces
                ? trustEffect
                : several
                  ? "The new fingerprint replaces all the saved ones. If " +
                    "several machines share this address, runs that reach " +
                    "another one will stop."
                  : "The new fingerprint takes the place of the saved one. " +
                    "Later runs, scheduled ones too, check the server " +
                    "against it."}
            </Text>
            <dl>
              <dt>Server</dt>
              <dd className={`${styles.mono} ${styles.wrapLongText}`}>
                {sanitizeForDisplay(asked.server.host)}
              </dd>
              {asked.server.port !== undefined && (
                <>
                  <dt>Port</dt>
                  <dd className={styles.mono}>{asked.server.port}</dd>
                </>
              )}
              <dt>Key type</dt>
              <dd className={styles.mono}>
                {sanitizeForDisplay(asked.presented.keyType)}
              </dd>
              {replaces && (
                <dt>{several ? "Saved fingerprints" : "Saved fingerprint"}</dt>
              )}
              {asked.saved.map((fingerprint) => (
                <dd
                  key={fingerprint}
                  className={`${styles.mono} ${styles.wrapLongText}`}
                >
                  {sanitizeForDisplay(fingerprint)}
                </dd>
              ))}
              <dt>{replaces ? "New fingerprint" : "Fingerprint"}</dt>
              <dd className={`${styles.mono} ${styles.wrapLongText}`}>
                {sanitizeForDisplay(asked.presented.fingerprint)}
              </dd>
            </dl>
          </>
        )
      }
    >
      <Group mt="md">
        <Button variant="default" onClick={() => onAnswer(false)}>
          {!replaces
            ? "Do not trust it"
            : several
              ? "Keep the saved fingerprints"
              : "Keep the saved fingerprint"}
        </Button>
        <Button onClick={() => onAnswer(true)}>
          {replaces ? "Use the new fingerprint" : "Trust this fingerprint"}
        </Button>
      </Group>
    </QuestionDialog>
  );
}
