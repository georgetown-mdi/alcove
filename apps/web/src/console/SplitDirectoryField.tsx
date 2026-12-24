import { useState } from "react";

import { Button, Collapse, TextInput } from "@mantine/core";

import styles from "@styles/app.module.css";

import type { TextInputProps } from "@mantine/core";

/** The label of the directory field above {@link SplitDirectoryField} once an
 * outbound directory is named, which makes it the inbound half. */
export const INBOUND_DIRECTORY_LABEL = "Inbound directory";

/** That field's description then. */
export const INBOUND_DIRECTORY_DESCRIPTION =
  "The directory on the server your partner writes to and you read from.";

/**
 * The optional outbound-directory field, behind a disclosure so the ordinary
 * single-directory connection stays a one-field decision. Opening it splits the
 * remote directory into the inbound (peer-written) half above and the outbound
 * (self-written) half here. The console's SFTP form and the web app's inviter
 * both show it.
 *
 * Closing it CLEARS the value: a collapsed control never holds a directory the
 * operator can no longer see, and this field's blocking errors are only
 * reachable while it is open.
 */
export function SplitDirectoryField({
  value,
  error,
  fixed = false,
  classNames,
  onChange,
}: {
  value: string;
  error: string | undefined;
  /** A started exchange took the value: it is shown without the disclosure,
   * and nothing is shown for a single directory. */
  fixed?: boolean;
  classNames?: TextInputProps["classNames"];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(value !== "");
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
            setOpen((current) => !current);
            if (open) onChange("");
          }}
        >
          {open
            ? "Use one shared folder instead"
            : "Use separate inbound and outbound directories"}
        </Button>
      )}
      <Collapse expanded={open || fixed}>
        <TextInput
          label="Outbound directory"
          description={
            "The directory on the server you write to and your partner reads " +
            "from. It must differ from the inbound directory. Also turn on " +
            '"Keep every exchange file".'
          }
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
