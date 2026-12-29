import { useEffect, useId, useRef, useState } from "react";

import {
  Alert,
  Button,
  Group,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { alertRoleFor } from "@theme";

import { BusyButton } from "@components/BusyButton";
import { CsvDelimiterField } from "@components/CsvDelimiterField";
import { PartyFingerprintFields } from "@components/PartyFingerprintFields";
import { VERIFY_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";
import { WorkShell } from "@exchange/WorkShell";
import { fetchJobInputs } from "@psi/jobClient/workInputClient";
import { postConsoleVerify } from "@psi/jobClient/verifyReceiptClient";
import { useSettledAfterTyping } from "@components/useSettledAfterTyping";

import styles from "@styles/app.module.css";

import {
  CONFIGURED_CSV_DELIMITER_OPTION,
  INITIAL_VERIFY_DELIMITER_CHOICE,
  VERIFY_SLOT_ORDER,
  consoleVerifyRequest,
  consoleVerifyView,
  verifyCsvDelimiter,
  verifySlotHint,
  verifySlotLabel,
} from "./consoleVerifyModel";
import { InputFolderPicker } from "./InputFolderPicker";
import { SecretsFilePicker } from "./SecretsFilePicker";
import { useListing } from "./useListing";

import type { ConsoleVerifyView } from "./consoleVerifyModel";
import type { JobInputsResult } from "@psi/jobClient/workInputClient";
import type { VerifyFileField } from "@alcove/console-job-api/verifyReceipt";

/** The `choosing` value while the input is picked from the input folder. */
const INPUT_FOLDER_SLOT = "inputFolder";

/**
 * The console's "Verify an exchange record" page: the operator picks files in
 * the working folder, and the input from the input folder when the console
 * has a separate one ({@link InputFolderPicker}); the console's server runs
 * `alcove record verify` over them ({@link postConsoleVerify}) and shows its
 * verdict and report. The tab reads no file and verifies nothing itself.
 */
export function ConsoleVerifyScreen() {
  const [files, setFiles] = useState<
    Partial<Record<VerifyFileField, Array<string>>>
  >({});
  // The input chosen from the input folder, by name, in place of files.input.
  const [inputFolderFile, setInputFolderFile] = useState<string>();
  const [choosing, setChoosing] = useState<
    VerifyFileField | typeof INPUT_FOLDER_SLOT
  >();
  const {
    listing: inputListing,
    refreshing: inputsRefreshing,
    read: readInputs,
    readAgain: readInputsAgain,
  } = useListing<JobInputsResult>();
  // Whether a separate input folder is mounted, as the last listing that
  // answered said, so a refresh in flight or one that fails keeps the choice
  // and its picker on screen.
  const [separateInputFolder, setSeparateInputFolder] = useState(false);
  const [ownFingerprint, setOwnFingerprint] = useState("");
  const [partnerFingerprint, setPartnerFingerprint] = useState("");
  const [delimiterChoice, setDelimiterChoice] = useState(
    INITIAL_VERIFY_DELIMITER_CHOICE,
  );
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

  // The input step's listing, read to learn whether a separate input folder
  // is mounted and, when it is, to offer its files for the input.
  useEffect(() => {
    void readInputs(fetchJobInputs);
  }, [readInputs]);
  useEffect(() => {
    if (inputListing !== "loading" && inputListing.kind === "listing")
      setSeparateInputFolder(
        inputListing.listing.separateFromWorkingFolder === true,
      );
  }, [inputListing]);
  function setFile(field: VerifyFileField, subPath: Array<string> | undefined) {
    setFiles((held) => {
      const { [field]: _dropped, ...rest } = held;
      return subPath === undefined ? rest : { ...rest, [field]: subPath };
    });
    if (field === "input") setInputFolderFile(undefined);
    setChoosing(undefined);
    setView(undefined);
    chooseButtons.current[field]?.focus();
  }

  function chooseInputFolderFile(name: string) {
    setFiles(({ input: _dropped, ...rest }) => rest);
    setInputFolderFile(name);
    setChoosing(undefined);
    setView(undefined);
    chooseButtons.current.input?.focus();
  }

  const delimiter = verifyCsvDelimiter(delimiterChoice);
  const record = files.record;
  const inputChosen =
    files.input !== undefined || inputFolderFile !== undefined;
  const oneCsvChosen = inputChosen !== (files.result !== undefined);
  const missingLine = oneCsvChosen
    ? "Choose both your input and your result, or neither."
    : record === undefined
      ? "Choose the exchange record or signed receipt to verify."
      : inputChosen && !delimiter.ok
        ? "To verify, enter the field separator your file uses."
        : undefined;
  const canVerify = missingLine === undefined && !running;
  const checkingLine = running ? "Checking..." : "";
  const inputsLine = missingLine ?? "Ready to verify.";
  const spokenInputsLine = useSettledAfterTyping(inputsLine);

  async function verify() {
    if (record === undefined) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setRunning(true);
    setChoosing(undefined);
    setView(undefined);
    const outcome = await postConsoleVerify(
      consoleVerifyRequest({
        files: { ...files, record },
        inputFolderFile,
        ownFingerprint,
        partnerFingerprint,
        delimiter,
      }),
      controller.signal,
    );
    if (controller.signal.aborted) return;
    inFlight.current = undefined;
    setView(consoleVerifyView(outcome, inputFolderFile !== undefined));
    setRunning(false);
  }

  return (
    <WorkShell>
      <h1>Verify an exchange record</h1>
      <p className={`${styles.small} ${styles.sub}`}>
        {separateInputFolder
          ? "Choose the files from your working folder, and your input from your input folder or your working folder."
          : "Choose the files from your working folder."}{" "}
        The console runs alcove record verify on them, as on the command line.
      </p>
      <Stack gap="lg" mt="md">
        {VERIFY_SLOT_ORDER.map((field) => {
          const chosen = files[field];
          const chosenText =
            field === "input" && inputFolderFile !== undefined
              ? `${sanitizeForDisplay(inputFolderFile)} (input folder)`
              : chosen === undefined
                ? "None chosen"
                : sanitizeForDisplay(chosen.join("/"));
          const offerInputFolder = field === "input" && separateInputFolder;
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
                  {chosenText}
                </Text>
                {offerInputFolder && (
                  <Button
                    size="xs"
                    variant="default"
                    aria-label={`Choose from your input folder: ${label}`}
                    aria-describedby={`${hintId} ${chosenId}`}
                    disabled={running}
                    onClick={() => {
                      setChoosing(INPUT_FOLDER_SLOT);
                      void readInputs(fetchJobInputs);
                    }}
                  >
                    Choose from input folder
                  </Button>
                )}
                <Button
                  ref={(element) => {
                    chooseButtons.current[field] = element;
                  }}
                  size="xs"
                  variant="default"
                  aria-label={
                    offerInputFolder
                      ? `Choose from your working folder: ${label}`
                      : `Choose: ${label}`
                  }
                  aria-describedby={`${hintId} ${chosenId}`}
                  disabled={running}
                  onClick={() => setChoosing(field)}
                >
                  {offerInputFolder ? "Choose from working folder" : "Choose"}
                </Button>
                {(chosen !== undefined ||
                  (field === "input" && inputFolderFile !== undefined)) && (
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
              {offerInputFolder && choosing === INPUT_FOLDER_SLOT && (
                <InputFolderPicker
                  listing={inputListing}
                  refreshing={inputsRefreshing}
                  onRefresh={() => void readInputsAgain(fetchJobInputs)}
                  onSelect={chooseInputFolderFile}
                />
              )}
            </div>
          );
        })}
        <PartyFingerprintFields
          own={{
            value: ownFingerprint,
            onChange: (value) => {
              setOwnFingerprint(value);
              setView(undefined);
            },
            description:
              "Optional. Checks your signature on a signed receipt. Left empty, your signing key is used.",
          }}
          partner={{
            value: partnerFingerprint,
            onChange: (value) => {
              setPartnerFingerprint(value);
              setView(undefined);
            },
            description:
              "Optional. Checks your partner's signature on a signed receipt. The one in your configuration is used only when both boxes are empty.",
          }}
          disabled={running}
        />
        {inputChosen && (
          <CsvDelimiterField
            choice={delimiterChoice}
            leadingOption={CONFIGURED_CSV_DELIMITER_OPTION}
            disabled={running}
            onChange={(choice) => {
              setDelimiterChoice(choice);
              setView(undefined);
            }}
          />
        )}
      </Stack>
      <div className={styles.workFoot}>
        <BusyButton
          busy={running}
          disabled={!canVerify}
          onClick={() => void verify()}
        >
          Verify
        </BusyButton>
        {/* Two regions, so that the inputs' line is not spoken again over the
            verdict as the check ends. */}
        <VisuallyHidden role="status" data-testid="inputs-announcement">
          {spokenInputsLine}
        </VisuallyHidden>
        <VisuallyHidden role="status" data-testid="checking-announcement">
          {checkingLine}
        </VisuallyHidden>
        <p className={styles.statusLine} data-testid="verify-status">
          {checkingLine || inputsLine}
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
              <Text size="sm" style={{ whiteSpace: "pre-line" }}>
                {view.message}
              </Text>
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
