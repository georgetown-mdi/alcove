import { Box, Button, Text } from "@mantine/core";
import { useState } from "react";

import {
  buildImageReference,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";
import { alcoveVersion } from "@utils/clientConfig";
import { resolveSigningFingerprint } from "@psi/jobClient/signingIdentityClient";
import styles from "@styles/app.module.css";

import { TURN_ON_SIGNED_RECEIPTS_LABEL } from "../exchange/partnerSignsOfferModel";

import { IdentityCommandLines } from "./IdentityCommandLines";

import type { IdentityCommand } from "@psi/receiptsModel";

const TURN_ON_ARGS = ["config", "set", "signing.mode=certificate"];

/** `alcove config set signing.mode=certificate` over the working folder's
 * `alcove.yaml`, for the installed Alcove on Windows or from the image. */
function turnOnCommand(onWindows: boolean): IdentityCommand {
  return onWindows
    ? { installedCommand: ["alcove", ...TURN_ON_ARGS].join(" ") }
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
 */
export function KeptConfigurationSigning({
  makesKeyFor,
  fingerprint,
  onWindows,
  onKey,
}: {
  makesKeyFor: string | undefined;
  /** The fingerprint of the key a yes made. */
  fingerprint: string | undefined;
  onWindows: boolean;
  onKey: (fingerprint: string) => void;
}) {
  const [making, setMaking] = useState(false);
  const [failed, setFailed] = useState(false);

  async function make(name: string): Promise<void> {
    setMaking(true);
    setFailed(false);
    const outcome = await resolveSigningFingerprint(name);
    setMaking(false);
    if (outcome.kind === "ok" && (outcome.boundIdentity ?? name) === name)
      onKey(outcome.fingerprint);
    else setFailed(true);
  }

  if (fingerprint !== undefined)
    return (
      <Text size="sm" role="status" className={styles.wrapAnywhere}>
        Your signing key is ready. Accepting turns signed receipts on in your
        alcove.yaml. Send your partner your fingerprint, so they can check that
        the key is yours: <span className={styles.mono}>{fingerprint}</span>
      </Text>
    );
  return (
    <>
      {makesKeyFor !== undefined && (
        <Button
          variant="default"
          loading={making}
          onClick={() => void make(makesKeyFor)}
        >
          {TURN_ON_SIGNED_RECEIPTS_LABEL}
        </Button>
      )}
      {failed && (
        <Text size="sm" c="error" role="alert">
          The console could not turn signed receipts on. The command below does,
          or says why it cannot.
        </Text>
      )}
      {(failed || makesKeyFor === undefined) && (
        <>
          <Text size="sm">
            To turn signed receipts on, run this command, then open this
            invitation again. It makes your signing key if there is none.
          </Text>
          <Box w="100%">
            <IdentityCommandLines
              command={turnOnCommand(onWindows)}
              ariaLabel="command turning on signed receipts"
            />
          </Box>
        </>
      )}
    </>
  );
}
