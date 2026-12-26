import { Alert, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import styles from "@styles/app.module.css";

import {
  CONFIGURATION_CHECK_CLEAN,
  CONFIGURATION_CHECK_RUNNING,
  configurationCheckClean,
  configurationCheckNotRun,
  configurationCheckUnfinishedRun,
  configurationProblemsTitle,
  shownConfigurationProblems,
} from "./configurationCheck";
import { CliWarningAlert } from "./CliWarningAlert";

import type { ConfigurationCheckContext } from "./configurationCheck";
import type { MountedConfigurationState } from "./mountedConfiguration";

/** What `alcove check` found in the opened configuration, and its report of an
 * earlier run that may have sent data with no record saved, on the file step
 * and beside Start. The file step also says that the check is running or found
 * nothing. */
export function ConfigurationCheckNotice(props: {
  state: MountedConfigurationState;
  context: ConfigurationCheckContext;
}) {
  const unfinishedRun = configurationCheckUnfinishedRun(props.state);
  if (unfinishedRun === undefined) return <CheckFindings {...props} />;
  return (
    <Stack gap="xs">
      <CheckFindings {...props} />
      <CliWarningAlert notice={unfinishedRun} />
    </Stack>
  );
}

function CheckFindings({
  state,
  context,
}: {
  state: MountedConfigurationState;
  context: ConfigurationCheckContext;
}) {
  if (state.status !== "opened") return null;
  const problems = shownConfigurationProblems(state, context);
  if (problems.length > 0)
    return (
      <Alert
        color="warn"
        role="presentation"
        classNames={{ body: styles.wrapLongText }}
        icon={<IconAlertTriangle aria-hidden />}
        title={configurationProblemsTitle(problems.length)}
      >
        <Stack gap="xs">
          {problems.map(({ text, remedy }, index) => (
            <div key={index}>
              <Text size="sm">{text}</Text>
              {remedy !== undefined && <Text size="sm">{remedy}</Text>}
            </div>
          ))}
        </Stack>
      </Alert>
    );
  const notRun = configurationCheckNotRun(state);
  if (notRun !== undefined)
    return (
      <Text
        size="sm"
        className={styles.wrapLongText}
        style={{ whiteSpace: "pre-line" }}
      >
        {notRun}
      </Text>
    );
  if (context.onReviewStep) return null;
  if (state.check === undefined)
    return <Text size="sm">{CONFIGURATION_CHECK_RUNNING}</Text>;
  return configurationCheckClean(state, context) ? (
    <Text size="sm">{CONFIGURATION_CHECK_CLEAN}</Text>
  ) : null;
}
