import { useState } from "react";

import { Box, Button, Collapse, TextInput } from "@mantine/core";

import {
  OWN_FOLDER_LABEL,
  PARTNER_FOLDER_LABEL,
  UNREADABLE_HOST_PASTE,
  readPastedSftpAddress,
} from "@psi/sftpServerFields";
import { ErrorAfterLeavingField } from "@components/ErrorAfterLeavingField";
import styles from "@styles/app.module.css";

import type { ClipboardEvent, ReactNode, Ref } from "react";
import type { PastedSftpAddress } from "@psi/sftpServerFields";

/**
 * The fields an SFTP server is described with, one component each since the
 * forms place other controls between them: the console's connection form, the
 * web app's SFTP run, and its "Save your exchange file" screen. The checks and
 * messages are `@psi/sftpServerFields`.
 */

const MONO_INPUT = { input: styles.mono };

const SERVER_ADDRESS_DESCRIPTION =
  "For example: sftp.example.org. You can paste an sftp://user@host/path " +
  "address and it will be split for you.";

const PORT_DESCRIPTION = "Optional. 22 when blank.";

/** What every field here takes. */
interface SftpServerFieldProps {
  value: string;
  error?: string | undefined;
  /** The error follows typing, so a new one waits until the field is left
   * (`useErrorAfterLeaving`) and is an alert. Any other comes from a press of
   * Save, which gives the first field in error the focus: that reads the error,
   * and an alert, here or on another field, would cut it off. */
  liveError?: boolean;
  required?: boolean;
  readOnly?: boolean;
  /** Shown in place of the field's own description, where it has one. */
  description?: ReactNode;
  onChange?: (value: string) => void;
  ref?: Ref<HTMLInputElement> | undefined;
}

/** The input every field here is drawn with. */
function SftpServerInput({
  liveError = false,
  announced = liveError,
  error,
  onChange,
  ...input
}: SftpServerFieldProps & {
  label: string;
  autoComplete: string;
  inputMode?: "numeric";
  /** The error is an alert. */
  announced?: boolean;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <ErrorAfterLeavingField
      input={TextInput}
      {...input}
      waits={liveError}
      classNames={MONO_INPUT}
      error={error}
      errorProps={announced ? { role: "alert" } : {}}
      onChange={(event) => onChange?.(event.currentTarget.value)}
    />
  );
}

/**
 * The server's address. The input does not take a pasted `sftp://` address, or
 * other pasted text with an `@`, as it stands: the form is given the fields
 * {@link readPastedSftpAddress} reads from it, and a refused paste clears the
 * field, which says why until something is entered. Any other paste is typed
 * text, and a read-only field takes none.
 */
export function SftpServerAddressField({
  value,
  error,
  liveError = false,
  readOnly = false,
  description = readOnly ? undefined : SERVER_ADDRESS_DESCRIPTION,
  onChange,
  onPastedAddress,
  ...field
}: SftpServerFieldProps & {
  onPastedAddress: (pasted: PastedSftpAddress) => void;
}) {
  const [pasteRefused, setPasteRefused] = useState(false);
  const refusedPasteShown = pasteRefused && value === "";
  return (
    <SftpServerInput
      {...field}
      label="SFTP server address"
      description={description}
      value={value}
      error={refusedPasteShown ? UNREADABLE_HOST_PASTE : error}
      liveError={liveError && !refusedPasteShown}
      announced={liveError || refusedPasteShown}
      readOnly={readOnly}
      autoComplete="off"
      onChange={(typed) => {
        setPasteRefused(false);
        onChange?.(typed);
      }}
      onPaste={(event) => {
        if (readOnly) return;
        const pasted = readPastedSftpAddress(
          event.clipboardData.getData("text"),
        );
        if (pasted === undefined) return;
        event.preventDefault();
        setPasteRefused(pasted === "refused");
        if (pasted === "refused") onChange?.("");
        else onPastedAddress(pasted);
      }}
    />
  );
}

/** The server's port. */
export function SftpPortField({
  description = PORT_DESCRIPTION,
  ...field
}: SftpServerFieldProps) {
  return (
    <SftpServerInput
      {...field}
      label="Port"
      description={description}
      inputMode="numeric"
      autoComplete="off"
    />
  );
}

/** The first folder: the one shared folder, or the partner's where the two are
 * `separate`. */
export function SftpFolderField({
  separate,
  ...field
}: SftpServerFieldProps & { separate: boolean }) {
  return (
    <SftpServerInput
      {...field}
      label={separate ? PARTNER_FOLDER_LABEL : "Folder"}
      autoComplete="off"
    />
  );
}

/** The folder this party writes to, where the two are separate. */
export function SftpOwnFolderField(field: SftpServerFieldProps) {
  return (
    <SftpServerInput {...field} label={OWN_FOLDER_LABEL} autoComplete="off" />
  );
}

/**
 * The optional field for the folder this party writes to, behind a disclosure
 * so the ordinary single-folder connection stays a one-field decision. Opening
 * it makes the folder field above the partner's. The console's SFTP form and
 * the web app's inviter both show it. Whether it is open is in the form's own
 * value, so the form's check asks for the folder while it is.
 *
 * Closing it CLEARS the value: a collapsed control never holds a folder the
 * operator can no longer see, and this field's blocking errors are only
 * reachable while it is open. A saved exchange's Connection settings show it
 * too, and fill it with the stored folder when it is opened again.
 */
export function SplitDirectoryField({
  value,
  error,
  liveError = false,
  required = false,
  fixed = false,
  onChange,
  ref,
}: {
  /** The folder typed, blank included, while separate folders are chosen;
   * undefined for one shared folder. */
  value: string | undefined;
  error: string | undefined;
  /** As every field here takes it. */
  liveError?: boolean;
  /** Marks the label as required, in a form that marks its required fields. */
  required?: boolean;
  /** A started exchange took the value: it is shown without the disclosure,
   * and nothing is shown for a single folder. */
  fixed?: boolean;
  onChange: (value: string | undefined) => void;
  /** The folder's input. */
  ref?: Ref<HTMLInputElement> | undefined;
}) {
  const open = value !== undefined;
  if (fixed && !open) return null;
  return (
    <div>
      {!fixed && (
        <Button
          variant="subtle"
          size="compact-sm"
          className={styles.wrapLabel}
          aria-expanded={open}
          onClick={() => onChange(open ? undefined : "")}
        >
          {open ? "Use one folder" : "Use separate folders"}
        </Button>
      )}
      <Collapse expanded={open}>
        <Box mt="xs">
          <SftpOwnFolderField
            description="Alcove then keeps every exchange file on the server."
            required={required}
            value={value ?? ""}
            error={error}
            liveError={liveError}
            readOnly={fixed}
            onChange={onChange}
            ref={ref}
          />
        </Box>
      </Collapse>
    </div>
  );
}

/** The account Alcove signs in with. */
export function SftpUsernameField(field: SftpServerFieldProps) {
  return (
    <SftpServerInput {...field} label="Username" autoComplete="username" />
  );
}

/** The fingerprint of the server's key, or several while it is changed. */
export function SftpServerFingerprintField(field: SftpServerFieldProps) {
  return (
    <SftpServerInput {...field} label="Server fingerprint" autoComplete="off" />
  );
}
