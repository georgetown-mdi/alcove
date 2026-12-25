import { Alert, Button, FileButton } from "@mantine/core";
import { useRef } from "react";

import { alertRoleFor } from "@theme";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  loadSigningIdentityFile,
  signingIdentityFailureMessage,
} from "@psi/signingIdentityStore";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";

/** What loading a signing key file gave: the key, stored in this browser, or
 * why it was not taken. */
export type LoadedSigningKey =
  | { kind: "loaded"; identity: BrowserSigningIdentity }
  | { kind: "refused"; message: string };

/** Load a chosen signing key file into this browser's store. One over the size
 * bound is refused unread. */
export async function loadSigningKeyFile(
  file: File,
): Promise<LoadedSigningKey> {
  if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES)
    return { kind: "refused", message: OVERSIZE_IDENTITY_FILE_MESSAGE };
  try {
    const { identity } = await loadSigningIdentityFile(await file.text());
    return { kind: "loaded", identity };
  } catch (error) {
    return { kind: "refused", message: signingIdentityFailureMessage(error) };
  }
}

/** The control that chooses a signing key file to load. */
export function LoadSigningKeyButton({
  disabled,
  onFile,
}: {
  disabled: boolean;
  onFile: (file: File) => void;
}) {
  const resetFileChoice = useRef<() => void>(null);
  return (
    <FileButton
      accept="application/json,.json"
      onChange={(file) => {
        if (file === null) return;
        resetFileChoice.current?.();
        onFile(file);
      }}
      resetRef={resetFileChoice}
      disabled={disabled}
    >
      {(props) => (
        <Button variant="default" disabled={disabled} {...props}>
          Load a signing key from a file
        </Button>
      )}
    </FileButton>
  );
}

/** Why a signing key was not made or loaded. */
export function SigningKeyRefusal({ message }: { message: string }) {
  return (
    <Alert
      color="error"
      role={alertRoleFor("error")}
      title="The signing key was not added"
    >
      {message}
    </Alert>
  );
}
