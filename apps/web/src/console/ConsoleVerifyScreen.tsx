import { useEffect, useId, useRef, useState } from "react";

import { Alert, Button, Group, Stack, Text, TextInput } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/core";

import { alertRoleFor } from "@theme";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import { CsvDelimiterField } from "@components/CsvDelimiterField";
import { VERIFY_BROWSE_PURPOSE } from "@jobContract/mountBrowsePurpose";
import { WorkShell } from "@exchange/WorkShell";
import { postConsoleVerify } from "@psi/jobClient/verifyReceiptClient";

import styles from "@styles/app.module.css";

import {
  VERIFY_SLOT_ORDER,
  consoleVerifyView,
  verifySlotHint,
  verifySlotLabel,
} from "./consoleVerifyModel";
import { SecretsFilePicker } from "./SecretsFilePicker";

import type { ConsoleVerifyView } from "./consoleVerifyModel";
import type { VerifyFileField } from "@jobContract/verifyReceipt";

/**
 * The console's "Verify an exchange record" page: the operator picks files in
 * the working folder, and the console's server runs `alcove verify-receipt`
 * over them ({@link postConsoleVerify}) and shows its verdict and report. The
 * tab reads no file and verifies nothing itself.
 */
export function ConsoleVerifyScreen() {
  const [files, setFiles] = useState<
    Partial<Record<VerifyFileField, Array<string>>>
  >({});
  const [choosing, setChoosing] = useState<VerifyFileField>();
  const [fingerprint, setFingerprint] = useState("");
  const [delimiterChoice, setDelimiterChoice] = useState(
    INITIAL_CSV_DELIMITER_CHOICE,
  );
  // Until the operator changes the delimiter, the CLI takes it from the
  // configuration chosen, then the comma.
  const [delimiterChanged, setDelimiterChanged] = useState(false);
  const [view, setView] = useState<ConsoleVerifyView>();
  // Every input is disabled while a check runs, so the verdict shown is
  // always for the selection on screen.
  const [running, setRunning] = useState(false);

  const idBase = useId();
  const chooseButtons = useRef<
    Partial<Record<VerifyFileField, HTMLButtonElement | null>>
  >({});
  const viewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== undefined) viewRef.current?.focus();
  }, [view]);

  // Leaving the page closes the request, which stops the server's child and
  // frees it for the next check.
  const inFlight = useRef<AbortController>(undefined);
  useEffect(() => () => inFlight.current?.abort(), []);

  function setFile(field: VerifyFileField, subPath: Array<string> | undefined) {
    setFiles((held) => {
      const { [field]: _dropped, ...rest } = held;
      return subPath === undefined ? rest : { ...rest, [field]: subPath };
    });
    setChoosing(undefined);
    setView(undefined);
    chooseButtons.current[field]?.focus();
  }

  const delimiter = resolveCsvDelimiter(delimiterChoice);
  const record = files.record;
  const oneCsvChosen =
    (files.input === undefined) !== (files.result === undefined);
  const canVerify =
    record !== undefined &&
    !oneCsvChosen &&
    !running &&
    (files.input === undefined || delimiter.ok);

  async function verify() {
    if (record === undefined) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setRunning(true);
    setChoosing(undefined);
    setView(undefined);
    const outcome = await postConsoleVerify(
      {
        files: { ...files, record },
        ...(fingerprint.trim() !== ""
          ? { partnerFingerprints: [fingerprint.trim()] }
          : {}),
        ...(files.input !== undefined && delimiterChanged && delimiter.ok
          ? { csvDelimiter: delimiter.delimiter }
          : {}),
      },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    inFlight.current = undefined;
    setView(consoleVerifyView(outcome));
    setRunning(false);
  }

  return (
    <WorkShell>
      <h1>Verify an exchange record</h1>
      <p className={`${styles.small} ${styles.sub}`}>
        Choose the files from your working folder. The console runs alcove
        verify-receipt on them, as on the command line.
      </p>
      <Stack gap="lg" mt="md">
        {VERIFY_SLOT_ORDER.map((field) => {
          const chosen = files[field];
          const label = verifySlotLabel(field);
          const hintId = `${idBase}-${field}-hint`;
          const chosenId = `${idBase}-${field}-chosen`;
          return (
            <div key={field}>
              <Text size="sm" fw={600}>
                {label}
              </Text>
              <Text id={hintId} size="xs" c="dimmed" mb={4}>
                {verifySlotHint(field)}
              </Text>
              <Group gap="xs">
                <Text id={chosenId} size="sm" className={styles.mono}>
                  {chosen === undefined
                    ? "None chosen"
                    : sanitizeForDisplay(chosen.join("/"))}
                </Text>
                <Button
                  ref={(element) => {
                    chooseButtons.current[field] = element;
                  }}
                  size="xs"
                  variant="default"
                  aria-label={`Choose: ${label}`}
                  aria-describedby={`${hintId} ${chosenId}`}
                  disabled={running}
                  onClick={() => setChoosing(field)}
                >
                  Choose
                </Button>
                {chosen !== undefined && (
                  <Button
                    size="xs"
                    variant="subtle"
                    aria-label={`Clear: ${label}`}
                    disabled={running}
                    onClick={() => setFile(field, undefined)}
                  >
                    Clear
                  </Button>
                )}
              </Group>
              {choosing === field && (
                <SecretsFilePicker
                  purpose={VERIFY_BROWSE_PURPOSE}
                  onSelect={(subPath) => setFile(field, subPath)}
                />
              )}
            </div>
          );
        })}
        <TextInput
          label="Your partner's certificate fingerprint"
          description="Optional. Confirms your partner's signature on a signed receipt."
          value={fingerprint}
          disabled={running}
          onChange={(event) => {
            setFingerprint(event.currentTarget.value);
            setView(undefined);
          }}
        />
        {files.input !== undefined && (
          <CsvDelimiterField
            choice={delimiterChoice}
            disabled={running}
            onChange={(choice) => {
              setDelimiterChoice(choice);
              setDelimiterChanged(true);
              setView(undefined);
            }}
          />
        )}
      </Stack>
      <div className={styles.workFoot}>
        <Button disabled={!canVerify} onClick={() => void verify()}>
          Verify
        </Button>
        <p role="status" className={styles.statusLine}>
          {running
            ? "Checking..."
            : oneCsvChosen
              ? "Choose both your input and your result, or neither."
              : record === undefined
                ? "Choose the exchange record or signed receipt to verify."
                : "Ready to verify."}
        </p>
      </div>
      <div ref={viewRef} tabIndex={-1} data-testid="verdict">
        {view !== undefined && (
          <>
            <Alert
              role={alertRoleFor(view.color)}
              color={view.color}
              title={view.title}
              mt="md"
            >
              <Text size="sm">{view.message}</Text>
            </Alert>
            {view.report !== undefined && (
              <pre className={styles.mono} style={{ whiteSpace: "pre-wrap" }}>
                {view.report}
              </pre>
            )}
          </>
        )}
      </div>
    </WorkShell>
  );
}
