import { useEffect, useRef } from "react";

import { Button, Group, Stack, Text } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  PICKED_IDENTITY_CREATE_COMMAND,
  SIGNING_IDENTITY_LOCATION_HEADING,
  identityLocationLabel,
  signingFolderKeyPlace,
  signingKeyFolderShown,
} from "@psi/receiptsModel";
import { SIGNING_FOLDER_MOUNT_POINT } from "@alcove/printed-run-commands/containerMountPoints";
import { SIGNING_IDENTITY_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";

import styles from "@styles/app.module.css";

import {
  IN_PLACE_IDENTITY_FILE_NOTICE,
  USE_FILE_IDENTITY_LABEL,
} from "./mountedConfiguration";
import { SecretsFilePicker } from "./SecretsFilePicker";
import { WorkingFolderCommandLines } from "./WorkingFolderCommandLines";

import type { InPlaceSigningIdentity } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobSigningIdentityLocation } from "@alcove/console-job-api/intentSchemas";
import type { SigningKeyInUse } from "@psi/receiptsModel";

/**
 * Where this party's signing identity is kept, as an authoring control: the
 * console's default place, the file an opened `alcove.yaml` names, or a file
 * the operator picks by browsing the secrets mount. It composes the `signing.identity_file` of the configuration a
 * graduated command-line run loads unchanged.
 *
 * The value is a LOCATOR -- the mount id and the path segments -- never a path:
 * the server resolves it against its own `JOB_SECRETS_DIR`, so no
 * container-absolute path is shown here or sent from here. The default is
 * described in the operator's own words rather than spelled as a path, for the
 * same reason, except where it is in the signing folder: that is a folder of
 * the operator's own machine, or the fixed one they mount, shown as its path.
 *
 * A picked location is one the console READS. It creates the identity only at
 * its default location, which is why the operator's own folder may be mounted
 * read-only and why nothing there is reported rather than minted.
 */
export function SigningIdentityLocationField({
  signingKey,
  fileIdentity,
  fileLocation,
  pickerOpen,
  onPickerOpen,
  onPickerClose,
  onChange,
}: {
  signingKey: SigningKeyInUse;
  /** The identity file an opened configuration run in place signs with, as
   * the file spells it, where that is not `location`: shown as the one in use
   * in its place. */
  fileIdentity?: string;
  /** That file's own location, where the console can sign with it. */
  fileLocation?: InPlaceSigningIdentity["consoleLocation"];
  pickerOpen: boolean;
  onPickerOpen: () => void;
  onPickerClose: () => void;
  /** Commit a picked location, or the default when it is undefined. */
  onChange: (location: JobSigningIdentityLocation | undefined) => void;
}) {
  const { location, account, onWindows } = signingKey;
  // Opening the picker leaves focus on the trigger, which then unmounts; move it
  // into the revealed picker. SecretsFilePicker skips focus on its own mount by
  // design, so the open action is what moves focus here.
  const pickerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pickerOpen) pickerRef.current?.focus();
  }, [pickerOpen]);

  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        {SIGNING_IDENTITY_LOCATION_HEADING}
      </Text>
      <Text size="xs" c="dimmed" className={styles.wrapLongText}>
        {account === undefined
          ? onWindows
            ? "By default the console uses the one in your working folder. To use another, pick a file in your secrets folder."
            : `By default the console creates it in your working folder, or in the folder mounted at ${SIGNING_FOLDER_MOUNT_POINT} where there is one. You can also pick a file in your secrets folder.`
          : `By default the console keeps it as ${signingFolderKeyPlace(account)}. To keep it somewhere else, pick a file in your secrets folder.`}{" "}
        Either way the configuration you take to the command line names the same
        file.
      </Text>

      <Group gap="xs" align="center" className={styles.wrapLongText}>
        <Text size="sm">In use:</Text>
        <span className={styles.mono} data-testid="signing-identity-location">
          {fileIdentity !== undefined
            ? sanitizeForDisplay(fileIdentity)
            : identityLocationLabel(location, account)}
        </span>
        {location !== undefined && (
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={() => onChange(undefined)}
          >
            {account === undefined ? "Use your folder" : "Use the default"}
          </Button>
        )}
      </Group>
      {fileIdentity !== undefined && (
        <Text size="sm" c="error">
          {IN_PLACE_IDENTITY_FILE_NOTICE}
        </Text>
      )}
      {fileLocation !== undefined && (
        <Button
          size="xs"
          variant="default"
          style={{ alignSelf: "flex-start" }}
          onClick={() =>
            onChange(fileLocation.mount === "folder" ? undefined : fileLocation)
          }
        >
          {USE_FILE_IDENTITY_LABEL}
        </Button>
      )}

      {pickerOpen ? (
        <div ref={pickerRef} tabIndex={-1} style={{ outline: "none" }}>
          <Stack gap="xs">
            <SecretsFilePicker
              purpose={SIGNING_IDENTITY_BROWSE_PURPOSE}
              unconfiguredNotice={
                <>
                  This console has no separate secrets folder to browse, so your
                  signing key stays in{" "}
                  {account === undefined
                    ? "your folder"
                    : signingKeyFolderShown(account.folder)}
                  . To keep it somewhere else,{" "}
                  {onWindows
                    ? "make a separate folder"
                    : "mount a separate folder as JOB_SECRETS_DIR"}
                  , create your signing key file there with the command below
                  for your system, with NAME your name and FILE the file&apos;s
                  name, and start the console again
                  {onWindows ? " with JOB_SECRETS_DIR set to that folder" : ""}.
                  <WorkingFolderCommandLines
                    command={PICKED_IDENTITY_CREATE_COMMAND}
                    ariaLabel="command creating your signing key"
                  />
                </>
              }
              onSelect={(subPath) => {
                onChange({ mount: "secrets", subPath });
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
          className={styles.wrapLabel}
          style={{ alignSelf: "flex-start" }}
          onClick={onPickerOpen}
        >
          {location === undefined
            ? "Choose a file from the secrets folder"
            : "Choose a different file"}
        </Button>
      )}
    </Stack>
  );
}
