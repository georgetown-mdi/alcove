import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  Button,
  Group,
  Stack,
  Table,
  Text,
  VisuallyHidden,
} from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/core";

import { TERMS_UPDATE_BROWSE_PURPOSE } from "@jobContract/mountBrowsePurpose";
import { fetchMountEntries } from "@psi/jobClient/sftpAuthoringClient";

import styles from "@styles/app.module.css";

import {
  MountLoading,
  MountStateNotice,
  NoMountedFolderNotice,
  RefreshButton,
} from "./mountListing";
import {
  TERMS_UPDATE_FILE_HINT,
  TERMS_UPDATE_FILE_LABEL,
  TERMS_UPDATE_FILE_LISTING_TEXT,
  TERMS_UPDATE_FOLDER_PHRASE,
  termsUpdateFileListingAnnouncement,
  termsUpdateFileUseLabel,
} from "./termsUpdateModel";

import type { ReactNode } from "react";
import type { SecretsEntriesResult } from "@psi/jobClient/sftpAuthoringClient";

/**
 * The review step's chooser of a terms update file: the files at the top of
 * the working folder, the one holding `alcove.yaml`, that the console offers
 * for an update ({@link TERMS_UPDATE_BROWSE_PURPOSE}), each with an action
 * that chooses it. A name browse only: the console reads no byte of a file
 * until one is chosen. A polite status region announces each listing, and
 * every listing that offers no file says what to do.
 */
export function TermsUpdateFileChooser({
  chosen,
  onChoose,
  onRefresh,
  describedBy,
  listedAgain,
}: {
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
    const result = await fetchMountEntries(
      "folder",
      [],
      fetch,
      TERMS_UPDATE_BROWSE_PURPOSE,
    );
    if (!mounted.current || id !== listingId.current) return;
    setListing(result);
  }, []);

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
          {TERMS_UPDATE_FILE_LABEL}
        </Text>
        <Text size="sm" c="dimmed" id={hintId}>
          {TERMS_UPDATE_FILE_HINT}
        </Text>
        <VisuallyHidden role="status" aria-live="polite">
          {termsUpdateFileListingAnnouncement(listing)}
        </VisuallyHidden>
        {renderListing(listing, chosen, onChoose, refresh)}
      </Stack>
    </div>
  );
}

function renderListing(
  listing: SecretsEntriesResult | "loading",
  chosen: string | undefined,
  onChoose: (name: string) => void,
  refresh: ReactNode,
) {
  if (listing === "loading")
    return <MountLoading message={TERMS_UPDATE_FILE_LISTING_TEXT.loading} />;
  if (listing.kind === "disabled")
    return (
      <NoMountedFolderNotice
        cannot={TERMS_UPDATE_FILE_LISTING_TEXT.disabled}
        action={refresh}
      />
    );
  const notice = (
    color: "info" | "error",
    text: { title: string; body: string },
  ) => (
    <MountStateNotice color={color} title={text.title} action={refresh}>
      {text.body}
    </MountStateNotice>
  );
  if (listing.kind === "error")
    return notice("error", TERMS_UPDATE_FILE_LISTING_TEXT.error);
  if (!listing.readable)
    return notice("error", TERMS_UPDATE_FILE_LISTING_TEXT.unreadable);
  if (listing.entries.length === 0)
    return notice("info", TERMS_UPDATE_FILE_LISTING_TEXT.empty);
  return (
    <Stack gap="xs">
      <Group justify="flex-end">{refresh}</Group>
      <div className={styles.tableScroll}>
        <Table
          highlightOnHover
          withRowBorders={false}
          aria-label={`Files in ${TERMS_UPDATE_FOLDER_PHRASE}`}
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
                      aria-label={termsUpdateFileUseLabel(displayName)}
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
