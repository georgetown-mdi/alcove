import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  Button,
  Group,
  Stack,
  Table,
  Text,
  VisuallyHidden,
} from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { fetchMountEntries } from "@psi/jobClient/sftpAuthoringClient";

import styles from "@styles/app.module.css";

import {
  MountLoading,
  MountStateNotice,
  NoMountedFolderNotice,
  RefreshButton,
} from "./mountListing";
import {
  workingFolderFileListingAnnouncement,
  workingFolderFileUseLabel,
} from "./workingFolderFileChooserModel";

import type {
  INVITATION_BROWSE_PURPOSE,
  TERMS_UPDATE_BROWSE_PURPOSE,
} from "@alcove/console-job-api/mountBrowsePurpose";
import type { ReactNode } from "react";
import type { SecretsEntriesResult } from "@psi/jobClient/sftpAuthoringClient";
import type { WorkingFolderFileChooserText } from "./workingFolderFileChooserModel";

/**
 * A chooser of a file the partner sent: the files at the top of the working
 * folder that the console offers for `purpose`, each with an action that
 * chooses it. A name browse only: the console reads no byte of a file until
 * one is chosen. A polite status region announces each listing, and every
 * listing that offers no file says what to do.
 */
export function WorkingFolderFileChooser({
  purpose,
  text,
  chosen,
  onChoose,
  onRefresh,
  describedBy,
  listedAgain,
}: {
  purpose:
    typeof TERMS_UPDATE_BROWSE_PURPOSE | typeof INVITATION_BROWSE_PURPOSE;
  text: WorkingFolderFileChooserText;
  /** The name of the file chosen, if any. */
  chosen: string | undefined;
  onChoose: (name: string) => void;
  /** Called when the operator refreshes the list. */
  onRefresh?: () => void;
  /** The id of the text that describes the intake this chooser is part of. */
  describedBy?: string;
  /** A count whose change lists the folder again, as after an update was
   * written to it. */
  listedAgain?: number;
}) {
  const labelId = useId();
  const hintId = useId();
  const [listing, setListing] = useState<SecretsEntriesResult | "loading">(
    "loading",
  );
  const listingId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const id = ++listingId.current;
    setListing("loading");
    const result = await fetchMountEntries("folder", [], fetch, purpose);
    if (!mounted.current || id !== listingId.current) return;
    setListing(result);
  }, [purpose]);

  useEffect(() => {
    void load();
  }, [load, listedAgain]);

  const refresh = (
    <RefreshButton
      onRefresh={() => {
        onRefresh?.();
        void load();
      }}
    />
  );

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={
        describedBy === undefined ? hintId : `${describedBy} ${hintId}`
      }
    >
      <Stack gap="xs">
        <Text size="sm" fw={600} id={labelId}>
          {text.label}
        </Text>
        <Text size="sm" c="dimmed" id={hintId}>
          {text.hint}
        </Text>
        <VisuallyHidden role="status" aria-live="polite">
          {workingFolderFileListingAnnouncement(listing, text)}
        </VisuallyHidden>
        {renderListing(listing, text, chosen, onChoose, refresh)}
      </Stack>
    </div>
  );
}

function renderListing(
  listing: SecretsEntriesResult | "loading",
  text: WorkingFolderFileChooserText,
  chosen: string | undefined,
  onChoose: (name: string) => void,
  refresh: ReactNode,
) {
  if (listing === "loading")
    return <MountLoading message={text.listing.loading} />;
  if (listing.kind === "disabled")
    return (
      <NoMountedFolderNotice cannot={text.listing.disabled} action={refresh} />
    );
  const notice = (
    color: "info" | "error",
    shown: { title: string; body: string },
  ) => (
    <MountStateNotice color={color} title={shown.title} action={refresh}>
      {shown.body}
    </MountStateNotice>
  );
  if (listing.kind === "error") return notice("error", text.listing.error);
  if (!listing.readable) return notice("error", text.listing.unreadable);
  if (listing.entries.length === 0) return notice("info", text.listing.empty);
  return (
    <Stack gap="xs">
      <Group justify="flex-end">{refresh}</Group>
      <div className={styles.tableScroll}>
        <Table
          highlightOnHover
          withRowBorders={false}
          aria-label={`Files in ${text.folderPhrase}`}
        >
          <Table.Thead>
            <Table.Tr>
              <Table.Th scope="col">Name</Table.Th>
              <Table.Th scope="col" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {listing.entries.map((entry) => {
              const displayName = sanitizeForDisplay(entry.name);
              const isChosen = entry.name === chosen;
              return (
                <Table.Tr key={entry.name}>
                  <Table.Td className={styles.mono}>{displayName}</Table.Td>
                  <Table.Td>
                    <Button
                      size="xs"
                      variant={isChosen ? "filled" : "light"}
                      aria-pressed={isChosen}
                      aria-label={workingFolderFileUseLabel(displayName)}
                      onClick={() => onChoose(entry.name)}
                    >
                      {isChosen ? "Chosen" : "Use"}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </div>
    </Stack>
  );
}
