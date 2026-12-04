import { useEffect, useRef, useState } from "react";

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

import { SecretsFilePicker } from "./SecretsFilePicker";
import { consoleVerifyView } from "./consoleVerifyModel";

import type { ConsoleVerifyView } from "./consoleVerifyModel";
import type { VerifyFileField } from "@jobContract/verifyReceipt";

/** Each file `alcove verify-receipt` reads, as the page offers it. */
const FILE_SLOTS: ReadonlyArray<{
  field: VerifyFileField;
  label: string;
  hint: string;
}> = [
  {
    field: "record",
    label: "Exchange record or signed receipt",
    hint: "alcove-record-<time>.json or alcove-receipt-<time>.json, in the run's folder.",
  },
  {
    field: "keys",
    label: "Verification keys",
    hint: "Optional. Without it, the keys file beside the record is read.",
  },
  {
    field: "input",
    label: "Your input CSV",
    hint: "Optional, with your result. The input you contributed, to open the commitments.",
  },
  {
    field: "result",
    label: "Your result CSV",
    hint: "Optional, with your input. The result file the run wrote.",
  },
  {
    field: "signedRecord",
    label: "Signed receipt",
    hint: "Optional, beside an exchange record: alcove-receipt-<time>.json.",
  },
  {
    field: "configFile",
    label: "Your configuration",
    hint: "Optional. Your alcove.yaml, for your terms and signing settings.",
  },
  {
    field: "partnerTerms",
    label: "Your partner's linkage terms",
    hint: "Optional. Without it, the terms file beside the record is read.",
  },
  {
    field: "identityFile",
    label: "Your signing identity",
    hint: "Optional. Its certificate confirms your own signature.",
  },
];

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
  const [view, setView] = useState<ConsoleVerifyView>();
  // Every input is disabled while a check runs, so the verdict shown is
  // always for the selection on screen.
  const [running, setRunning] = useState(false);

  const viewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== undefined) viewRef.current?.focus();
  }, [view]);

  function setFile(field: VerifyFileField, subPath: Array<string> | undefined) {
    setFiles((held) => {
      const { [field]: _dropped, ...rest } = held;
      return subPath === undefined ? rest : { ...rest, [field]: subPath };
    });
    setChoosing(undefined);
    setView(undefined);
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
    setRunning(true);
    setChoosing(undefined);
    setView(undefined);
    const outcome = await postConsoleVerify({
      files: { ...files, record },
      ...(fingerprint.trim() !== ""
        ? { partnerFingerprints: [fingerprint.trim()] }
        : {}),
      ...(files.input !== undefined && delimiter.ok
        ? { csvDelimiter: delimiter.delimiter }
        : {}),
    });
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
        {FILE_SLOTS.map((slot) => {
          const chosen = files[slot.field];
          return (
            <div key={slot.field}>
              <Text size="sm" fw={600}>
                {slot.label}
              </Text>
              <Text size="xs" c="dimmed" mb={4}>
                {slot.hint}
              </Text>
              <Group gap="xs">
                <Text size="sm" className={styles.mono}>
                  {chosen === undefined
                    ? "None chosen"
                    : sanitizeForDisplay(chosen.join("/"))}
                </Text>
                <Button
                  size="xs"
                  variant="default"
                  aria-label={`Choose: ${slot.label}`}
                  disabled={running}
                  onClick={() => setChoosing(slot.field)}
                >
                  Choose
                </Button>
                {chosen !== undefined && (
                  <Button
                    size="xs"
                    variant="subtle"
                    aria-label={`Clear: ${slot.label}`}
                    disabled={running}
                    onClick={() => setFile(slot.field, undefined)}
                  >
                    Clear
                  </Button>
                )}
              </Group>
              {choosing === slot.field && (
                <SecretsFilePicker
                  purpose={VERIFY_BROWSE_PURPOSE}
                  onSelect={(subPath) => setFile(slot.field, subPath)}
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
              setView(undefined);
            }}
          />
        )}
      </Stack>
      <div className={styles.workFoot}>
        <Button disabled={!canVerify} onClick={() => void verify()}>
          Verify
        </Button>
        <p className={styles.statusLine}>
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
          <Alert
            role={alertRoleFor(view.color)}
            color={view.color}
            title={view.title}
            mt="md"
          >
            <Text size="sm">{view.message}</Text>
            {view.report !== undefined && (
              <pre className={styles.mono} style={{ whiteSpace: "pre-wrap" }}>
                {view.report}
              </pre>
            )}
          </Alert>
        )}
      </div>
    </WorkShell>
  );
}
