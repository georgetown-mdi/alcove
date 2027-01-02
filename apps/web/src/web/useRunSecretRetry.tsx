import { useState } from "react";

import { PasswordInput, Stack } from "@mantine/core";

import {
  TURN_PROVIDER_TOKEN_LABEL,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";
import { SftpUsernameField } from "@components/SftpServerFields";
import { sftpUsernameError } from "@psi/sftpServerFields";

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
      /** The account the next run signs in to, as typed. It is no secret and
       * is kept, and is offered again only after a refused sign-in. */
      username: { value: string; onChange: (typed: string) => void };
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
 * secret that can be used, showing why otherwise. With `signInRefused`, the
 * username is above the sign-in, and the retry waits for one.
 */
export function useRunSecretRetry(
  secret: RunSecret | undefined,
  signInRefused: boolean,
  onTryAgain: () => void,
): { field: ReactNode; retry: () => void } {
  const [error, setError] = useState<string>();
  if (secret === undefined) return { field: null, retry: onTryAgain };
  const username =
    secret.kind === "sftp-sign-in" && signInRefused
      ? secret.username
      : undefined;
  const usernameError = username && sftpUsernameError(username.value);
  return {
    field:
      secret.kind === "sftp-sign-in" ? (
        <Stack gap="sm" mb="sm">
          {username !== undefined && (
            <SftpUsernameField
              value={username.value}
              error={usernameError}
              liveError
              onChange={username.onChange}
            />
          )}
          <SftpSignInFields
            signIn={secret.value}
            error={error}
            retry
            onChange={(signIn) => {
              secret.onChange(signIn);
              setError(undefined);
            }}
          />
        </Stack>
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
      setError(found);
      if (found === undefined && usernameError === undefined) onTryAgain();
    },
  };
}
