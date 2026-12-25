import { Alert, List, Text } from "@mantine/core";

import { IconInfoCircle } from "@tabler/icons-react";

import styles from "@styles/app.module.css";

import {
  KEPT_CONFIGURATION_INTRO,
  KEPT_CONFIGURATION_REMEDY,
  KEPT_CONFIGURATION_TITLE,
  keptConfigurationReview,
} from "./keptConfigurationReviewModel";

import type {
  KeptFileReviewState,
  KeptReviewLine,
} from "./keptConfigurationReviewModel";
import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";

/** One line of the account, each value it quotes shown as code. */
export function ReviewLine({ line }: { line: KeptReviewLine }) {
  return (
    <>
      {line.map((segment, index) =>
        typeof segment === "string" ? (
          segment
        ) : (
          <span key={index} className={`${styles.mono} ${styles.wrapAnywhere}`}>
            {segment.code}
          </span>
        ),
      )}
    </>
  );
}

function ReviewList({ lines }: { lines: ReadonlyArray<KeptReviewLine> }) {
  return (
    <List size="sm" withPadding listStyleType="disc" my={4}>
      {lines.map((line, index) => (
        <List.Item key={index}>
          <ReviewLine line={line} />
        </List.Item>
      ))}
    </List>
  );
}

/**
 * The CLI's account of what accepting would change in the `alcove.yaml`
 * kept in the console's working folder, and the settings of that file that
 * govern its runs, shown on the accept page's review before consent
 * ({@link keptConfigurationReview}), followed by the file's identity and
 * deduplicate settings (`terms`) where the page holds a listing of them.
 */
export function KeptConfigurationReview({
  kept,
  state,
  terms = [],
}: {
  kept: ReviewedKeptConfiguration;
  state: KeptFileReviewState;
  terms?: ReadonlyArray<KeptReviewLine>;
}) {
  const review = keptConfigurationReview(kept, state);
  return (
    <Alert
      role="note"
      color="warn"
      icon={<IconInfoCircle aria-hidden />}
      title={KEPT_CONFIGURATION_TITLE}
      mt="md"
    >
      <Text size="sm">{KEPT_CONFIGURATION_INTRO}</Text>
      <Text size="sm" fw={600} mt="sm">
        What accepting changes in your alcove.yaml
      </Text>
      <ReviewList lines={review.changes} />
      <Text size="sm" fw={600} mt="sm">
        What your alcove.yaml decides for every run
      </Text>
      <ReviewList lines={[...terms, ...review.governing]} />
      <p className={`${styles.small} ${styles.sub}`}>
        {KEPT_CONFIGURATION_REMEDY}
      </p>
    </Alert>
  );
}
