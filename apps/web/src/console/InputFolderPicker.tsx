import { Button, Group, Stack, Table, VisuallyHidden } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import styles from "@styles/app.module.css";

import { MountLoading, MountStateNotice, RefreshButton } from "./mountListing";

import type { JobInputsResult } from "@psi/jobClient/workInputClient";

/** What the aria-live status region announces once the listing resolves. */
function inputFolderLiveMessage(listing: JobInputsResult | "loading"): string {
  if (listing === "loading") return "";
  if (listing.kind !== "listing" || !listing.listing.readable)
    return "Your input folder could not be read.";
  const count = listing.listing.files.length;
  return count === 0
    ? "Your input folder has no input files."
    : `Loaded ${count} ${count === 1 ? "file" : "files"}.`;
}

/**
 * The verify page's choice of an input from the input folder: the files the
 * input step lists (`GET /api/jobs/inputs`), by name. The CLI reads the chosen
 * file in place; this lists names only and reads no file.
 */
export function InputFolderPicker({
  listing,
  refreshing,
  onRefresh,
  onSelect,
}: {
  listing: JobInputsResult | "loading";
  refreshing: boolean;
  onRefresh: () => void;
  onSelect: (name: string) => void;
}) {
  return (
    <Stack gap="sm" mt="sm">
      <VisuallyHidden role="status" aria-live="polite">
        {inputFolderLiveMessage(refreshing ? "loading" : listing)}
      </VisuallyHidden>
      {renderInputFolderListing(listing, refreshing, onRefresh, onSelect)}
    </Stack>
  );
}

function renderInputFolderListing(
  listing: JobInputsResult | "loading",
  refreshing: boolean,
  onRefresh: () => void,
  onSelect: (name: string) => void,
) {
  const refresh = (
    <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
  );

  if (listing === "loading")
    return <MountLoading message="Loading your input folder..." />;

  if (listing.kind !== "listing" || !listing.listing.readable)
    return (
      <MountStateNotice
        color="error"
        title="Could not read your input folder"
        action={refresh}
      >
        Check that the console is still running, that your input folder is
        there, and that the console has permission to read it, then refresh.
      </MountStateNotice>
    );

  if (listing.listing.files.length === 0)
    return (
      <MountStateNotice
        color="info"
        title="No input files in your input folder"
        action={refresh}
      >
        Place your input CSV in your input folder, then refresh.
      </MountStateNotice>
    );

  return (
    <Stack gap="sm">
      <Group justify="flex-end">{refresh}</Group>
      <Table
        highlightOnHover
        withRowBorders={false}
        aria-label="Files in your input folder"
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">Name</Table.Th>
            <Table.Th scope="col" />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {listing.listing.files.map((file) => {
            const displayName = sanitizeForDisplay(file.name);
            return (
              <Table.Tr key={file.name}>
                <Table.Td className={styles.mono}>{displayName}</Table.Td>
                <Table.Td>
                  <Button
                    size="xs"
                    variant="light"
                    aria-label={`Use ${displayName}`}
                    onClick={() => onSelect(file.name)}
                  >
                    Use
                  </Button>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
