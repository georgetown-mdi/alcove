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
 * the web app's inviter both show it, and hold `open`, which that field's
 * label follows.
 *
 * Closing it CLEARS the value: a collapsed control never holds a folder the
 * operator can no longer see, and this field's blocking errors are only
 * reachable while it is open.
 */
export function SplitDirectoryField({
  value,
  error,
  open,
  fixed = false,
  classNames,
  onOpenChange,
  onChange,
}: {
  value: string;
  error: string | undefined;
  /** Whether separate folders are chosen. */
  open: boolean;
  /** A started exchange took the value: it is shown without the disclosure,
   * and nothing is shown for a single folder. */
  fixed?: boolean;
  classNames?: TextInputProps["classNames"];
  onOpenChange: (open: boolean) => void;
  onChange: (value: string) => void;
}) {
  if (fixed && value === "") return null;
  return (
    <div>
      {!fixed && (
        <Button
          variant="subtle"
          size="compact-sm"
          className={styles.wrapLabel}
          aria-expanded={open}
          onClick={() => {
            onOpenChange(!open);
            if (open) onChange("");
          }}
        >
          {open ? "Use one folder" : "Use separate folders"}
        </Button>
      )}
      <Collapse expanded={open || fixed}>
        <TextInput
          label={OWN_FOLDER_LABEL}
          description="Alcove then keeps every exchange file on the server."
          classNames={classNames}
          value={value}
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
