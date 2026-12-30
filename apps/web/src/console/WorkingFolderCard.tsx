import { useEffect, useRef, useState } from "react";

import {
  Alert,
  Anchor,
  Button,
  Group,
  Stack,
  Text,
  TextInput,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { renderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  changeWorkingFolder,
  chooseWorkingFolder,
  fetchWorkingFolder,
} from "@psi/jobClient/workingFolderClient";
import { BusyButton } from "@components/BusyButton";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import styles from "@styles/app.module.css";

import type {
  WorkingFolderRefusal,
  WorkingFolderReport,
} from "@alcove/console-job-api/workingFolder";
import type { ReactNode } from "react";

const REFUSAL_TEXT: Record<WorkingFolderRefusal, string> = {
  "not-a-full-path":
    "Enter the folder's full path, starting with its drive, such as " +
    "C:\\Exchanges\\County.",
  "not-a-folder":
    "There is no folder at that path, or your account cannot open it. Check " +
    "the path. If the folder is on a drive or a network share, connect it " +
    "first.",
  "holds-credential-folder":
    "Alcove keeps its own credential folder there. Choose or make another " +
    "folder for the exchange.",
  "not-usable":
    "The console could not start in that folder, so it still uses the one " +
    "above. If an exchange was running, it has stopped. The console's window " +
    "says what went wrong.",
};

const NO_ANSWER_TEXT =
  "The console did not answer. Check that its window is still open, then try " +
  "again.";

const MISSING_FOLDER_TITLE = "The folder you used last is not there";

const DIALOG_FAILED_TEXT =
  "The folder window did not work. Paste the folder's path in the box instead.";

function shown(folder: string): string {
  return renderOperatorSuppliedText(operatorSuppliedText(folder));
}

/** The status region that speaks the notice's title. Mounted with the report,
 * so that the title waits from the region's own mount. */
function MissingFolderRegion({ missing }: { missing: boolean }) {
  const announcement = useDeferredAnnouncement(
    missing ? MISSING_FOLDER_TITLE : "",
  );
  return <VisuallyHidden role="status">{announcement}</VisuallyHidden>;
}

/**
 * The working folder of a console on the native Windows install, with a
 * notice where the console could not find the folder used last, and the
 * control that changes it: Windows' own folder dialog fills the path box, and
 * a pasted path does the same. Renders nothing on any other console, whose
 * folder its page does not change. `onChanged` runs once the console works in
 * another folder, where everything the page holds is of the one before.
 */
export function WorkingFolderCard({ onChanged }: { onChanged: () => void }) {
  const [report, setReport] = useState<WorkingFolderReport>();
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [changing, setChanging] = useState(false);
  const [problem, setProblem] = useState<ReactNode>();
  const dialog = useRef<AbortController>(null);

  useEffect(() => {
    let live = true;
    void fetchWorkingFolder().then((answer) => {
      if (live) setReport(answer);
    });
    return () => {
      live = false;
      dialog.current?.abort();
    };
  }, []);

  if (report === undefined) return null;
  const current = shown(report.folder);
  const missing =
    report.missingFolder === undefined
      ? undefined
      : shown(report.missingFolder);

  async function choose(): Promise<void> {
    const closing = new AbortController();
    dialog.current = closing;
    setProblem(undefined);
    setChoosing(true);
    const choice = await chooseWorkingFolder(closing.signal);
    if (closing.signal.aborted) return;
    setChoosing(false);
    if (choice.status === "chosen") setFolder(choice.folder);
    if (choice.status === "failed") setProblem(DIALOG_FAILED_TEXT);
    if (choice.status === "error") setProblem(NO_ANSWER_TEXT);
  }

  function closeDialog(): void {
    dialog.current?.abort();
    setChoosing(false);
  }

  async function change(): Promise<void> {
    closeDialog();
    setProblem(undefined);
    setChanging(true);
    const outcome = await changeWorkingFolder(folder);
    if (outcome.status === "changed") {
      onChanged();
      return;
    }
    setChanging(false);
    setProblem(
      outcome.status === "refused" ? (
        REFUSAL_TEXT[outcome.reason]
      ) : outcome.status === "error" ? (
        NO_ANSWER_TEXT
      ) : (
        <>
          Another console is already running in that folder.{" "}
          <Anchor inherit href={outcome.address}>
            Go to that console
          </Anchor>
          .
        </>
      ),
    );
  }

  return (
    <Stack gap="xs" mb="md" className={styles.wrapLongText}>
      <MissingFolderRegion missing={missing !== undefined} />
      {missing !== undefined && (
        <Alert
          color="warn"
          role="presentation"
          icon={<IconAlertTriangle aria-hidden />}
          title={MISSING_FOLDER_TITLE}
          classNames={{ body: styles.wrapLongText }}
        >
          This console could not find {missing} when it started, so it uses{" "}
          {current} instead. The next start looks for {missing} again. If it is
          on a drive or a network share, connect it, then choose Change folder.
        </Alert>
      )}
      <Group gap="sm">
        <Text size="sm">
          Working folder: <span className={styles.mono}>{current}</span>
        </Text>
        <Button
          size="compact-sm"
          variant="subtle"
          aria-expanded={open}
          disabled={changing}
          onClick={() => {
            closeDialog();
            setProblem(undefined);
            setFolder(report.missingFolder ?? "");
            setOpen(!open);
          }}
        >
          Change folder
        </Button>
      </Group>
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void change();
          }}
        >
          <Stack gap="xs">
            <TextInput
              label="New folder"
              description="Browse for the folder, or paste its full path here."
              value={folder}
              readOnly={changing}
              error={problem}
              errorProps={{ role: "alert" }}
              onChange={(event) => {
                setFolder(event.currentTarget.value);
                setProblem(undefined);
              }}
            />
            {choosing && (
              <Text size="sm" role="status">
                Choose the folder in the window that opened. If you do not see
                it, look behind your browser, or paste the path here instead.
              </Text>
            )}
            <Text size="sm">
              If an exchange is running, changing the folder stops it. Your
              files stay where they are.
            </Text>
            <Group gap="sm">
              <BusyButton
                size="sm"
                variant="outline"
                busy={choosing}
                disabled={changing}
                onClick={() => void choose()}
              >
                Browse
              </BusyButton>
              <BusyButton size="sm" type="submit" busy={changing}>
                Use this folder
              </BusyButton>
            </Group>
          </Stack>
        </form>
      )}
    </Stack>
  );
}
