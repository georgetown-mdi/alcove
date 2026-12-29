import { Box, Button, Text } from "@mantine/core";
import { useState } from "react";

import {
  buildImageReference,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";
import {
  openExchangeSharesKeyFolder,
  signingFolderRemedy,
} from "@psi/receiptsModel";
import { BusyButton } from "@components/BusyButton";
import { alcoveVersion } from "@utils/clientConfig";
import { installedCommandLine } from "@psi/oneOffCommand";
import { resolveSigningFingerprint } from "@psi/jobClient/signingIdentityClient";
import styles from "@styles/app.module.css";
import { useRequestGeneration } from "@utils/requestGeneration";

import { TURN_ON_SIGNED_RECEIPTS_LABEL } from "../exchange/partnerSignsOfferModel";

import { OneOffCommandLines } from "./OneOffCommandLines";

import type { KeptFileReviewState } from "@exchange/keptConfigurationReviewModel";
import type { OneOffCommand } from "@psi/oneOffCommand";

const TURN_ON_ARGS = ["config", "set", "signing.mode=certificate"];

/** `alcove config set signing.mode=certificate` over the working folder's
 * `alcove.yaml`, for the installed Alcove on Windows or from the image. */
function turnOnCommand(onWindows: boolean): OneOffCommand {
  return onWindows
    ? installedCommandLine(TURN_ON_ARGS, true)
    : workingFolderCommand(TURN_ON_ARGS, {
        image: buildImageReference(alcoveVersion()),
      });
}

/**
 * The yes to signed receipts over an `alcove.yaml` kept in the console's
 * working folder, which the page's own receipts settings do not reach. The
 * console makes the signing key for `makesKeyFor`, the name that file states,
 * and `alcove accept` finds the key and turns the file's signing on. Where
 * there is no such name, or no key came of it, the command that does both.
 * Whether accepting turns signing on is the CLI's answer (`turnsOn`), which
 * the page asks for again (`review`) once the key is made. A key made after
 * this has unmounted, as for a newer invitation, is not reported to `onKey`.
 */
export function KeptConfigurationSigning({
  makesKeyFor,
  fingerprint,
  review,
  turnsOn,
  onWindows,
  sharesFolders,
  onKey,
  onReviewAgain,
}: {
  makesKeyFor: string | undefined;
  /** The fingerprint of the key accepting signs with, or of the key a yes
   * made. */
  fingerprint: string | undefined;
  review: KeptFileReviewState;
  turnsOn: boolean;
  onWindows: boolean;
  /** Whether the file's exchange is over a shared folder, where the console
   * makes no key in a folder it shares. */
  sharesFolders: boolean;
  onKey: (fingerprint: string) => void;
  onReviewAgain: () => void;
}) {
  const [making, setMaking] = useState(false);
  const [failed, setFailed] = useState<
    "sharedFolder" | "openExchange" | "other"
  >();
  const keyRequests = useRequestGeneration();

  async function make(name: string): Promise<void> {
    const request = keyRequests.next();
    setMaking(true);
    setFailed(undefined);
    const outcome = await resolveSigningFingerprint(
      name,
      sharesFolders ? { sharedFolders: "keptConfiguration" } : {},
    );
    if (!keyRequests.isCurrent(request)) return;
    setMaking(false);
    if (outcome.kind === "ok" && outcome.boundIdentity === name)
      onKey(outcome.fingerprint);
    else
      setFailed(
        outcome.kind === "sharedFolder" || outcome.kind === "openExchange"
          ? outcome.kind
          : "other",
      );
  }

  if (review === "asking")
    return (
      <Text size="sm" role="status">
        Your signing key is ready. The console is checking your alcove.yaml
        again.
      </Text>
    );
  if (review === "unanswered")
    return (
      <>
        <Text size="sm" c="error" role="alert">
          Your signing key is ready, but the console could not check your
          alcove.yaml again.
        </Text>
        <Button variant="default" onClick={onReviewAgain}>
          Check again
        </Button>
      </>
    );
  if (turnsOn)
    return (
      <Text size="sm" role="status" className={styles.wrapAnywhere}>
        Your signing key is ready. Accepting turns signed receipts on in your
        alcove.yaml. Send your partner your fingerprint, so they can check that
        the key is yours: <span className={styles.mono}>{fingerprint}</span>
      </Text>
    );
  const notTurnedOn = failed === "other" || fingerprint !== undefined;
  return (
    <>
      {makesKeyFor !== undefined && (
        <BusyButton
          variant="default"
          busy={making}
          onClick={() => void make(makesKeyFor)}
        >
          {TURN_ON_SIGNED_RECEIPTS_LABEL}
        </BusyButton>
      )}
      {failed === "sharedFolder" && (
        <Text size="sm" c="error" role="alert">
          The console did not make a signing key: it would be in a folder your
          alcove.yaml shares with your partner, who could read it and sign as
          you. {signingFolderRemedy(onWindows)}, then open this invitation
          again.
        </Text>
      )}
      {failed === "openExchange" && (
        <Text size="sm" c="error" role="alert">
          The console did not make a signing key.{" "}
          {openExchangeSharesKeyFolder("the folder the key goes in")}, then open
          this invitation again.
        </Text>
      )}
      {notTurnedOn && (
        <Text size="sm" c="error" role="alert">
          The console could not turn signed receipts on. The command below does,
          or says why it cannot.
        </Text>
      )}
      {(notTurnedOn || makesKeyFor === undefined) && (
        <>
          <Text size="sm">
            To turn signed receipts on, run this command, then open this
            invitation again. It makes your signing key if there is none.
          </Text>
          <Box w="100%">
            <OneOffCommandLines
              command={turnOnCommand(onWindows)}
              ariaLabel="command turning on signed receipts"
            />
          </Box>
        </>
      )}
    </>
  );
}
