import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import {
  Alert,
  Box,
  Button,
  Checkbox,
  Collapse,
  Group,
  Radio,
  Stack,
  Text,
  Textarea,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { isBareSftpHost } from "@alcove/connection-settings/sftpUrl";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  SftpFolderField,
  SftpPortField,
  SftpServerAddressField,
  SftpServerFingerprintField,
  SftpUsernameField,
  SplitDirectoryField,
} from "@components/SftpServerFields";
import { BusyButton } from "@components/BusyButton";
import { FocusedAlert } from "@components/FocusedAlert";
import { focusNotMovedFrom } from "@components/focusWhenGone";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import {
  probeSftpHostKey,
  putSftpConnection,
} from "@psi/jobClient/sftpAuthoringClient";
import { sftpPortError } from "@psi/sftpServerFields";

import styles from "@styles/app.module.css";

import {
  READ_FINGERPRINT_LABEL,
  buildAuthoringRequest,
  passphraseChosen,
  sameSftpServer,
  savedFingerprintsHeld,
  sftpDirectoriesMismatch,
  sftpFieldsBlankedByPrefill,
  sftpFormErrors,
  withFingerprintsOfItsServer,
  withLocatorDirectories,
  withPastedAddress,
} from "./sftpConnectionForm";
import { CredentialSourceField } from "./CredentialSourceField";

import type {
  KeptCredential,
  SftpAcceptInvitation,
  SftpConnectionFormValues,
  SftpDirectoriesMismatch,
  SftpFormError,
  SftpFormField,
  SftpFormWithHeldFingerprints,
} from "./sftpConnectionForm";
import type {
  ProbePeerAnswer,
  ProbePeerAnswerShape,
  ProbeSftpHostKeyResult,
} from "@psi/jobClient/sftpAuthoringClient";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

/**
 * Which host-key confirmation ceremony the probe presents. Both paths pin the
 * fingerprint identically; only the warning weight differs. `direct` (the
 * direct-exchange path, where the host key is the ONLY protection) gets an
 * alert-weight interstitial and an explicit out-of-band-checked affirmation gating
 * fill; `exchange` (invitation and accept) gets the lighter comparison question
 * plus the reconciliation note.
 */
export type ProbeCeremony = "exchange" | "direct";

/** What the form says once a changed address or port took the fingerprint it
 * opened with out of the field. */
export const FINGERPRINT_OF_ANOTHER_SERVER =
  "The saved fingerprint was removed: it belongs to the server address and " +
  "port you changed. Enter the new server's fingerprint.";

/**
 * The console's SFTP connection authoring form, shared by both the invite side
 * ({@link SftpConnectionCard}) and the accept side
 * ({@link AcceptorSftpConnectionCard}). It drives `PUT /api/jobs/sftp` from a
 * credential source.
 *
 * When `invitation` is supplied (the accept side), the host, port, and
 * directories start from the partner's invitation and stay editable: what the
 * form saves is the connection the exchange uses. Where its directories cannot
 * meet the invitation's, a warning offers the invitation's directories in one
 * click. No invitation field can ever flow into the username, credential, or
 * fingerprint: those start empty, or as the operator's own saved connection
 * holds them.
 */
export function SftpAuthoringForm({
  initial,
  isEdit,
  onWindows,
  invitation,
  probeCeremony = "exchange",
  directExchange = false,
  openedFile,
  onAuthored,
  onCancel,
}: {
  initial: SftpConnectionFormValues;
  /** Editing an existing connection (everything but its sign-in method and
   * credential is prefilled), as opposed to authoring a fresh one. */
  isEdit: boolean;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  /** The accepted invitation (accept side), whose directories the warning
   * compares against and its one click restores. Undefined on the invite side. */
  invitation?: SftpAcceptInvitation;
  /** The host-key confirmation ceremony the probe presents (default `exchange`). */
  probeCeremony?: ProbeCeremony;
  /** Hold the connection to what a direct exchange's command line can state:
   * one fingerprint, and a remote directory its `sftp://` URL can name. */
  directExchange?: boolean;
  /** Edit the connection of an opened configuration: the form hands its values
   * to `onUse` for the page's next save instead of saving them itself, and
   * keeps the credential the file names where none is chosen. */
  openedFile?: {
    kept: KeptCredential;
    onUse: (values: SftpConnectionFormValues) => void;
  };
  onAuthored?: (connection: SftpConnectionProjection) => void;
  onCancel: () => void;
}) {
  const [opened] = useState<SftpConnectionFormValues>(initial);
  const [{ values, held }, setForm] = useState<SftpFormWithHeldFingerprints>({
    values: initial,
    held: [],
  });
  const formRef = useRef<HTMLDivElement>(null);
  // The errors the last press of Save found. One is shown until its field no
  // longer has it, and a new one waits for the next press, so none appears
  // while a value is being typed. None is an alert: the first takes the focus,
  // which reads it, and an alert would cut that off.
  const [raised, setRaised] = useState<ReadonlyArray<SftpFormError>>([]);
  const [focusError, setFocusError] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(initial.port !== "");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const submitErrorRef = useRef<HTMLDivElement>(null);
  const pressedSaveRef = useRef<Element>(null);
  useEffect(() => {
    if (submitError !== undefined && focusNotMovedFrom(pressedSaveRef.current))
      submitErrorRef.current?.focus();
  }, [submitError]);
  const separateFolders = values.outboundDirectory !== undefined;

  // Revealing the form leaves keyboard focus on document.body; send it to the
  // first field to fill so a keyboard or screen-reader user lands in the form,
  // matching the console's heading-focus discipline. On the accept side a
  // pre-filled server leaves the username first.
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const usernameFirst = invitation !== undefined && initial.host.trim() !== "";
  useEffect(() => {
    firstFieldRef.current?.focus();
  }, []);

  // Focus returns here after a probed fingerprint fills the field, so a keyboard
  // or screen-reader user lands back on the pin they just set.
  const fingerprintRef = useRef<HTMLInputElement>(null);

  // Where the probe reads from: the operator's own host/port fields once they
  // are a bare host and a valid port. A stale target must never fill a pin, so
  // the probe clears a presented result when this changes.
  const probeTarget = probeTargetOf(values);
  const directoriesMismatch =
    invitation === undefined
      ? undefined
      : sftpDirectoriesMismatch(values, invitation);

  const errors = sftpFormErrors(values, directExchange, openedFile?.kept);
  const shownErrors = errors.filter((error) =>
    raised.some(
      ({ field, message }) =>
        field === error.field && message === error.message,
    ),
  );
  if (shownErrors.length < raised.length) setRaised(shownErrors);
  const fieldError = (field: SftpFormField): string | undefined =>
    shownErrors.find((error) => error.field === field)?.message;

  useEffect(() => {
    if (!focusError) return;
    setFocusError(false);
    formRef.current
      ?.querySelector<HTMLElement>("[aria-invalid=true], [data-field-error]")
      ?.focus();
  }, [focusError]);

  const update = (patch: Partial<SftpConnectionFormValues>): void => {
    setForm((current) => ({
      ...current,
      values: { ...current.values, ...patch },
    }));
    setSubmitError(undefined);
  };
  const updateServer = (
    change: (current: SftpConnectionFormValues) => SftpConnectionFormValues,
  ): void =>
    setForm((current) =>
      withFingerprintsOfItsServer(current, change(current.values), opened),
    );
  const fingerprintRemoved =
    savedFingerprintsHeld(held, opened).length > 0 &&
    values.hostKeyFingerprint.trim() === "" &&
    !sameSftpServer(values, opened);
  const removalAnnouncement = useDeferredAnnouncement(
    fingerprintRemoved ? FINGERPRINT_OF_ANOTHER_SERVER : "",
  );

  async function submit(): Promise<void> {
    if (errors.length > 0) {
      setRaised(errors);
      // The port is under the Advanced section, which opens to show its error.
      if (errors.some(({ field }) => field === "port")) setAdvancedOpen(true);
      setFocusError(true);
      return;
    }
    if (openedFile !== undefined) {
      openedFile.onUse(values);
      return;
    }
    const body = buildAuthoringRequest(values, directExchange);
    if (body === undefined) return;
    setSubmitting(true);
    setSubmitError(undefined);
    const result = await putSftpConnection(body);
    setSubmitting(false);
    if (result.kind === "ok") {
      onAuthored?.(result.connection);
      return;
    }
    setSubmitError(
      result.kind === "invalid"
        ? result.message
        : result.kind === "tooLarge"
          ? "The connection details are too large."
          : "The connection could not be saved. Check that the console is reachable, then try again.",
    );
  }

  return (
    <Stack ref={formRef} gap="sm" mt="xs">
      {isEdit && (
        <Text size="sm" c="dimmed">
          Choose the sign-in method and credential again.
        </Text>
      )}
      {openedFile !== undefined && (
        <Text size="sm" c="dimmed">
          The credential and key passphrase your alcove.yaml names are kept
          unless you choose others. Choosing another credential removes the
          file&apos;s key passphrase, so choose the new key&apos;s passphrase
          too if it has one.
        </Text>
      )}
      {invitation !== undefined && !isEdit && (
        <Text size="sm" c="dimmed">
          The server and folder start as your partner&apos;s invitation names
          them. Change any that differ for your account: the exchange uses what
          you save.
          {sftpFieldsBlankedByPrefill(invitation.locator).some(
            (field) => initial[field]?.trim() === "",
          ) &&
            " A field is blank because the invitation's value for it has a character this form cannot fill in. Type that value from the invitation your partner sent."}
        </Text>
      )}
      <SftpServerAddressField
        ref={usernameFirst ? undefined : firstFieldRef}
        required
        value={values.host}
        error={fieldError("host")}
        onChange={(host) => updateServer((current) => ({ ...current, host }))}
        onPastedAddress={(pasted) =>
          updateServer((current) => withPastedAddress(current, pasted))
        }
      />
      <SftpUsernameField
        ref={usernameFirst ? firstFieldRef : undefined}
        description="The account you sign in as on the SFTP server."
        required
        value={values.username}
        error={fieldError("username")}
        onChange={(username) => update({ username })}
      />
      <SftpFolderField
        separate={separateFolders}
        description={
          separateFolders
            ? undefined
            : "Optional. The folder on the server both parties exchange through."
        }
        required={separateFolders}
        value={values.remoteDirectory}
        error={fieldError("remoteDirectory")}
        onChange={(remoteDirectory) => update({ remoteDirectory })}
      />
      <SplitDirectoryField
        value={values.outboundDirectory}
        error={fieldError("outboundDirectory")}
        required
        onChange={(outboundDirectory) => update({ outboundDirectory })}
      />
      {invitation !== undefined && directoriesMismatch !== undefined && (
        <DirectoriesMismatchWarning
          mismatch={directoriesMismatch}
          onUseInvitation={() => {
            update(withLocatorDirectories(values, invitation.locator));
          }}
        />
      )}
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="fingerprint-removed-announcement"
      >
        {removalAnnouncement}
      </VisuallyHidden>
      {fingerprintRemoved && (
        <Text size="sm">{FINGERPRINT_OF_ANOTHER_SERVER}</Text>
      )}
      <SftpServerFingerprintField
        ref={fingerprintRef}
        description={
          directExchange
            ? "Ask whoever runs the SFTP server for it. It starts with SHA256:."
            : "Ask whoever runs the SFTP server for it. It starts with SHA256:. While the server's key is being changed, enter each fingerprint it may present, separated by commas."
        }
        required
        value={values.hostKeyFingerprint}
        error={fieldError("hostKeyFingerprint")}
        onChange={(hostKeyFingerprint) => update({ hostKeyFingerprint })}
      />

      <HostKeyProbe
        host={probeTarget.host}
        port={probeTarget.port}
        disabledReason={probeTarget.disabledReason}
        ceremony={probeCeremony}
        onUse={(fingerprint) => {
          update({ hostKeyFingerprint: fingerprint });
          fingerprintRef.current?.focus();
        }}
      />

      <CredentialField
        values={values}
        error={fieldError("credential")}
        passphraseError={fieldError("passphrase")}
        keyboardInteractiveError={fieldError("keyboardInteractive")}
        onWindows={onWindows}
        onChange={update}
      />

      <div>
        <Button
          variant="subtle"
          size="compact-sm"
          onClick={() => setAdvancedOpen((open) => !open)}
          aria-expanded={advancedOpen}
        >
          {advancedOpen ? "Hide advanced" : "Advanced"}
        </Button>
        {/* No transition: Save focuses the port in the render that opens this,
            and an animated Collapse still hides it then. */}
        <Collapse expanded={advancedOpen} transitionDuration={0}>
          <Box mt="xs">
            <SftpPortField
              value={values.port}
              error={fieldError("port")}
              onChange={(port) => {
                updateServer((current) => ({ ...current, port }));
                setSubmitError(undefined);
              }}
            />
          </Box>
        </Collapse>
      </div>

      {submitError !== undefined && (
        <FocusedAlert
          ref={submitErrorRef}
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title="Could not save the connection"
        >
          {submitError}
        </FocusedAlert>
      )}

      <Group gap="sm">
        <BusyButton
          busy={submitting}
          onClick={(event) => {
            pressedSaveRef.current = event.currentTarget;
            void submit();
          }}
        >
          {openedFile === undefined ? "Save connection" : "Use this connection"}
        </BusyButton>
        <Button variant="default" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
      </Group>
    </Stack>
  );
}

/** The title of {@link DirectoriesMismatchWarning}. */
export const SFTP_DIRECTORIES_MISMATCH_TITLE =
  "Your folders cannot meet your partner's";

/** What {@link DirectoriesMismatchWarning} says for a mismatch. */
export function sftpDirectoriesMismatchMessage(
  mismatch: SftpDirectoriesMismatch,
): string {
  if (mismatch.kind === "one-against-pair")
    return mismatch.unfillable
      ? "Your partner reads from one folder and writes to another, so one " +
          "folder for both cannot meet theirs. A folder in the invitation has " +
          "a character this form does not fill in, so type the folder your " +
          "partner writes to and the folder you write to yourself."
      : "Your partner reads from one folder and writes to another, so one " +
          "folder for both cannot meet theirs.";
  if (mismatch.refused)
    return mismatch.unfillable
      ? "Your partner uses one folder for both directions and does not " +
          "keep its exchange files, so starting with separate folders will " +
          "be refused. Use one folder for both. The invitation's folder has " +
          "a character this form does not fill in, so type it yourself."
      : "Your partner uses one folder for both directions and does not " +
          "keep its exchange files, so starting with separate folders will " +
          "be refused. Use the invitation's folder, or one folder of yours " +
          "for both.";
  return mismatch.unfillable
    ? "Your partner uses one folder for both directions, so separate " +
        "folders cannot meet theirs. The invitation's folder has a character " +
        "this form does not fill in, so type it yourself."
    : "Your partner uses one folder for both directions, so separate " +
        "folders cannot meet theirs.";
}

/**
 * The accept side's warning where this party's SFTP directories are not the
 * kind the invitation names, with the one click that puts the invitation's
 * directories in their place where the form can fill them. It warns and
 * changes nothing until pressed.
 */
export function DirectoriesMismatchWarning({
  mismatch,
  onUseInvitation,
}: {
  mismatch: SftpDirectoriesMismatch;
  onUseInvitation: () => void;
}) {
  return (
    <Alert
      color="warn"
      icon={<IconAlertCircle aria-hidden />}
      title={SFTP_DIRECTORIES_MISMATCH_TITLE}
    >
      <Text size="sm">{sftpDirectoriesMismatchMessage(mismatch)}</Text>
      {!mismatch.unfillable && (
        <Button size="xs" variant="default" mt="xs" onClick={onUseInvitation}>
          {mismatch.kind === "one-against-pair"
            ? "Use the invitation's folders"
            : "Use the invitation's folder"}
        </Button>
      )}
    </Alert>
  );
}

/** The credential sub-section: the method radio (at-most-one primary at the
 * control level), where the credential comes from, and each method's companion --
 * the optional passphrase of a private key, taken as the credential is, and the
 * keyboard-interactive toggle for a password. */
function CredentialField({
  values,
  error,
  passphraseError,
  keyboardInteractiveError,
  onWindows,
  onChange,
}: {
  values: SftpConnectionFormValues;
  error: string | undefined;
  passphraseError: string | undefined;
  keyboardInteractiveError: string | undefined;
  onWindows: boolean;
  onChange: (patch: Partial<SftpConnectionFormValues>) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [passphrasePickerOpen, setPassphrasePickerOpen] = useState(false);
  const passphraseLabelId = useId();
  return (
    <Stack gap="xs">
      <Radio.Group
        label="How Alcove signs in"
        value={values.method}
        onChange={(value) =>
          onChange({
            method: value === "private_key" ? "private_key" : "password",
          })
        }
      >
        <Group gap="lg" mt={4}>
          <Radio value="password" label="Password" />
          <Radio value="private_key" label="Private key" />
        </Group>
      </Radio.Group>

      <CredentialSourceField
        source={values.source}
        error={error}
        errorTakesFocus
        onWindows={onWindows}
        pickerOpen={pickerOpen}
        onPickerOpen={() => setPickerOpen(true)}
        onPickerClose={() => setPickerOpen(false)}
        onChange={(source) => onChange({ source })}
      />

      {/* Each companion belongs to one sign-in method, but stays on screen while
          it holds a value the operator set under the other one: hiding it would
          make the blocking error point at a control that is not there. */}
      {(values.method === "private_key" ||
        passphraseChosen(values.passphrase)) && (
        <Stack gap="xs" role="group" aria-labelledby={passphraseLabelId}>
          <div>
            <Text size="sm" fw={500} id={passphraseLabelId}>
              Key passphrase
            </Text>
            <Text size="sm" c="dimmed">
              Optional. Choose one only if your private key is encrypted.
            </Text>
          </div>
          <CredentialSourceField
            source={values.passphrase}
            error={passphraseError}
            errorTakesFocus
            onWindows={onWindows}
            pickerOpen={passphrasePickerOpen}
            onPickerOpen={() => setPassphrasePickerOpen(true)}
            onPickerClose={() => setPassphrasePickerOpen(false)}
            onChange={(passphrase) => onChange({ passphrase })}
          />
        </Stack>
      )}

      {(values.method === "password" || values.keyboardInteractive) && (
        <Checkbox
          label="Answer the server's login prompts with this password"
          description="Only for a server that refuses the direct password method but asks for it as a prompt. The same password, sent a different way - it cannot answer a one-time code."
          checked={values.keyboardInteractive}
          aria-invalid={keyboardInteractiveError !== undefined}
          error={keyboardInteractiveError}
          onChange={(event) =>
            onChange({ keyboardInteractive: event.currentTarget.checked })
          }
        />
      )}
    </Stack>
  );
}

/**
 * Where the host-key probe reads from, and whether it is ready: the operator's
 * own fields, enabled only once the host is a bare address and the port (if
 * any) parses -- with a reason otherwise, so the operator knows what to fill
 * first.
 */
function probeTargetOf(values: SftpConnectionFormValues): {
  host?: string;
  port?: number;
  disabledReason?: string;
} {
  const host = values.host.trim();
  if (host === "") return { disabledReason: "Enter the server address first." };
  if (!isBareSftpHost(host))
    return {
      disabledReason:
        "Enter just the server address - not a full URL or login details.",
    };
  const portText = values.port.trim();
  if (portText === "") return { host };
  if (sftpPortError(portText) !== undefined)
    return { disabledReason: "Enter a valid port first." };
  return { host, port: Number(portText) };
}

type ProbeState =
  | { phase: "idle" }
  | { phase: "probing" }
  | { phase: "presented"; fingerprint: string; keyType: string }
  | ({ phase: "error" } & ProbeErrorCopy);

/**
 * What the probe's polite region says in each phase: fixed sentences that
 * interpolate no value, a failure's with the sentences that give its reason
 * ({@link ProbeErrorCopy}), so the announced run is the console's own voice by
 * construction. The peer's own bytes stay on the visible surface below. A phase
 * change has to transit a distinct value: a region set to the text it already
 * holds has not changed, and a repeated outcome would be silent.
 */
const PROBE_ANNOUNCEMENT: Record<
  Exclude<ProbeState["phase"], "error">,
  string
> = {
  idle: "",
  probing: "Reading the fingerprint from the server...",
  presented:
    "The server presented a fingerprint. Compare it with the value whoever " +
    "runs the server published.",
};

function probeAnnouncement(state: ProbeState): string {
  return state.phase === "error"
    ? `Reading the fingerprint failed. ${state.spoken}${pasteReminder(state)}`
    : PROBE_ANNOUNCEMENT[state.phase];
}

/**
 * The probe-to-fill control BESIDE the fingerprint field: it reads the server's
 * presented host key and offers it for a COMPARISON against the value the server
 * operator published -- never as a trust judgement, and never replacing the
 * paste field. It only ever fills the same field a paste would (through the
 * caller's `onUse`), so no new submit path exists. The Direct ceremony is
 * heavier: an alert-weight interstitial and an out-of-band-checked affirmation
 * gate the fill.
 */
function HostKeyProbe({
  host,
  port,
  disabledReason,
  ceremony,
  onUse,
}: {
  /** The bare host to probe, or undefined when the target is not yet ready. */
  host: string | undefined;
  port: number | undefined;
  /** Why the probe is disabled (shown when `host` is undefined). */
  disabledReason: string | undefined;
  ceremony: ProbeCeremony;
  onUse: (fingerprint: string) => void;
}) {
  const [state, setState] = useState<ProbeState>({ phase: "idle" });
  const [outOfBandChecked, setOutOfBandChecked] = useState(false);
  const presentedRef = useRef<HTMLDivElement>(null);
  // Names the presented panel from its own visible lead line, so the panel that
  // focus lands on has something to say for itself.
  const presentedLabelId = useId();
  const announcement = useDeferredAnnouncement(probeAnnouncement(state));
  // Dismissing the presented result unmounts its focused button, so focus is
  // returned to the probe trigger (mirroring the fill path, which sends focus to
  // the fingerprint field). The flag arms the restoration for the idle render the
  // trigger mounts in; a target change that also resets to idle does not set it.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreTriggerFocusRef = useRef(false);
  // Bumped on every new probe AND on every target change, so a result that
  // resolves after its target changed (or after a newer probe started) is
  // discarded -- a stale observation must never fill a pin for a different target.
  const seqRef = useRef(0);

  useEffect(() => {
    seqRef.current += 1;
    setState({ phase: "idle" });
    setOutOfBandChecked(false);
  }, [host, port]);

  // Focus only: the polite region above is what announces. The trigger keeps
  // the focus while the probe runs and after a failure, and takes it where the
  // press left it on nothing, as in Safari. A presented result takes it in the
  // trigger's place, so a keyboard user can act on it, and a dismiss back to
  // idle, which unmounts its own focused button, gives it back. A layout effect,
  // so it comes before the heading a removed BusyButton gives the focus to.
  useLayoutEffect(() => {
    const restoreTrigger = restoreTriggerFocusRef.current;
    restoreTriggerFocusRef.current = false;
    if (!focusNotMovedFrom(triggerRef.current)) return;
    if (state.phase === "presented") presentedRef.current?.focus();
    else if (
      state.phase === "error" ||
      (state.phase === "idle" && restoreTrigger)
    )
      triggerRef.current?.focus();
  }, [state.phase]);

  async function runProbe(): Promise<void> {
    if (host === undefined) return;
    const seq = (seqRef.current += 1);
    setOutOfBandChecked(false);
    setState({ phase: "probing" });
    const result = await probeSftpHostKey(host, port);
    // Discard a superseded result (the target changed, or a newer probe started).
    if (seqRef.current !== seq) return;
    setState(
      result.kind === "ok"
        ? {
            phase: "presented",
            fingerprint: result.fingerprint,
            keyType: result.keyType,
          }
        : { phase: "error", ...probeErrorCopy(result) },
    );
  }

  return (
    // The marker names the whole probe result as one region: the accessibility
    // properties this surface has -- the peer's bytes staying out of the
    // announced run and last in the result -- are properties of everything
    // below, so their tests anchor on it and fail by name if it goes.
    <Stack gap={4} data-testid="probe-result">
      {/* The probe's one announcing channel: a stable polite region, mounted in
          every phase and first in the result, so a settle reaches assistive tech
          as an empty -> non-empty transition of a region it is already
          observing. Nothing below it announces. */}
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="probe-announcement"
      >
        {announcement}
      </VisuallyHidden>
      {state.phase === "presented" ? (
        <div
          ref={presentedRef}
          tabIndex={-1}
          role="group"
          aria-labelledby={presentedLabelId}
          className={styles.callout}
          style={{ outline: "none" }}
        >
          <Stack gap="xs">
            <div>
              <Text size="sm" fw={500} id={presentedLabelId}>
                The server presented this fingerprint:
              </Text>
              <Text
                size="sm"
                className={`${styles.mono} ${styles.wrapLongText}`}
              >
                {state.fingerprint}
              </Text>
              <Text size="sm" c="dimmed">
                Key type: {sanitizeForDisplay(state.keyType)}
              </Text>
            </div>
            <Text size="sm">
              Does this match the fingerprint whoever runs the server published?
              This console read it over the same connection the exchange will
              use - it cannot vouch for it.
            </Text>
            {ceremony === "direct" ? (
              <>
                <Alert
                  role="note"
                  color="warn"
                  icon={<IconAlertCircle aria-hidden />}
                  title="This host key is the only thing protecting your records"
                >
                  On this path the server&apos;s host key is the only thing
                  protecting your records - there is no shared secret and no
                  separate encryption. Verify this fingerprint against a value
                  published somewhere other than this connection.
                </Alert>
                <Checkbox
                  checked={outOfBandChecked}
                  onChange={(event) =>
                    setOutOfBandChecked(event.currentTarget.checked)
                  }
                  label="I checked this fingerprint against a source other than this connection"
                />
              </>
            ) : (
              <Text size="xs" c="dimmed">
                When the exchange runs, both parties&apos; consoles also compare
                the fingerprint each observed and warn on a mismatch.
              </Text>
            )}
            <Group gap="sm">
              <Button
                size="xs"
                disabled={ceremony === "direct" && !outOfBandChecked}
                onClick={() => {
                  onUse(state.fingerprint);
                  setState({ phase: "idle" });
                  setOutOfBandChecked(false);
                }}
              >
                Use this fingerprint
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  restoreTriggerFocusRef.current = true;
                  setState({ phase: "idle" });
                }}
              >
                Dismiss
              </Button>
            </Group>
          </Stack>
        </div>
      ) : (
        <>
          <div>
            <BusyButton
              ref={triggerRef}
              variant="subtle"
              size="compact-sm"
              className={styles.wrapLabel}
              busy={state.phase === "probing"}
              disabled={host === undefined}
              onClick={() => void runProbe()}
            >
              {READ_FINGERPRINT_LABEL}
            </BusyButton>
            {host === undefined &&
              disabledReason !== undefined &&
              state.phase === "idle" && (
                <Text size="xs" c="dimmed">
                  {disabledReason}
                </Text>
              )}
          </div>
          {state.phase === "error" && (
            <>
              {/* Visible only: the Alert defaults to a live-region role, which
                  would announce this a second time, so the prop
                  displaces that default. The presentational role itself does
                  not apply -- ARIA's conflict resolution ignores it on an
                  element holding global aria-* attributes, which Mantine sets
                  here -- leaving a generic element with no live role, which the
                  stable-region test measures. */}
              <Alert
                color="error"
                role="presentation"
                icon={<IconAlertCircle aria-hidden />}
                title="Could not read the fingerprint"
              >
                {state.message}
                {pasteReminder(state)}
              </Alert>
              {state.peerExcerpt !== undefined && (
                <PeerBytesField excerpt={state.peerExcerpt} />
              )}
            </>
          )}
        </>
      )}
    </Stack>
  );
}

/**
 * The peer's own first bytes, rendered OUTSIDE the probe's announcing region and
 * last in the probe result, as a read-only field the console names -- a sibling
 * of the polite status region (never a descendant), named by a fixed label the
 * peer cannot write, and with no first-party text of the result following it.
 *
 * The value is the console's escaped excerpt verbatim: escaping it again would
 * double every backslash the console wrote, and the client boundary that admits
 * it ({@link ../psi/sftpAuthoringClient}) keeps it printable ASCII, so the bytes
 * cannot open a line of their own inside the field.
 */
function PeerBytesField({ excerpt }: { excerpt: string }) {
  return (
    <Textarea
      label="Bytes that answered the port"
      readOnly
      autosize
      value={excerpt}
      classNames={{ input: `${styles.mono} ${styles.peerBytes}` }}
    />
  );
}

/** What the console says about a peer that answered the port with something
 * other than an SSH identification string, one sentence per recognized shape.
 * Worded as what the first bytes were rather than as a verdict on what the peer
 * is: the read is bounded, and a real SSH server whose banner outruns that bound
 * reads the same way (the caveat {@link probePeerAnswerCopy} appends). */
const PROBE_PEER_ANSWER_SHAPE_COPY: Record<ProbePeerAnswerShape, string> = {
  http:
    "Something answered that port with an HTTP response rather than an SSH " +
    "identification string - most likely a web server, or a proxy or gateway " +
    "intercepting the port.",
  "tls-alert":
    "Something answered that port with a TLS alert record rather than an SSH " +
    "identification string - most likely a service speaking TLS, or a " +
    "TLS-terminating proxy.",
  unrecognized:
    "Something answered that port with bytes that are not an SSH " +
    "identification string - most likely something other than an SSH server.",
};

/**
 * The alert's copy for a probe that did not yield a fingerprint: the console's
 * own sentences, and separately the peer's own first bytes when the console
 * diagnosed what answered. `peerExcerpt` is a fragment of its own rather than
 * composed into `message`, because it is rendered outside the alert entirely
 * ({@link PeerBytesField}) -- inside the alert it would read as the console's
 * own guidance, beside the very field it tells the operator to paste into.
 */
interface ProbeErrorCopy {
  message: string;
  /** What the announcing region says for `message`: a sentence fixed in this
   * repository, holding no value from outside it. */
  spoken: string;
  peerExcerpt?: string;
  /** The failure would stop an exchange too, so the sentence that the
   * fingerprint can still be pasted is left out. */
  pastingDoesNotHelp?: true;
}

const PASTE_REMINDER = " You can still paste the fingerprint above.";

function pasteReminder(copy: ProbeErrorCopy): string {
  return copy.pastingDoesNotHelp === true ? "" : PASTE_REMINDER;
}

/** The copy of a failure whose sentence is fixed here, spoken as it is shown. */
function spokenAsShown(message: string): ProbeErrorCopy {
  return { message, spoken: message };
}

/**
 * The operator-facing account of what answered the port, for an unreachable
 * probe the console diagnosed: the guided operator is the likeliest to sit
 * behind an intercepting middlebox, and "unreachable" alone would send them to
 * check an address that is right.
 *
 * The excerpt is a fragment the peer chose, arriving bounded and escaped from
 * the console; it is passed through verbatim to {@link PeerBytesField} --
 * escaping it again would double every backslash the console already wrote.
 *
 * @internal exported for the copy test
 */
export function probePeerAnswerCopy(answer: ProbePeerAnswer): ProbeErrorCopy {
  if (answer.kind === "connectionsRefused")
    return spokenAsShown(
      `${failureCauseSentence({ kind: "sftp-connections-refused" })} ` +
        SFTP_CONNECTIONS_REFUSED_REMEDY,
    );
  if (answer.kind === "closedUnanswered")
    return spokenAsShown(
      "The server accepted the connection and then closed it without " +
        "identifying itself. An SSH server sends its identification string " +
        "first, so the connection was most likely stopped in front of the " +
        "server - a firewall or gateway that does not allow this machine's " +
        "address is the usual cause. Ask whoever administers the server " +
        "whether this machine may reach the SFTP port.",
    );
  if (answer.kind === "noSharedKeyExchange")
    return {
      ...spokenAsShown(
        "An SSH server answered, but it shares no key exchange method with " +
          "Alcove, so its fingerprint could not be read. Check that the " +
          "address and port are the right ones. If they are, ask whoever " +
          "administers the server to enable ecdh-sha2-nistp256 or " +
          "diffie-hellman-group14-sha256.",
      ),
      pastingDoesNotHelp: true,
    };
  if (answer.kind === "noSharedHostKeyType")
    return {
      ...spokenAsShown(
        "An SSH server answered, but it shares no host key type with Alcove, " +
          "so its fingerprint could not be read. Check that the address and " +
          "port are the right ones. If they are, ask whoever administers the " +
          "server to add an ECDSA or RSA host key.",
      ),
      pastingDoesNotHelp: true,
    };
  return {
    ...spokenAsShown(
      `${PROBE_PEER_ANSWER_SHAPE_COPY[answer.shape]} Check that the address ` +
        "and port name the SFTP service, and that no proxy stands in front " +
        "of them. An SSH server with a long banner, or one that identifies " +
        "itself late, reads this way too. The first bytes it sent are shown " +
        "below.",
    ),
    peerExcerpt: answer.excerpt,
  };
}

/** The operator-facing copy for a probe that did not yield a fingerprint. Each
 * kind names its own cause; the caller appends the reminder that the fingerprint
 * can be pasted, except where pasting does not help. */
function probeErrorCopy(result: ProbeSftpHostKeyResult): ProbeErrorCopy {
  switch (result.kind) {
    case "invalid":
      return {
        message: result.message,
        spoken: "The console refused the server address or port.",
      };
    case "busy":
      return spokenAsShown(
        "Another read is already running; wait a moment and try again.",
      );
    case "unreachable":
      // A probe the console diagnosed says what answered instead; without one
      // the address really is all there is to check.
      return result.peerAnswer !== undefined
        ? probePeerAnswerCopy(result.peerAnswer)
        : spokenAsShown(
            "Could not reach the server to read its fingerprint. Check the " +
              "address and that the server is reachable.",
          );
    case "timeout":
      return spokenAsShown("Reading the fingerprint took too long. Try again.");
    case "disabled":
      return spokenAsShown(
        "Reading the fingerprint from the server is not available here.",
      );
    case "ok":
    case "error":
      return spokenAsShown(
        "Could not read the fingerprint from the server. Try again.",
      );
  }
}
