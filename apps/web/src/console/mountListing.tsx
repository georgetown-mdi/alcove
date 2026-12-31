import { Alert, Code, Group, Loader, Stack, Text } from "@mantine/core";
import { IconAlertCircle, IconRefresh } from "@tabler/icons-react";

import { BusyButton } from "@components/BusyButton";
import { CONTAINER_WORK_FOLDER } from "@alcove/printed-run-commands/containerMountPoints";
import { NewTabLink } from "@components/NewTabLink";
import { PROJECT_SITE_URL } from "@components/projectLinks";
import { SpokenAlert } from "@components/SpokenAlert";

import styles from "@styles/app.module.css";

import { REFRESH_CONTROL, STAGE_HEADING } from "./stageFocus";

import type { ReactNode } from "react";

/**
 * The shared listing shell for the console's mounted-directory surfaces (the
 * work-input picker and the secrets-credential picker): the loading,
 * informational config-gap, transient-fault, and refresh presentation, in one
 * place so the two pickers cannot drift. Each caller supplies its own copy -- the
 * mount and the env var differ -- but the state shapes, colors, and the refresh
 * control live here once.
 */

/** A small refresh control shared by the mount listing surfaces. It keeps the
 * focus while `refreshing`, with the listing it reads again. */
export function RefreshButton({
  refreshing,
  onRefresh,
}: {
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <BusyButton
      {...REFRESH_CONTROL}
      size="xs"
      variant="default"
      leftSection={<IconRefresh size={14} aria-hidden />}
      busy={refreshing}
      onClick={onRefresh}
    >
      Refresh
    </BusyButton>
  );
}

/**
 * A mount listing state notice: an informational (`info`, a stable config state)
 * or fault (`error`, a transient error to retry) alert with a title and body, plus
 * an optional action row (typically a {@link RefreshButton}). Info names what to
 * set; error says to check the mount and retry -- the wording both pickers share.
 * An error speaks for itself, so the picker's own status region leaves it out.
 */
export function MountStateNotice({
  color,
  title,
  children,
  action,
  refreshing = false,
}: {
  color: "info" | "error";
  title: string;
  children: ReactNode;
  action?: ReactNode;
  /** Whether the folder is being read again under the notice. */
  refreshing?: boolean;
}) {
  const heading = <span {...STAGE_HEADING}>{title}</span>;
  return (
    <Stack gap="sm">
      {color === "error" ? (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title={heading}
          classNames={{ body: styles.wrapLongText }}
          retrying={refreshing}
        >
          {children}
        </SpokenAlert>
      ) : (
        <Alert
          color="info"
          icon={<IconAlertCircle aria-hidden />}
          title={heading}
          classNames={{ body: styles.wrapLongText }}
        >
          {children}
        </Alert>
      )}
      {action}
    </Stack>
  );
}

/** The mount listing loading state: a spinner and a dimmed message. */
export function MountLoading({ message }: { message: string }) {
  return (
    <Group gap="xs">
      <Loader size="sm" />
      <Text size="sm" c="dimmed" {...STAGE_HEADING}>
        {message}
      </Text>
    </Group>
  );
}

/** The console documentation's section on starting the container with a folder
 * mounted. */
const RUNNING_THE_CONTAINER_URL = `${PROJECT_SITE_URL}/docs/CONSOLE#running-the-container`;

/** The one-folder start command the notice below shows, with the folder left
 * for the operator to fill in. */
const SINGLE_FOLDER_RUN_COMMAND =
  "docker run --rm -p 127.0.0.1:3000:3000 " +
  `-v <your folder>:${CONTAINER_WORK_FOLDER} ` +
  `--env JOB_DATA_ROOT=${CONTAINER_WORK_FOLDER} docker.io/gumdi/alcove serve`;

/**
 * The state both pickers show when the console was started without a working
 * folder (its job routes answer 404): what it cannot do, and the command that
 * starts it with one.
 */
export function NoMountedFolderNotice({
  cannot,
  action,
}: {
  /** What the console cannot do without the folder, as a verb phrase. */
  cannot: string;
  action?: ReactNode;
}) {
  return (
    <MountStateNotice
      color="info"
      title="This console was started without a folder"
      action={action}
    >
      <Stack gap="xs">
        <Text size="sm">
          The console has no working folder, so it cannot {cannot}. Stop it and
          start it again with your folder mounted:
        </Text>
        {/* A tab stop, so a keyboard user can scroll the command when it is
            wider than the block (WCAG 2.1.1). */}
        <Code block tabIndex={0}>
          {SINGLE_FOLDER_RUN_COMMAND}
        </Code>
        <Text size="sm">
          Replace {"<your folder>"} with the folder holding your files. Other
          layouts are in{" "}
          <NewTabLink inherit href={RUNNING_THE_CONTAINER_URL}>
            Running the container
          </NewTabLink>
          .
        </Text>
      </Stack>
    </MountStateNotice>
  );
}
