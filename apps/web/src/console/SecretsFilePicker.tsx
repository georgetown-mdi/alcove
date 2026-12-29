import { useCallback, useEffect, useState } from "react";

import {
  Badge,
  Button,
  Group,
  Stack,
  Table,
  Text,
  VisuallyHidden,
} from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { VERIFY_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";
import { fetchMountEntries } from "@psi/jobClient/sftpAuthoringClient";

import styles from "@styles/app.module.css";

import {
  MountLoading,
  MountStateNotice,
  NoMountedFolderNotice,
  RefreshButton,
} from "./mountListing";
import { STAGE_HEADING, useStageFocus } from "./stageFocus";
import { breadcrumbTrail, enterSubdir, fileSubPath } from "./mountNavigation";
import { useListing } from "./useListing";

import type {
  CredentialMount,
  MountBrowsePurpose,
  SecretsEntriesResult,
} from "@psi/jobClient/sftpAuthoringClient";
import type { ReactNode } from "react";

/** How each mount is named: the breadcrumb's root label, and the phrase the
 * picker's sentences use. */
const MOUNT_NAMES: Record<CredentialMount, { root: string; phrase: string }> = {
  secrets: { root: "secrets", phrase: "the secrets folder" },
  folder: { root: "your folder", phrase: "your folder" },
};

/** What the credential picker says above a browse of the working folder, which
 * it offers when the console has no separate secrets folder. */
function folderCredentialNotice(onWindows: boolean): string {
  return (
    "This console has no separate secrets folder, so choose the file from " +
    "your folder. That works, and the console warns you once the " +
    "connection is saved: Alcove writes exchange files and results into this " +
    "folder. For better isolation, " +
    (onWindows
      ? "put the file in a folder of its own, start the console again with " +
        "JOB_SECRETS_DIR set to that folder, and choose the file there."
      : "start the console with " +
        "-v <secrets folder>:/secrets:ro --env JOB_SECRETS_DIR=/secrets and " +
        "choose the file there.")
  );
}

/** What the aria-live status region announces once a listing resolves. */
function secretsLiveMessage(
  listing: SecretsEntriesResult | "loading",
  mount: CredentialMount,
): string {
  if (listing === "loading") return "";
  if (listing.kind === "disabled")
    return "This console was started without a folder.";
  if (listing.kind === "error")
    return `${capitalized(MOUNT_NAMES[mount].phrase)} could not be read.`;
  if (!listing.configured)
    return "No secrets folder is configured on this console.";
  if (!listing.readable) return "This folder could not be read.";
  if (listing.entries.length === 0) return "This folder is empty.";
  return `Loaded ${listing.entries.length} ${listing.entries.length === 1 ? "entry" : "entries"}.`;
}

/**
 * The console's secrets-mount file picker: a navigable browse of the
 * operator-mounted secrets directory ({@link fetchMountEntries}), used to point
 * an SFTP connection at a credential file, to point the signing identity at
 * the file that holds it, and to pick a file in the working folder to verify,
 * where it starts. It lists the directory's subdirectories and files,
 * descends into a `dir` entry (breadcrumb to go back), and yields the picked
 * file's subPath and mount when the operator picks a `file` -- the server
 * resolves that locator against its own mount, so no container-absolute path is
 * ever shown or sent. No file bytes are read; this is a name browse only (SSH
 * key material, password files, and the signing identity, none profiled).
 *
 * A missing secrets mount is a browse of the working folder for a caller passing
 * `folderFallback` (see that prop). For any other caller it is shown as a
 * named config gap (name `JOB_SECRETS_DIR`), not a dead end, reusing the shared
 * listing shell ({@link MountStateNotice}). The remedy differs by caller, so an
 * unconfigured mount's copy is the caller's ({@link unconfiguredNotice}). A polite status
 * region announces each resolved listing, and focus follows a navigation to the
 * new listing's heading ({@link useStageFocus}) and stays on Refresh.
 */
export function SecretsFilePicker({
  onSelect,
  unconfiguredNotice,
  folderFallback = false,
  onWindows = false,
  purpose = "credential",
}: {
  /** Commit a picked credential file's locator subPath (the directory segments
   * plus the file name) and the mount it is under. */
  onSelect: (subPath: Array<string>, mount: CredentialMount) => void;
  /** What the "no separate secrets directory" notice says, when the caller has
   * a different remedy from the credential field's typed `@`-file fallback. */
  unconfiguredNotice?: ReactNode;
  /** Browse the working folder instead when no secrets directory is mounted,
   * with {@link folderCredentialNotice} above it. */
  folderFallback?: boolean;
  /** Whether the console runs on Windows, for that notice. */
  onWindows?: boolean;
  /** What the pick is for: a credential browse is not offered the console's
   * own files, a signing identity browse is. */
  purpose?: MountBrowsePurpose;
}) {
  const [mount, setMount] = useState<CredentialMount>(
    purpose === VERIFY_BROWSE_PURPOSE ? "folder" : "secrets",
  );
  const [subPath, setSubPath] = useState<Array<string>>([]);
  const { listing, refreshing, read, readAgain } =
    useListing<SecretsEntriesResult>();

  // An unmounted secrets directory is answered at its root, so the folder is
  // browsed from its root too, by the read its mount starts.
  const fetchListing = useCallback(async () => {
    const result = await fetchMountEntries(mount, subPath, fetch, purpose);
    if (
      folderFallback &&
      mount === "secrets" &&
      result.kind === "entries" &&
      !result.configured
    ) {
      setMount("folder");
      return undefined;
    }
    return result;
  }, [folderFallback, mount, purpose, subPath]);

  useEffect(() => {
    void read(fetchListing);
  }, [read, fetchListing]);

  const stageFocus = useStageFocus(listing);

  return (
    <Stack gap="sm" mt="sm">
      <VisuallyHidden role="status" aria-live="polite">
        {secretsLiveMessage(refreshing ? "loading" : listing, mount)}
      </VisuallyHidden>
      {mount === "folder" && purpose === "credential" && (
        <Text size="sm" c="dimmed">
          {folderCredentialNotice(onWindows)}
        </Text>
      )}
      <div {...stageFocus}>
        {renderListing(listing, mount, subPath, unconfiguredNotice, purpose, {
          onEnter: (name) => setSubPath(enterSubdir(subPath, name)),
          onNavigate: (next) => setSubPath(next),
          onSelect: (name) => onSelect(fileSubPath(subPath, name), mount),
          refreshing,
          onRefresh: () => void readAgain(fetchListing),
        })}
      </div>
    </Stack>
  );
}

/** `phrase` with its first letter in upper case. */
function capitalized(phrase: string): string {
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

function renderListing(
  listing: SecretsEntriesResult | "loading",
  mount: CredentialMount,
  subPath: Array<string>,
  unconfiguredNotice: ReactNode,
  purpose: MountBrowsePurpose,
  actions: {
    onEnter: (name: string) => void;
    onNavigate: (subPath: Array<string>) => void;
    onSelect: (name: string) => void;
    refreshing: boolean;
    onRefresh: () => void;
  },
) {
  const refresh = (
    <RefreshButton
      refreshing={actions.refreshing}
      onRefresh={actions.onRefresh}
    />
  );
  const names = MOUNT_NAMES[mount];
  const verifying = purpose === VERIFY_BROWSE_PURPOSE;

  if (listing === "loading")
    return <MountLoading message={`Loading ${names.phrase}...`} />;

  if (listing.kind === "disabled")
    return (
      <NoMountedFolderNotice
        cannot={
          verifying ? "browse your folder" : "browse for a credential file"
        }
        action={refresh}
      />
    );

  if (listing.kind === "error")
    return (
      <MountStateNotice
        color="error"
        title={`Could not read ${names.phrase}`}
        action={refresh}
      >
        The console did not return a listing. Check that the job API is
        reachable, then try again.
      </MountStateNotice>
    );

  // An unset JOB_SECRETS_DIR means there is no separate secrets mount to browse.
  // It is not a dead end -- each caller has its own remedy, which is why the
  // body is theirs. A separate read-only secrets directory is recommended
  // hardening, not a requirement.
  if (!listing.configured)
    return (
      <MountStateNotice
        color="info"
        title="No separate secrets folder"
        action={refresh}
      >
        {unconfiguredNotice ?? (
          <>
            This console has no separate secrets folder to browse, so type a
            file reference below to a credential file (a password file or an SSH
            private key) in your folder. For better isolation, mount a separate
            read-only folder as JOB_SECRETS_DIR and reference the file there
            instead, then start the console again.
          </>
        )}
      </MountStateNotice>
    );

  const trail = breadcrumbTrail(names.root, subPath);
  const breadcrumb = (
    <nav aria-label={`Path in ${names.phrase}`}>
      <Group gap={4} align="center">
        {trail.map((crumb, index) => {
          const isCurrent = index === trail.length - 1;
          const label =
            index === 0 ? crumb.label : sanitizeForDisplay(crumb.label);
          return (
            <Group gap={4} key={index} align="center">
              {index > 0 && (
                <Text size="sm" c="dimmed" aria-hidden>
                  /
                </Text>
              )}
              {isCurrent ? (
                <Text size="sm" fw={600} className={styles.mono}>
                  {label}
                </Text>
              ) : (
                <Button
                  variant="subtle"
                  size="compact-sm"
                  className={styles.mono}
                  onClick={() => actions.onNavigate(crumb.subPath)}
                >
                  {label}
                </Button>
              )}
            </Group>
          );
        })}
      </Group>
    </nav>
  );

  const folder = subPath.at(-1);
  const heading = (
    <VisuallyHidden component={verifying ? "h2" : "h3"} {...STAGE_HEADING}>
      Files in{" "}
      {folder === undefined ? names.phrase : sanitizeForDisplay(folder)}
    </VisuallyHidden>
  );

  // A configured-but-unreadable subdirectory: the breadcrumb still lets the
  // operator step back out, so it is not a dead end.
  if (!listing.readable)
    return (
      <Stack gap="sm">
        {breadcrumb}
        <MountStateNotice
          color="error"
          title="Could not read this folder"
          action={refresh}
        >
          This folder in {names.phrase} could not be read. It may have been
          removed since the listing. Step back with the path above, or refresh.
        </MountStateNotice>
      </Stack>
    );

  if (listing.entries.length === 0)
    return (
      <Stack gap="sm">
        {breadcrumb}
        <MountStateNotice
          color="info"
          title="This folder is empty"
          action={refresh}
        >
          This folder has no files or subfolders. Step back with the path above
          and pick another, or place{" "}
          {verifying ? "the file" : "your credential file"} in {names.phrase}{" "}
          and refresh.
        </MountStateNotice>
      </Stack>
    );

  return (
    <Stack gap="sm">
      {heading}
      <Group justify="space-between" align="center">
        {breadcrumb}
        {refresh}
      </Group>
      <Table
        highlightOnHover
        withRowBorders={false}
        aria-label={`Entries in ${names.phrase}`}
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
            return (
              <Table.Tr key={entry.name}>
                <Table.Td className={styles.mono}>
                  {displayName}{" "}
                  {entry.kind === "dir" && (
                    <Badge size="xs" color="secondary" variant="light">
                      Folder
                    </Badge>
                  )}
                </Table.Td>
                <Table.Td>
                  {entry.kind === "dir" ? (
                    <Button
                      size="xs"
                      variant="default"
                      aria-label={`Open ${displayName}`}
                      onClick={() => actions.onEnter(entry.name)}
                    >
                      Open
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="light"
                      aria-label={`Use ${displayName}`}
                      onClick={() => actions.onSelect(entry.name)}
                    >
                      Use
                    </Button>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
