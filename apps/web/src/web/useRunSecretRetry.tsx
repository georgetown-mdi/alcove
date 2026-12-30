import { useState } from "react";

import { Box, PasswordInput } from "@mantine/core";

import {
  TURN_PROVIDER_TOKEN_LABEL,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";

import { sftpSignInError } from "@exchange/sftpSignIn";

import { SftpSignInFields } from "./SftpSignInFields";

import type { ReactNode } from "react";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** Why a retry asks for the TURN key's API token again. */
export const RETRY_TURN_TOKEN_DESCRIPTION =
  "Alcove does not keep it after a run fails. Enter it again for the next run.";

/** What a run in this browser signs in with, dropped when the run fails and
 * given again beside the alert's retry. */
export type RunSecret =
  | {
      kind: "sftp-sign-in";
      value: SftpSignIn;
      onChange: (value: SftpSignIn) => void;
    }
  | {
      kind: "turn-token";
      value: string;
      onChange: (value: string) => void;
    };

/** Why `secret` cannot be used yet, if it cannot. */
function secretProblem(secret: RunSecret): string | undefined {
  return secret.kind === "sftp-sign-in"
    ? sftpSignInError(secret.value)
    : turnProviderTokenProblem(secret.value);
}

/**
 * The field that takes `secret` again beside a retry, none where `secret` is
 * undefined, and `retry`, which runs `onTryAgain` only once the field holds a
 * secret that can be used, showing why otherwise.
 */
export function useRunSecretRetry(
  secret: RunSecret | undefined,
  onTryAgain: () => void,
): { field: ReactNode; retry: () => void } {
  const [error, setError] = useState<string>();
  if (secret === undefined) return { field: null, retry: onTryAgain };
  return {
    field:
      secret.kind === "sftp-sign-in" ? (
        <Box mb="sm">
          <SftpSignInFields
            signIn={secret.value}
            error={error}
            retry
            onChange={(signIn) => {
              secret.onChange(signIn);
              setError(undefined);
            }}
          />
        </Box>
      ) : (
        <PasswordInput
          label={TURN_PROVIDER_TOKEN_LABEL}
          description={RETRY_TURN_TOKEN_DESCRIPTION}
          value={secret.value}
          error={error}
          errorProps={{ role: "alert" }}
          autoComplete="new-password"
          visibilityToggleFocusable
          mb="sm"
          onChange={(event) => {
            secret.onChange(event.currentTarget.value);
            setError(undefined);
          }}
        />
      ),
    retry: () => {
      const found = secretProblem(secret);
      if (found === undefined) onTryAgain();
      else setError(found);
    },
  };
}
