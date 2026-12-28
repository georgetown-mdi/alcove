import { useState } from "react";

import { PasswordInput } from "@mantine/core";

import {
  TURN_PROVIDER_TOKEN_LABEL,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";

import { runPasswordError } from "@exchange/hostedSftpConnection";

import type { ReactNode } from "react";

/** The label of the password field beside a browser SFTP run's retry. */
export const RETRY_PASSWORD_LABEL = "SFTP password";

/** Why the retry asks for the secret again. */
export const RETRY_SECRET_DESCRIPTION =
  "Alcove does not keep it after a run fails. Enter it again for the next run.";

/** A secret typed for one run in this browser, dropped when the run fails and
 * typed again beside the alert's retry. */
export interface RunSecret {
  kind: "sftp-password" | "turn-token";
  value: string;
  onChange: (value: string) => void;
}

const RUN_SECRETS: Readonly<
  Record<
    RunSecret["kind"],
    { label: string; problem: (value: string) => string | undefined }
  >
> = {
  "sftp-password": { label: RETRY_PASSWORD_LABEL, problem: runPasswordError },
  "turn-token": {
    label: TURN_PROVIDER_TOKEN_LABEL,
    problem: turnProviderTokenProblem,
  },
};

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
  const { label, problem } = RUN_SECRETS[secret.kind];
  return {
    field: (
      <PasswordInput
        label={label}
        description={RETRY_SECRET_DESCRIPTION}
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
      const found = problem(secret.value);
      if (found === undefined) onTryAgain();
      else setError(found);
    },
  };
}
