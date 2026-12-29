import { useId } from "react";

import { Alert, Stack, Text, VisuallyHidden } from "@mantine/core";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconInfoCircle,
} from "@tabler/icons-react";

import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

import { BusyButton } from "@components/BusyButton";
import { SAVE_AND_MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import styles from "@styles/app.module.css";

import {
  CLOSE_CONFIGURATION_LABEL,
  CONFIGURATION_LOAD_SEALED,
  CONFIGURATION_OPENED,
  CONFIGURATION_READ_UNAVAILABLE,
  CONFIGURATION_SAVE_WARNED_TITLE,
  EDITED_TERMS_TITLE,
  NO_CONFIGURATION_IN_FOLDER,
  OPEN_CONFIGURATION_INVITATION,
  OPEN_CONFIGURATION_LABEL,
  configurationSaveWarnings,
  keyFileNotice,
  mountedConfigurationNotices,
  mountedConfigurationOfferable,
} from "./mountedConfiguration";
import {
  configurationCheckNotRun,
  configurationCheckUnfinishedRun,
  configurationCheckWarnings,
  configurationProblemsTitle,
  shownConfigurationProblems,
} from "./configurationCheck";
import { termsSaveNotSavedLine, termsSaveReopens } from "./termsUpdateModel";
import { ConfigurationCheckNotice } from "./ConfigurationCheckNotice";
import { ReopenConfigurationButton } from "./ReopenConfigurationButton";

import type {
  EditedTermsWarning,
  MountedConfigurationState,
  RunDisclosure,
} from "./mountedConfiguration";
import type { ConfigurationCheckContext } from "./configurationCheck";
import type { TermsSaveAndMakeState } from "./termsUpdateModel";

/**
 * The console's offer to open the command-line configuration in its mounted
 * working folder, shown on the file step so the delimiter that configuration
 * states is in force before the input file is read.
 *
 * What it shows is decided by {@link mountedConfiguration}, which is where the
 * copy lives; this holds the rendering and the live region. The polite region
 * announces the state's own heading, and a refusal's reason with it -- the
 * notices stay in reading order below it -- and each visible Alert takes
 * `role="presentation"` to displace the Alert's live-region default, which would
 * announce the same text twice.
 *
 * The refusal text is the console's own, composed around setting names taken
 * from the operator's file, so it is escaped once here at the sink it is
 * displayed at.
 */

/** The heading each state announces and titles its alert with. */
const OPENED_TITLE = "Configuration opened";
const NOTICES_TITLE = "What this configuration needs from you";
const REFUSED_TITLE = "This configuration cannot be opened";
const UNFINISHED_RUN_TITLE =
  "An earlier run may have sent your data, and no exchange record of it was saved";

/** Why the console refused the file, for display. */
function refusalReason(error: string): string {
  return sanitizeForDisplay(error, {
    maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  });
}

/** What the polite region announces for each state; the empty string announces
 * nothing, which is what an unread offer and an in-flight read are. */
function announcementFor(
  state: MountedConfigurationState,
  context: ConfigurationCheckContext,
  needsSomething: boolean,
): string {
  switch (state.status) {
    case "opened": {
      const problems = shownConfigurationProblems(state, context);
      const titles = [
        keyFileNotice(state)?.title,
        problems.length > 0
          ? configurationProblemsTitle(problems.length)
          : undefined,
        configurationCheckUnfinishedRun(state) !== undefined
          ? UNFINISHED_RUN_TITLE
          : undefined,
        needsSomething ? NOTICES_TITLE : undefined,
      ].filter((title) => title !== undefined);
      return titles.length > 0
        ? titles.join(". ")
        : (configurationCheckNotRun(state) ?? OPENED_TITLE);
    }
    case "refused":
      return `${REFUSED_TITLE}. ${refusalReason(state.error)}`;
    case "absent":
      return NO_CONFIGURATION_IN_FOLDER;
    case "unavailable":
      return CONFIGURATION_READ_UNAVAILABLE;
    default:
      return "";
  }
}

/** One group of the notices an open configuration puts beside a step, in one
 * alert: the warnings under a title, the information without one. Renders
 * nothing where there are none. */
function NoticesAlert({
  notices,
  color,
}: {
  notices: ReadonlyArray<string>;
  color: "warn" | "info";
}) {
  if (notices.length === 0) return null;
  const lines = (
    <Stack gap={4}>
      {notices.map((notice, index) => (
        <Text key={index} size="sm">
          {notice}
        </Text>
      ))}
    </Stack>
  );
  return color === "warn" ? (
    <Alert
      color="warn"
      role="presentation"
      classNames={{ body: styles.wrapLongText }}
      icon={<IconAlertTriangle aria-hidden />}
      title={NOTICES_TITLE}
    >
      {lines}
    </Alert>
  ) : (
    <Alert
      color="info"
      role="presentation"
      classNames={{ body: styles.wrapLongText }}
      icon={<IconInfoCircle aria-hidden />}
    >
      {lines}
    </Alert>
  );
}

/** The warning's action that saves the steps' terms and then makes a terms
 * update ({@link EditedTermsNotice}). */
export interface TermsSaveAndMakeAction {
  state: TermsSaveAndMakeState;
  /** Whether the save cannot be sent as the steps stand. */
  disabled: boolean;
  /** Whether the save writes an sftp or filedrop configuration's own
   * settings, which decides how a written save is described. */
  savesOwnSettings: boolean;
  onSaveAndMake: () => void;
  /** Open the configuration again, offered where the save's state names it
   * as the way on. */
  onReopen: () => void;
  /** Whether a start is under way, which holds that. */
  reopenHeld: boolean;
}

/**
 * The warning that the opened configuration's terms were changed here, for the
 * review step the run starts from (`editedTermsWarning`). An edit made on
 * that step itself can raise it, so the polite region announces its title when
 * it appears; the visible Alert holds the warning, and, where the warning
 * offers it, the action that saves the terms and makes a terms update with
 * what stopped its save.
 */
export function EditedTermsNotice({
  warning,
  saveAndMake,
}: {
  warning?: EditedTermsWarning;
  saveAndMake?: TermsSaveAndMakeAction;
}) {
  const announcement = useDeferredAnnouncement(
    warning === undefined ? "" : EDITED_TERMS_TITLE,
  );
  const action =
    warning?.savesAndMakesUpdate === true ? saveAndMake : undefined;
  const notSaved =
    action?.state.status === "not-saved" ? action.state.save : undefined;
  return (
    <>
      <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </VisuallyHidden>
      {warning !== undefined && (
        <Alert
          color="warn"
          role="presentation"
          classNames={{ body: styles.wrapLongText }}
          icon={<IconAlertTriangle aria-hidden />}
          title={EDITED_TERMS_TITLE}
        >
          <Stack gap="xs" align="flex-start">
            <Text size="sm">{warning.message}</Text>
            {action !== undefined && (
              <>
                <BusyButton
                  variant="default"
                  disabled={action.disabled}
                  busy={action.state.status === "saving"}
                  onClick={action.onSaveAndMake}
                >
                  {SAVE_AND_MAKE_TERMS_UPDATE_LABEL}
                </BusyButton>
                <p
                  role="status"
                  className={`${styles.statusLine} ${styles.statusLineDanger}`}
                >
                  {notSaved === undefined
                    ? ""
                    : termsSaveNotSavedLine(notSaved, action.savesOwnSettings)}
                </p>
                {notSaved !== undefined && termsSaveReopens(notSaved) && (
                  <ReopenConfigurationButton
                    held={action.reopenHeld}
                    onReopen={action.onReopen}
                  />
                )}
              </>
            )}
          </Stack>
        </Alert>
      )}
    </>
  );
}

/** What a save of the opened configuration warned of, in a polite region that
 * stays mounted, so warnings arriving later are announced. */
export function ConfigurationSaveWarnings({
  warnings,
}: {
  /** The warnings as the console answered them. */
  warnings?: ReadonlyArray<string>;
}) {
  const shown = configurationSaveWarnings(warnings);
  return (
    <div role="status">
      {shown.length > 0 && (
        <Alert
          color="warn"
          role="presentation"
          classNames={{ body: styles.wrapLongText }}
          icon={<IconAlertTriangle aria-hidden />}
          title={CONFIGURATION_SAVE_WARNED_TITLE}
          mb="md"
        >
          <Stack gap="xs">
            {shown.map((warning) => (
              <Text size="sm" key={warning}>
                {warning}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}
    </div>
  );
}

/** The console's load offer and the notices beside it. */
export function MountedConfigurationCard({
  state,
  onWindows,
  writeUnconfirmed = false,
  sealed,
  heldReason,
  disclosure,
  receipts,
  onOpen,
  onClose,
}: {
  state: MountedConfigurationState;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  /** Whether the console may have written the open file without saying so. No
   * check of it is asked for until it is opened again, so the card says of
   * none that it is running. */
  writeUnconfirmed?: boolean;
  /** Whether an invitation is already minted from the terms the steps below
   * hold, which withholds the offer. */
  sealed: boolean;
  /** Why the configuration can be neither opened nor closed, where it cannot. */
  heldReason?: string | undefined;
  /** What the draft below states, which narrows the held settings the notices
   * name. Absent until a file is read. */
  disclosure?: RunDisclosure;
  /** The run's signing choice, which settles a signing key the check found
   * missing. */
  receipts: ConfigurationCheckContext["receipts"];
  /** Read the mounted configuration. Offered while nothing is open, so a read
   * that did not answer can be tried again without a page reload. */
  onOpen: () => void;
  /** Close the open configuration, dropping everything the load put into the
   * steps below and returning the offer. */
  onClose: () => void;
}) {
  const context = { receipts, onReviewStep: false };
  const notices = mountedConfigurationNotices(state, disclosure, onWindows);
  const warnings = [...notices.warnings, ...configurationCheckWarnings(state)];
  const announcement = useDeferredAnnouncement(
    announcementFor(state, context, warnings.length > 0),
  );
  const offerable = mountedConfigurationOfferable(state, sealed);
  const withheld =
    sealed && (state.status === "unread" || state.status === "unavailable");
  const reading = state.status === "reading";
  const keyFile = keyFileNotice(state);
  const heldReasonId = useId();
  // Held with aria-disabled, not disabled, so that the button can still be
  // reached by keyboard and its reason heard.
  const held =
    heldReason === undefined
      ? {}
      : {
          "aria-disabled": true,
          "data-disabled": true,
          "aria-describedby": heldReasonId,
        };
  const heldLine = heldReason !== undefined && (
    <Text size="sm" id={heldReasonId}>
      {heldReason}
    </Text>
  );
  const closeOffer = !sealed && (
    <>
      <BusyButton
        size="xs"
        variant="default"
        {...held}
        onClick={heldReason === undefined ? onClose : undefined}
      >
        {CLOSE_CONFIGURATION_LABEL}
      </BusyButton>
      {heldLine}
    </>
  );
  // Closing ends the hold, so it stays offered where a read opened no file.
  const closesHold =
    writeUnconfirmed &&
    (state.status === "absent" ||
      state.status === "refused" ||
      state.status === "unavailable");
  return (
    <Stack gap="xs">
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="mounted-configuration-announcement"
      >
        {announcement}
      </VisuallyHidden>
      {(offerable || reading) && (
        <>
          {offerable && (
            <Text size="sm">
              {state.status === "unavailable"
                ? CONFIGURATION_READ_UNAVAILABLE
                : OPEN_CONFIGURATION_INVITATION}
            </Text>
          )}
          <BusyButton
            size="xs"
            variant="default"
            className={styles.wrapLabel}
            busy={reading}
            {...(reading ? {} : held)}
            onClick={heldReason === undefined ? onOpen : undefined}
          >
            {OPEN_CONFIGURATION_LABEL}
          </BusyButton>
          {offerable && heldLine}
        </>
      )}
      {withheld && <Text size="sm">{CONFIGURATION_LOAD_SEALED}</Text>}
      {state.status === "absent" && (
        <Text size="sm">{NO_CONFIGURATION_IN_FOLDER}</Text>
      )}
      {closesHold && closeOffer}
      {state.status === "opened" && (
        <>
          <Alert
            color="info"
            role="presentation"
            title={OPENED_TITLE}
            classNames={{ body: styles.wrapLongText }}
          >
            <Text size="sm">{CONFIGURATION_OPENED}</Text>
          </Alert>
          {closeOffer}
          {keyFile !== undefined && (
            <Alert
              color="warn"
              role="presentation"
              classNames={{ body: styles.wrapLongText }}
              icon={<IconAlertTriangle aria-hidden />}
              title={keyFile.title}
            >
              <Text size="sm">{keyFile.message}</Text>
            </Alert>
          )}
          {!(writeUnconfirmed && state.check === undefined) && (
            <ConfigurationCheckNotice state={state} context={context} />
          )}
        </>
      )}
      <NoticesAlert notices={warnings} color="warn" />
      <NoticesAlert notices={notices.information} color="info" />
      {state.status === "refused" && (
        <Alert
          color="error"
          role="presentation"
          classNames={{ body: styles.wrapLongText }}
          icon={<IconAlertCircle aria-hidden />}
          title={REFUSED_TITLE}
        >
          <Text size="sm">{refusalReason(state.error)}</Text>
        </Alert>
      )}
    </Stack>
  );
}
