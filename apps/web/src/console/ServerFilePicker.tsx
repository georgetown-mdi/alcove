import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  Badge,
  Button,
  Group,
  Loader,
  Stack,
  Table,
  Text,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  SPREADSHEET_OR_ZIP_FILE_FINDING,
  SPREADSHEET_OR_ZIP_FILE_STEP,
} from "@alcove/csv/spreadsheetFile";
import { formatCount } from "@alcove/failure-causes/formatCount";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  fetchJobInputFirstRows,
  fetchJobInputProfile,
  fetchJobInputs,
} from "@psi/jobClient/workInputClient";

import { FirstRows } from "@components/FirstRows";
import { SpokenAlert } from "@components/SpokenAlert";

import { byteSizeLabel, dateTimeLabel } from "@psi/formatting";

import styles from "@styles/app.module.css";

import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";

import {
  MountLoading,
  MountStateNotice,
  NoMountedFolderNotice,
  RefreshButton,
} from "./mountListing";
import {
  OUTSIDE_STAGE_FOCUS,
  STAGE_HEADING,
  useStageFocus,
} from "./stageFocus";
import { useListing } from "./useListing";

import type {
  JobInputProfileResult,
  JobInputProfileUnavailableReason,
  JobInputsResult,
  ProfiledJobInput,
  WorkInputReference,
} from "@psi/jobClient/workInputClient";
import type { CsvDelimiterResolution } from "@components/csvDelimiterChoice";
import type { JobInputListing } from "@alcove/console-job-api/workInputResponses";
import type { ReactNode } from "react";

/** The picker's per-reason copy for a profile that could not be read: a title and a
 * body, so each distinct failure names what to fix instead of one generic "removed or
 * replaced". */
const PROFILE_UNAVAILABLE_COPY: Record<
  JobInputProfileUnavailableReason,
  { title: string; body: string }
> = {
  not_found: {
    title: "This file is no longer in the folder",
    body: "It may have been removed or replaced since the listing. Refresh the file list and try another.",
  },
  too_large: {
    title: "This file is too large to read",
    body: "It has a header, field, or line beyond the size this can read. Check that it is a normal CSV, then try another.",
  },
  spreadsheet: {
    title: SPREADSHEET_OR_ZIP_FILE_FINDING,
    body: SPREADSHEET_OR_ZIP_FILE_STEP,
  },
  not_a_csv: {
    title: "This does not look like a CSV",
    body: "It has no columns to read - it may be empty or may not be a CSV. Choose a CSV file with a header row.",
  },
  parse_failed: {
    title: "Could not read this file as a CSV",
    body: "The console could not parse it. Check that it is a valid CSV, then try another.",
  },
  unknown: {
    title: "Could not read this file",
    body: "The console could not read this file. Refresh the file list and try again.",
  },
};

/** The listing settle copy for the aria-live status region. A failure's notice
 * speaks for itself, here and for the profile. */
function listingLiveMessage(listing: JobInputsResult | "loading"): string {
  if (listing === "loading") return "";
  if (listing.kind === "disabled")
    return "This console was started without a folder.";
  if (listing.kind === "error") return "";
  const { files, configured, readable } = listing.listing;
  const folder = listedFolderName(listing.listing);
  if (!configured) return "No input folder is configured on this console.";
  if (!readable) return "";
  if (files.length === 0) return `No usable files in ${folder}.`;
  return `Loaded ${files.length} ${files.length === 1 ? "file" : "files"} from ${folder}.`;
}

/** What the console calls the folder a listing is of: the input folder where
 * one is mounted apart from the working folder, otherwise "your folder", the
 * console's name for the working folder. */
function listedFolderName(listing: JobInputListing): string {
  return listing.separateFromWorkingFolder === true
    ? "your input folder"
    : "your folder";
}

/** The profile settle copy for the aria-live status region. */
function profileLiveMessage(
  profile: JobInputProfileResult | "loading" | undefined,
): string {
  return profile === "loading" ? "Reading the file on the console." : "";
}

/**
 * The console's server-file intake: a picker over the operator-mounted
 * work-input directory ({@link fetchJobInputs}). It lists name/size/modified rows
 * with a refresh control. Selecting a row fetches the streaming profile
 * ({@link fetchJobInputProfile}), with an explicit loading state, since a pass over
 * a CLI-scale file takes seconds, and commits it: the file's columns, row count,
 * size, modified time, and the first rows on request then stand in place of the
 * list, which "Choose another file" shows again. The file held before stays the
 * committed one until another has been read; a file that cannot be read drops
 * it ({@link onInvalidate}).
 *
 * Focus moves to the heading of each stage the operator's own press shows
 * ({@link useStageFocus}) and stays on Refresh while it reads the folder again
 * ({@link useListing}), and a polite status region announces every
 * listing/profile update. The mounted directory is the operator's own trusted
 * data, so the file is read in place with no drift or freshness re-check.
 *
 * The profile is read by the operator's own field-delimiter choice, so the columns
 * shown here are the columns the run reads. Changing that choice voids a
 * committed file ({@link onInvalidate}) and reads the file on screen again -- the
 * selection, or the committed file while the listing is showing. A choice the rule
 * refuses profiles and commits nothing, so the row actions close and the file on
 * screen stays there; the change that resolves the choice reads it again.
 */
export function ServerFilePicker({
  committed,
  delimiter,
  delimiterControl,
  refreshKey,
  onUse,
  onInvalidate,
  onReading,
}: {
  /** A value the parent changes when it has put files in the folder itself,
   * so the listing is read again. */
  refreshKey?: number;
  /** The file currently committed to the console, whose details are shown and
   * whose row is marked. */
  committed: ProfiledJobInput | undefined;
  /** How the operator's own file separates its fields, as the surface's control
   * resolved it. Omitted where the surface offers no control, which reads commas;
   * a refused choice selects no file, as the hosted build's dropzone closes. */
  delimiter?: CsvDelimiterResolution;
  /** The control for {@link delimiter}, given whether a file is selected or
   * committed: under the list, or between a file's details and its buttons.
   * Omitted where the surface shows its own. */
  delimiterControl?: (fileChosen: boolean) => ReactNode;
  /** Commit the selected file, once read, in place of the one committed
   * before. */
  onUse: (profile: ProfiledJobInput) => void;
  /** The committed file's columns were read by a delimiter that no longer applies,
   * or the file selected after it cannot be read (`failed`): the parent drops the
   * commit, and keeps what was authored over it for the next read of that file. */
  onInvalidate?: (failed: boolean) => void;
  /** Whether a selected file is being read, while which the parent holds its own
   * Continue: the committed file is not the one selected last. */
  onReading?: (reading: boolean) => void;
}) {
  const { listing, refreshing, readAgain } = useListing<JobInputsResult>();
  const [selectedName, setSelectedName] = useState<string>();
  const [profile, setProfile] = useState<JobInputProfileResult | "loading">();
  // The file last committed, until the next press.
  const [chosen, setChosen] = useState<string>();
  // Whether "Choose another file" shows the list over a committed file.
  const [browsing, setBrowsing] = useState(false);
  const csvDelimiter =
    delimiter === undefined || !delimiter.ok ? undefined : delimiter.delimiter;
  const delimiterRefused = delimiter !== undefined && !delimiter.ok;

  // A monotonic id per profile fetch so a superseded resolution (a second row
  // picked mid-profile) falls on the floor instead of clobbering the current
  // state. `mounted` additionally drops a resolution that lands after unmount, so
  // no state update races the teardown.
  const profileId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A read that ends answers the parent as it is by then: its name field stays
  // editable meanwhile.
  const answers = useRef({ onUse, onInvalidate, delimiterRefused });
  useLayoutEffect(() => {
    answers.current = { onUse, onInvalidate, delimiterRefused };
  });

  const loadListing = useCallback(() => {
    setChosen(undefined);
    return readAgain(fetchJobInputs);
  }, [readAgain]);

  useEffect(() => {
    void loadListing();
  }, [loadListing, refreshKey]);

  const selectFile = useCallback(
    async (name: string) => {
      const id = ++profileId.current;
      setChosen(undefined);
      setSelectedName(name);
      setProfile("loading");
      const result = await fetchJobInputProfile(name, csvDelimiter);
      if (!mounted.current || id !== profileId.current) return;
      if (result.kind !== "profile") {
        setProfile(result);
        answers.current.onInvalidate?.(true);
        return;
      }
      if (answers.current.delimiterRefused) {
        setProfile(result);
        return;
      }
      answers.current.onUse(result.profile);
      setSelectedName(undefined);
      setProfile(undefined);
      setChosen(result.profile.name);
      setBrowsing(false);
    },
    [csvDelimiter],
  );

  // The columns on screen were read by the delimiter in effect when the file was
  // selected, so a later change leaves them stale: read the file the operator
  // is looking at again -- the selection, or the committed file while the listing
  // is showing. A commit made under the previous delimiter goes with them: its
  // columns are this party's linkage terms, and the run reads the file by the new
  // choice.
  const displayedName = selectedName ?? committed?.name;
  const committedName = committed?.name;
  const profiledBy = useRef(csvDelimiter);
  useEffect(() => {
    if (profiledBy.current === csvDelimiter) return;
    profiledBy.current = csvDelimiter;
    // A refused choice profiles nothing, so the commit stands while the parent's
    // own gate is closed on the refusal and is voided when the choice resolves.
    if (csvDelimiter === undefined) return;
    if (committedName !== undefined) onInvalidate?.(false);
    if (displayedName === undefined) return;
    void selectFile(displayedName);
  }, [csvDelimiter, committedName, displayedName, onInvalidate, selectFile]);

  function cancelSelection() {
    profileId.current += 1;
    setSelectedName(undefined);
    setProfile(undefined);
  }

  function chooseAnother() {
    cancelSelection();
    setChosen(undefined);
    setBrowsing(true);
  }

  const reading = profile === "loading";
  useEffect(() => {
    onReading?.(reading);
    return () => onReading?.(false);
  }, [reading, onReading]);

  // The file whose details are shown: the one committed, or one read while the
  // delimiter choice was being changed, which nothing commits.
  const shownFile =
    selectedName === undefined
      ? browsing
        ? undefined
        : committed
      : profile !== "loading" && profile?.kind === "profile"
        ? profile.profile
        : undefined;

  const stageFocus = useStageFocus(
    shownFile ?? (selectedName === undefined ? listing : profile),
  );

  // One polite status region announces the last settled update: the read of a
  // selected file, the file just chosen, otherwise the listing summary.
  // Computed in render so the region re-announces exactly when the message text
  // changes.
  const liveMessage =
    selectedName !== undefined
      ? profileLiveMessage(profile)
      : chosen !== undefined
        ? `You chose ${sanitizeForDisplay(chosen)}. The file has been read.`
        : shownFile === undefined
          ? listingLiveMessage(refreshing ? "loading" : listing)
          : "";

  return (
    <Stack gap="md" mt="md">
      <VisuallyHidden role="status" aria-live="polite">
        {liveMessage}
      </VisuallyHidden>
      <Stack gap="sm" {...stageFocus}>
        {shownFile !== undefined ? (
          <Stack gap="sm">
            <h2 style={{ margin: 0 }}>Selected file</h2>
            <FileProfileSummary
              profile={shownFile}
              csvDelimiter={csvDelimiter}
              delimiterRefused={delimiterRefused}
            />
          </Stack>
        ) : selectedName !== undefined ? (
          <SelectionUnderWay name={selectedName} profile={profile} />
        ) : (
          <ListingView
            listing={listing}
            refreshing={refreshing}
            committed={committed}
            selectionClosed={delimiterRefused}
            onRefresh={() => void loadListing()}
            onSelect={(name) => void selectFile(name)}
          />
        )}
        {/* Between the stage's body and buttons in every stage, so the
            control stays mounted, and keeps the focus, as the stage changes.
            No box of its own: a control showing nothing takes no gap. */}
        {delimiterControl !== undefined && (
          <div {...OUTSIDE_STAGE_FOCUS} style={{ display: "contents" }}>
            {delimiterControl(displayedName !== undefined)}
          </div>
        )}
        {shownFile !== undefined ? (
          <Group>
            <Button variant="default" onClick={chooseAnother}>
              Choose another file
            </Button>
          </Group>
        ) : (
          selectedName !== undefined && (
            <SelectionActions
              reading={reading}
              onCancel={cancelSelection}
              onRetry={() => void selectFile(selectedName)}
            />
          )
        )}
      </Stack>
    </Stack>
  );
}

/** The first-stage listing: the loading, error, empty, and file-list states plus the
 * refresh control. */
function ListingView({
  listing,
  refreshing,
  committed,
  selectionClosed,
  onRefresh,
  onSelect,
}: {
  listing: JobInputsResult | "loading";
  refreshing: boolean;
  committed: WorkInputReference | undefined;
  /** Set while the delimiter choice is refused: no file is profiled by a value the
   * rule rejects, so the row actions are closed until the choice resolves. */
  selectionClosed: boolean;
  onRefresh: () => void;
  onSelect: (name: string) => void;
}) {
  const refreshButton = (
    <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
  );

  if (listing === "loading")
    return <MountLoading message="Loading files from the console..." />;

  // A console started without a folder is a stable config state, so it shows
  // as informational with the start command, distinct from the red transient
  // fault below whose advice is to retry.
  if (listing.kind === "disabled")
    return (
      <NoMountedFolderNotice
        cannot="list or run files"
        action={refreshButton}
      />
    );

  if (listing.kind === "error")
    return (
      <MountStateNotice
        color="error"
        title="Could not list your folder"
        action={refreshButton}
        refreshing={refreshing}
      >
        The console did not answer. Check that it is still running, then try
        again.
      </MountStateNotice>
    );

  const { files, configured, readable } = listing.listing;

  // An unconfigured input folder and an empty-but-mounted directory both list zero
  // files; the unconfigured case is a deployment-config gap, so it names the mount
  // rather than telling the operator to place a file in a directory that does not exist.
  if (!configured)
    return (
      <MountStateNotice
        color="info"
        title="No input folder configured"
        action={refreshButton}
      >
        {"This console has no folder to list your input files from. Mount " +
          `the folder holding them at ${CONSOLE_MOUNT_POINTS.input}, then ` +
          "start the console again."}
      </MountStateNotice>
    );

  const folder = listedFolderName(listing.listing);

  // A configured-but-unreadable mount is distinct from an empty one: the directory is
  // there but could not be read (a mis-mount or a permission fault), so tell the
  // operator to check the mount rather than to place a file that may already be there.
  if (!readable)
    return (
      <MountStateNotice
        color="error"
        title={`Could not read ${folder}`}
        action={refreshButton}
        refreshing={refreshing}
      >
        {`Check that ${folder} is there and that the console has permission ` +
          "to read it, then refresh."}
      </MountStateNotice>
    );

  if (files.length === 0)
    return (
      <MountStateNotice
        color="info"
        title={`No usable files in ${folder}`}
        action={refreshButton}
      >
        {`Place your input CSV in ${folder}, then refresh. ` +
          (listing.listing.separateFromWorkingFolder === true
            ? "Folders and dot-prefixed files are not listed."
            : "Folders, dot-prefixed files, and the result, record, receipt, " +
              "and log files that runs write are not listed. To use an " +
              "earlier result as your input, rename it.")}
      </MountStateNotice>
    );

  return (
    <Stack gap="sm">
      <Group justify="space-between" align="center">
        <h2 style={{ margin: 0 }}>{`Choose a file from ${folder}`}</h2>
        {refreshButton}
      </Group>
      <div className={styles.tableScroll}>
        <Table
          highlightOnHover
          withRowBorders={false}
          className={styles.fileList}
          aria-label={`Files in ${folder}`}
        >
          <Table.Thead>
            <Table.Tr>
              <Table.Th scope="col">Name</Table.Th>
              <Table.Th scope="col">Size</Table.Th>
              <Table.Th scope="col">Modified</Table.Th>
              <Table.Th scope="col" className={styles.rowAction} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {files.map((file) => {
              const isCommitted = committed?.name === file.name;
              const displayName = sanitizeForDisplay(file.name);
              const action = isCommitted ? "Read again" : "Select";
              return (
                <Table.Tr key={file.name}>
                  <Table.Td className={styles.mono}>
                    <span className={styles.fileListName}>{displayName}</span>{" "}
                    {isCommitted && (
                      <Badge
                        size="xs"
                        color="success"
                        variant="light"
                        className={styles.fileListBadge}
                      >
                        Selected
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td className={styles.mono}>
                    {byteSizeLabel(file.sizeBytes)}
                  </Table.Td>
                  <Table.Td>
                    {dateTimeLabel(new Date(file.modifiedAt))}
                  </Table.Td>
                  <Table.Td className={styles.rowAction}>
                    <Button
                      size="xs"
                      variant="light"
                      disabled={selectionClosed}
                      aria-label={`${action} ${displayName}`}
                      onClick={() => onSelect(file.name)}
                    >
                      {action}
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

/**
 * A committed file's identity and shape: the name/rows/size/modified/columns
 * table and the file's first rows on request, as the picker and the
 * direct-exchange confirm screen show it.
 */
export function FileProfileSummary({
  profile,
  csvDelimiter,
  delimiterRefused = false,
}: {
  profile: ProfiledJobInput;
  /** The field delimiter the file was profiled by. */
  csvDelimiter: string | undefined;
  /** Set while the delimiter choice is refused: no read is offered by it. */
  delimiterRefused?: boolean;
}) {
  return (
    <>
      <Table withRowBorders={false} aria-label="About this file">
        <Table.Tbody>
          <Table.Tr>
            <Table.Th scope="row">File</Table.Th>
            <Table.Td className={styles.mono}>
              {sanitizeForDisplay(profile.name)}
            </Table.Td>
          </Table.Tr>
          <Table.Tr>
            <Table.Th scope="row">Rows</Table.Th>
            <Table.Td>{formatCount(profile.rowCount)}</Table.Td>
          </Table.Tr>
          <Table.Tr>
            <Table.Th scope="row">Size</Table.Th>
            <Table.Td className={styles.mono}>
              {byteSizeLabel(profile.sizeBytes)}
            </Table.Td>
          </Table.Tr>
          <Table.Tr>
            <Table.Th scope="row">Modified</Table.Th>
            <Table.Td>{dateTimeLabel(new Date(profile.modifiedAt))}</Table.Td>
          </Table.Tr>
          <Table.Tr>
            <Table.Th scope="row">Columns</Table.Th>
            <Table.Td className={styles.mono}>
              {profile.columns
                .map((column) => sanitizeForDisplay(column))
                .join(", ")}
            </Table.Td>
          </Table.Tr>
        </Table.Tbody>
      </Table>
      {!delimiterRefused && (
        <FirstRows
          file={profile}
          csvDelimiter={csvDelimiter}
          readRows={() => fetchJobInputFirstRows(profile.name, csvDelimiter)}
        />
      )}
    </>
  );
}

/** A selected file that is being read, or why it could not be. */
function SelectionUnderWay({
  name,
  profile,
}: {
  name: string;
  profile: JobInputProfileResult | "loading" | undefined;
}) {
  if (
    profile === undefined ||
    profile === "loading" ||
    profile.kind === "profile"
  )
    return (
      <Stack gap="sm">
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" {...STAGE_HEADING}>
            Reading{" "}
            <span className={styles.mono}>{sanitizeForDisplay(name)}</span>...
          </Text>
        </Group>
        <Text size="sm" c="dimmed">
          The console reads the whole file to count rows and sample columns. For
          a large file this can take several seconds.
        </Text>
      </Stack>
    );

  const copy = PROFILE_UNAVAILABLE_COPY[profile.reason];
  return (
    <SpokenAlert
      color="error"
      icon={<IconAlertCircle aria-hidden />}
      title={<span {...STAGE_HEADING}>{copy.title}</span>}
    >
      {copy.body}
    </SpokenAlert>
  );
}

/** The ways back from a file that is being read or could not be. */
function SelectionActions({
  reading,
  onCancel,
  onRetry,
}: {
  reading: boolean;
  onCancel: () => void;
  onRetry: () => void;
}) {
  if (reading)
    return (
      <Group>
        <Button variant="default" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </Group>
    );

  return (
    <Group>
      <Button variant="light" size="xs" onClick={onRetry}>
        Try again
      </Button>
      <Button variant="default" size="xs" onClick={onCancel}>
        Back to file list
      </Button>
    </Group>
  );
}
