import { Button, Collapse, TextInput } from "@mantine/core";

import {
  OWN_FOLDER_LABEL,
  PARTNER_FOLDER_LABEL,
} from "@recurring/managedDetailModel";
import styles from "@styles/app.module.css";

import type { TextInputProps } from "@mantine/core";

/** The label of the folder field above {@link SplitDirectoryField}: the one
 * shared folder, or the partner's once separate folders are chosen. */
export function firstFolderLabel(separate: boolean): string {
  return separate ? PARTNER_FOLDER_LABEL : "Folder";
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
 * reachable while it is open.
 */
export function SplitDirectoryField({
  value,
  error,
  required = false,
  fixed = false,
  description = "Alcove then keeps every exchange file on the server.",
  classNames,
  onChange,
}: {
  /** The folder typed, blank included, while separate folders are chosen;
   * undefined for one shared folder. */
  value: string | undefined;
  error: string | undefined;
  /** Marks the label as required, in a form that marks its required fields. */
  required?: boolean;
  /** A started exchange took the value: it is shown without the disclosure,
   * and nothing is shown for a single folder. */
  fixed?: boolean;
  /** What the field says of keeping exchange files, in a form where choosing
   * separate folders does not itself turn that on. */
  description?: string;
  classNames?: TextInputProps["classNames"];
  onChange: (value: string | undefined) => void;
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
        <TextInput
          label={OWN_FOLDER_LABEL}
          description={description}
          classNames={classNames}
          required={required}
          value={value ?? ""}
          error={error}
          errorProps={{ role: "alert" }}
          readOnly={fixed}
          autoComplete="off"
          onChange={(event) => onChange(event.currentTarget.value)}
          mt="xs"
        />
      </Collapse>
    </div>
  );
}
