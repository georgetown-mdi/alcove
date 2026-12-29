import { useEffect, useId, useState } from "react";

import {
  Button,
  Collapse,
  Divider,
  Group,
  PasswordInput,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { pastedCredentialEndsWithContainer } from "@psi/jobClient/sftpAuthoringClient";

import { BusyButton } from "@components/BusyButton";
import { FieldError } from "@components/FieldError";
import { StatusRegion } from "@components/StatusRegion";
import styles from "@styles/app.module.css";

import { SecretsFilePicker } from "./SecretsFilePicker";
import { usePickerFocus } from "./stageFocus";

import type { SftpCredentialSource } from "./sftpConnectionForm";

/** Shown where a value is pasted on a console whose container takes the
 * credential's file with it. */
const PASTE_ENDS_WITH_CONTAINER_WARNING =
  "This console loses a pasted secret when its container is removed, so for " +
  "an exchange you will run again, choose a credential file in a mounted " +
  "folder instead.";

/** What the file reference takes. A container's console sees only the folders
 * mounted in it, while a console on Windows sees the operator's own paths. */
function fileReferenceDescription(onWindows: boolean): string {
  return (
    "For a file you cannot choose above. Type an @ and the file's absolute " +
    (onWindows
      ? "path, such as @C:\\Secrets\\my-file.txt."
      : "path inside the console's container, such as @/secrets/my-file.txt " +
        "for a secrets folder mounted at /secrets. A path on your computer is " +
        "not found.")
  );
}

/**
 * Where an SFTP credential comes from: the picked file (or the secrets
 * picker), the typed `@path` alternative, and the de-emphasized paste
 * fallback. The SFTP authoring form takes the password or private key and the
 * key's passphrase through it, and so does the credential an opened
 * configuration's run asks for.
 */
export function CredentialSourceField({
  source,
  error,
  errorTakesFocus = false,
  onWindows,
  pickerOpen,
  onPickerOpen,
  onPickerClose,
  onChange,
}: {
  source: SftpCredentialSource | undefined;
  error: string | undefined;
  /** The form gives its first error the focus, which reads it, so none is an
   * alert that would cut that off. */
  errorTakesFocus?: boolean;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  pickerOpen: boolean;
  onPickerOpen: () => void;
  onPickerClose: () => void;
  onChange: (source: SftpCredentialSource | undefined) => void;
}) {
  const typedRef = source?.kind === "path" ? source.ref : "";
  const picked = source?.kind === "mount" ? source.subPath : undefined;
  const pickedFrom = source?.kind === "mount" ? source.mount : undefined;
  const pastedValue = source?.kind === "raw" ? source.value : "";
  // The error renders on the control of the active source: the paste field once
  // it holds a raw value (an opened-but-empty one included), the file-reference
  // field where no file is picked. A picked file and a collapsed paste have no
  // control on screen to hold it, so it then renders on its own.
  const pasteActive = source?.kind === "raw";
  const errorProps = errorTakesFocus ? {} : { role: "alert" };
  const errorId = useId();

  // The paste fallback stays collapsed unless the operator is already using it, so
  // the file-reference path is visually primary. Password auth discloses the
  // password in full to a redirected host, so references stay encouraged.
  const [pasteOpen, setPasteOpen] = useState(source?.kind === "raw");

  const errorOnReference = picked === undefined && !pasteActive;
  const errorOnPaste = pasteActive && pasteOpen;
  const errorAlone = error !== undefined && !errorOnReference && !errorOnPaste;
  // An error on its own cannot be tabbed to, so the button that changes the
  // chosen value is described by it.
  const describedByError = errorAlone ? errorId : undefined;

  const [endsWithContainer, setEndsWithContainer] = useState(false);
  useEffect(() => {
    if (!pasteOpen) return;
    let current = true;
    void pastedCredentialEndsWithContainer().then((ends) => {
      if (current) setEndsWithContainer(ends);
    });
    return () => {
      current = false;
    };
  }, [pasteOpen]);

  // Opening the paste fallback with nothing else chosen makes it the active source
  // (an empty raw value), so an empty Save shows the paste-specific message on
  // the paste field. Collapsing an empty paste clears it, so a hidden control never
  // holds an armed value or a stranded error.
  const togglePaste = (): void => {
    const opening = !pasteOpen;
    setPasteOpen(opening);
    if (opening) {
      if (source === undefined) onChange({ kind: "raw", value: "" });
    } else if (source?.kind === "raw" && source.value === "") {
      onChange(undefined);
    }
  };

  const { pickerRef, triggerRef } = usePickerFocus(pickerOpen);

  return (
    <Stack gap="xs">
      <div>
        <Text size="sm" fw={500}>
          Credential file{" "}
          <Text span size="sm" c="dimmed" fw={400}>
            (a file reference - only its location is used, the file itself is
            never uploaded)
          </Text>
        </Text>
        <Group gap="xs" align="center">
          <StatusRegion>
            {picked !== undefined && (
              <Text size="sm" className={styles.wrapLongText}>
                Selected:{" "}
                <span className={styles.mono}>
                  {pickedFrom === "folder" ? "your folder" : "secrets"} /{" "}
                  {picked
                    .map((segment) => sanitizeForDisplay(segment))
                    .join(" / ")}
                </span>
              </Text>
            )}
          </StatusRegion>
          {picked !== undefined && (
            <BusyButton
              size="compact-xs"
              variant="subtle"
              color="error"
              onClick={() => onChange(undefined)}
            >
              Clear
            </BusyButton>
          )}
        </Group>
      </div>

      {pickerOpen ? (
        <div ref={pickerRef}>
          <Stack gap="xs">
            <SecretsFilePicker
              folderFallback
              onWindows={onWindows}
              onSelect={(subPath, mount) => {
                onChange({ kind: "mount", mount, subPath });
                onPickerClose();
              }}
            />
            <Button
              size="xs"
              variant="default"
              style={{ alignSelf: "flex-start" }}
              onClick={onPickerClose}
            >
              Cancel browsing
            </Button>
          </Stack>
        </div>
      ) : (
        <Button
          size="xs"
          variant="light"
          style={{ alignSelf: "flex-start" }}
          ref={triggerRef}
          onClick={onPickerOpen}
          aria-describedby={picked !== undefined ? describedByError : undefined}
        >
          {picked !== undefined
            ? "Choose a different file"
            : "Choose credential file"}
        </Button>
      )}

      <Divider label="or" labelPosition="center" />

      <TextInput
        label="File reference"
        description={fileReferenceDescription(onWindows)}
        classNames={{ input: styles.mono }}
        value={typedRef}
        error={errorOnReference ? error : undefined}
        errorProps={errorProps}
        onChange={(event) => {
          const ref = event.currentTarget.value;
          onChange(ref === "" ? undefined : { kind: "path", ref });
        }}
      />

      <div>
        <Group gap="xs" align="center">
          <Button
            variant="subtle"
            size="compact-sm"
            className={styles.wrapLabel}
            onClick={togglePaste}
            aria-expanded={pasteOpen}
            aria-describedby={
              !pasteOpen && pastedValue !== "" ? describedByError : undefined
            }
          >
            {pasteOpen
              ? "Hide paste-the-value fallback"
              : pastedValue !== ""
                ? "Edit pasted value"
                : "Or paste the value instead"}
          </Button>
          {!pasteOpen && pastedValue !== "" && (
            <>
              <Text size="sm" c="dimmed">
                A pasted value is set.
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                color="error"
                onClick={() => onChange(undefined)}
              >
                Clear
              </Button>
            </>
          )}
        </Group>
        <Collapse expanded={pasteOpen}>
          {endsWithContainer && (
            <Text size="sm" mt="xs" role="status">
              {PASTE_ENDS_WITH_CONTAINER_WARNING}
            </Text>
          )}
          <PasswordInput
            label="Paste value"
            description="Discouraged. A pasted secret is written to a file on this console, which keeps it for as long as alcove.yaml names it. Prefer a file reference above."
            classNames={{ input: styles.mono }}
            // Not current-password: the value is the remote server's password,
            // a private key or its passphrase, never one the browser saved for
            // this console.
            autoComplete="new-password"
            value={pastedValue}
            error={errorOnPaste ? error : undefined}
            errorProps={errorProps}
            onChange={(event) =>
              onChange({ kind: "raw", value: event.currentTarget.value })
            }
            mt="xs"
          />
        </Collapse>
      </div>
      {errorAlone && (
        <Text
          component={FieldError}
          id={errorId}
          size="sm"
          c="error"
          {...(errorTakesFocus
            ? { role: "group", "aria-labelledby": errorId }
            : { role: "alert" })}
          tabIndex={-1}
          data-field-error
        >
          {error}
        </Text>
      )}
    </Stack>
  );
}
