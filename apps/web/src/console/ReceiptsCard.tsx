import { useEffect, useId, useRef, useState } from "react";

import {
  Alert,
  Button,
  Checkbox,
  CopyButton,
  Group,
  NativeSelect,
  Stack,
  Text,
  Textarea,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";

import { MAX_TOKEN_MAX_AGE_DAYS } from "@alcove/connection-settings/connection";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { resolveSigningFingerprint } from "@psi/jobClient/signingIdentityClient";
import { useRequestGeneration } from "@utils/requestGeneration";

import {
  IDENTITY_MISSING_PROBLEM,
  MAX_AGE_DAYS_LABEL,
  MAX_AGE_FIELD_NAME,
  MAX_AGE_LABEL,
  NEW_IDENTITY_ARGS,
  RETENTION_NOTE_LABEL,
  RETENTION_NOTE_NOTICE,
  RETENTION_NOTE_PLACEHOLDER,
  SIGNING_IDENTITY_DIVERGENCE_POINTER,
  defaultKeyFolderMayBeShared,
  defaultKeyFolderPlace,
  fingerprintCommand,
  fingerprintRequestProblem,
  identityRegenerationNotice,
  maxAgeCadenceNote,
  openExchangeSharesKeyFolder,
  partnerFingerprintStatement,
  putKeyFileStep,
  readKeyFile,
  receiptsAdvisories,
  receiptsProblems,
  receiptsSummary,
  receiptsWithField,
  receiptsWithResolvedIdentity,
  sharedFolderReportAwaited,
  signingFolderRemedy,
  signingIdentityDivergence,
  signingKeyFolderShown,
  signingKeyInUse,
} from "@psi/receiptsModel";
import { commandBelow } from "@psi/oneOffCommand";
import { maxAgeDaysError } from "@psi/tokenMaxAge";
import styles from "@styles/app.module.css";

import {
  afterRegionEmptied,
  useSpokenAfterOthers,
} from "../components/useDeferredAnnouncement";
import { BusyButton } from "../components/BusyButton";
import { DisclosureSection } from "../components/DisclosureSection";
import { NamedStepNumberInput } from "../components/NamedStepNumberInput";
import { SpokenAlert } from "../components/SpokenAlert";
import { StatusRegion } from "../components/StatusRegion";

import { IN_PLACE_IDENTITY_WRITTEN_NOTICE } from "./mountedConfiguration";
import { OneOffCommandLines } from "./OneOffCommandLines";
import { SigningIdentityLocationField } from "./SigningIdentityLocationField";
import { cliMessageSentence } from "./consoleInvitationModel";

import type {
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
  SigningKeyInUse,
} from "@psi/receiptsModel";
import type { InPlaceSigningIdentityShown } from "./mountedConfiguration";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { JobSharedFolders } from "@alcove/console-job-api/intentSchemas";
import type { OneOffCommand } from "@psi/oneOffCommand";
import type { SigningFingerprintOutcome } from "@psi/jobClient/signingIdentityClient";
import type { SigningMode } from "@alcove/signing/signing";

/** The modes the configuration format has, in the order the reference lists
 * them. */
const MODE_CHOICES: Array<{ value: SigningMode; label: string }> = [
  { value: "none", label: "No receipt - the ordinary unsigned record only" },
  {
    value: "certificate",
    label: "Signed receipt both parties and an auditor can check",
  },
];

/** What the operator is told about a fingerprint attempt that did not produce a
 * value. Each names the remedy, since every one of them is recoverable. At the
 * default place the `refused` message holds the whole CLI exit-64 class,
 * unsplittable once stderr is discarded (`runSigningFingerprint` in
 * `jobs/signingIdentity.ts`); one member is a malformed `alcove.yaml` a partner
 * can write when the mount is also the synced folder, so the copy sends the
 * operator to read that file too. At any other location the messages name the
 * file, and the CLI's own reason where it refused it: the console only reads
 * there. */
function fingerprintFailureMessage(
  outcome: Exclude<SigningFingerprintOutcome, { kind: "ok" }>,
  key: SigningKeyInUse,
): FingerprintFailure {
  const { location, account, onWindows } = key;
  const picked = location?.mount === "secrets";
  const file = location === undefined ? "" : readKeyFile(location);
  const folder = defaultKeyFolderPlace(account);
  const putKeyFile =
    location?.mount === "configuration"
      ? [putKeyFileStep(location.identityFile)]
      : [];
  switch (outcome.kind) {
    case "absent": {
      const command = fingerprintCommand(key, NEW_IDENTITY_ARGS);
      const none = `There is no signing key at ${file}.`;
      if (command === undefined)
        return { message: [none, ...putKeyFile].join(" ") };
      return {
        message:
          `${none} Create the key at the command line with the ` +
          `${commandBelow(command)}, with NAME your name` +
          (picked ? " and FILE the file you picked" : "") +
          `, or ${picked ? "pick" : "copy there"} the file that already ` +
          "holds your key. Then show the fingerprint again.",
        command,
      };
    }
    case "refused": {
      const command = fingerprintCommand(key);
      if (location !== undefined)
        return {
          message: [
            `Your signing key could not be read from ${file}.`,
            cliMessageSentence(outcome.cliMessage ?? null),
            ...(command === undefined
              ? putKeyFile
              : [
                  `Fix that file, or ${picked ? "pick another one" : "put your signing key file there"}, ` +
                    "then show the fingerprint again.",
                ]),
          ].join(" "),
        };
      return {
        message:
          (account === undefined
            ? "Your signing key could not be created or read in your " +
              "working folder. Check that the folder is writable, that any " +
              "signing key already in it is intact, and that any " +
              "alcove.yaml there is valid YAML. If that folder"
            : "Your signing key could not be created or read in " +
              `${folder}. Check that the ` +
              "folder is writable, that any signing key already in it is " +
              "intact, and that any alcove.yaml in your working folder is " +
              "valid YAML. If your working folder") +
          " is also the " +
          "one your partner syncs into, the alcove.yaml may be theirs, so " +
          "read it before changing your own setup. An alcove.yaml your " +
          "partner wrote cannot move where your key is written or change " +
          "whose name it binds, because both are passed explicitly here. " +
          "Fix what you find and try again." +
          (command !== undefined
            ? ` The ${commandBelow(command)} prints the reason.`
            : ""),
        ...(command !== undefined ? { command } : {}),
      };
    }
    case "sharedFolder":
      return {
        message:
          `The console did not make a signing key: it would be in ${folder}, ` +
          "which a shared-folder exchange shares with your partner, who could " +
          `read it and sign as you. ${signingFolderRemedy(onWindows)}, then ` +
          "create the key.",
      };
    case "openExchange":
      return {
        message:
          "The console did not make a signing key. " +
          `${openExchangeSharesKeyFolder(folder)}, then create the key.`,
      };
    case "invalid":
      return { message: outcome.message };
    case "busy":
      return {
        message:
          "Another fingerprint request is still running. Try again in a moment.",
      };
    case "timeout":
      return {
        message:
          location !== undefined
            ? "Reading the signing key took too long and was stopped. Try again."
            : "Creating the signing key took too long and was stopped. Try again.",
      };
    case "disabled":
      return {
        message:
          "This build does not run exchanges here, so it has no signing key to create.",
      };
    case "error":
      return {
        message:
          location !== undefined
            ? "The signing key could not be read. Try again."
            : "The signing key could not be created or read. Try again.",
      };
  }
}

/** Why a fingerprint request produced no value, and the command its message
 * points to, where it names one. */
interface FingerprintFailure {
  message: string;
  command?: OneOffCommand;
}

/** A signing-key request the console has not answered yet. */
interface RunningRequest {
  answer: Promise<SigningFingerprintOutcome>;
  /** The identity-location key it reads a fingerprint at. */
  readsAt: string;
}

/**
 * The console's "Receipts and record keeping" card: whether this exchange
 * produces a third-party-verifiable signed receipt beside its ordinary record,
 * whose certificate it trusts, and the retention note filed with this party's
 * own record. Offered as a closed disclosure since an unsigned record fits a
 * first run and a signed receipt is for a partnered deployment that must prove
 * what both parties agreed to.
 *
 * The critical behavior lives in {@link receiptsModel}, not here; this
 * component owns only the in-flight fingerprint request and its failure
 * message, since those belong to this visit to the card, not to the exchange.
 *
 * The operator's choice of the signed receipt asks the console for the signing
 * key, before any run, since the invitation states its fingerprint. The request
 * drives the CLI's own `signing fingerprint` command, which is
 * create-or-reuse, so the button that sends it again shows the same value. A
 * draft that arrives with the mode on sends nothing until that button is
 * pressed, and neither does a choice where the exchange has no party name, the
 * file run in place names a signing key of its own, or the key would be made in
 * a folder shared with the partner or one the console cannot tell is not, its
 * shared folders being set wrongly ({@link defaultKeyFolderMayBeShared}); a
 * choice for the default location made before the console has reported its
 * shared folders is held until it does. A yes to the accept page's offer of
 * signed receipts (`chosenOnReview`) is that choice too, sent when the card is
 * shown, by the same rules.
 */
export function ReceiptsCard({
  draft,
  identity,
  runSyncsSharedFolder,
  rendezvous,
  openedFolderHoldsKeyFolder,
  maxAgeOffered = true,
  inPlaceSigningIdentity,
  partnerFingerprint,
  chosenOnReview = false,
  sharedFolderStops = 0,
  onMakingKey,
  onChange,
}: {
  draft: ReceiptsDraft;
  /** This exchange's `linkage_terms.identity` as the run will state it -- the
   * name, organization, and contact a NEW signing identity is bound to, and the
   * value a partner checks the certificate against. Blank until the operator
   * states it, which the fingerprint request then reports rather than binding an
   * empty identity. It is the terms value rather than a typed one because the
   * request binds it verbatim: a label the terms do not state is bound to a key
   * the run then refuses. */
  identity: string;
  /** Whether the run is a shared-folder (`filedrop`) one. On any other, only a
   * shared folder set or mounted for this console warns or withholds the key. */
  runSyncsSharedFolder: boolean;
  /** The console's rendezvous report, or undefined before it resolves (or off a
   * console build). It decides whether the identity-location advisory applies to
   * this deployment: see {@link receiptsAdvisories}. */
  rendezvous: JobRendezvousConfig | undefined;
  /** For a run over the shared folders an opened configuration names, whether
   * one of them is or holds the folder of the default key; undefined where the
   * run uses the console's own, which `rendezvous` describes. */
  openedFolderHoldsKeyFolder?: boolean;
  /** Whether the card offers the shared secret's maximum age: only where this
   * console runs the exchange, since only its run composes the setting. An
   * opened configuration the console saves back rather than runs keeps the one
   * its file states. */
  maxAgeOffered?: boolean;
  /** The identity a signed run of an opened configuration in place signs
   * with (`inPlaceSigningIdentityShown`): the card says where the file
   * names none that the run writes the one in use, and shows the file's own
   * path in its place where it names another. */
  inPlaceSigningIdentity?: InPlaceSigningIdentityShown;
  /** The partner fingerprint this run already holds, derived by the caller
   * from its source: the accepted invitation, or the opened configuration
   * while the run is of that file. Absent is a first contact. */
  partnerFingerprint?: ReceiptsPartnerFingerprint;
  /** The operator turned the signed receipt on at the accept page's review,
   * before this card was shown. */
  chosenOnReview?: boolean;
  /** Told whether a request that makes the missing key is running. */
  onMakingKey?: (making: boolean) => void;
  /** Counts the starts stopped over what was found of a changed shared
   * folder, each of which opens this card, since it can hold a warning about
   * the folder. */
  sharedFolderStops?: number;
  onChange: (draft: ReceiptsDraft) => void;
}) {
  const requestProblemId = useId();
  const keyOwedToReview =
    chosenOnReview &&
    draft.mode === "certificate" &&
    draft.ownFingerprint === undefined;
  const [open, setOpen] = useState(keyOwedToReview);
  const [stopsSeen, setStopsSeen] = useState(sharedFolderStops);
  if (sharedFolderStops !== stopsSeen) {
    setStopsSeen(sharedFolderStops);
    setOpen(true);
  }
  const [resolving, setResolving] = useState(false);
  const [failure, setFailure] = useState<FingerprintFailure>();
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  // At a picked location this is the name of the file the operator chose in the
  // browse, which admits any character but a control one or a separator, so it
  // is escaped where it renders below -- the browse's own listing escapes it the
  // same way.
  const [identityFileName, setIdentityFileName] = useState<string>();
  const [identityFolder, setIdentityFolder] = useState<string>();
  const [justCreated, setJustCreated] = useState(false);
  // The draft as of this render, so a resolved fingerprint merges into whatever
  // the operator has by the time it lands, not the draft captured at the button
  // press: `onChange` replaces the whole draft, and the request spawns a real
  // process on the console, so an edit made while it runs would otherwise be
  // undone by the resolution. The handlers below read this closure instead,
  // which holds the same value without depending on when it ran.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Set by the operator's own choice of the signed receipt and read once the
  // draft states that mode, so a draft that arrives with it on asks nothing.
  // It stays set while the report that choice needs is awaited.
  const signedReceiptJustChosen = useRef(false);
  // Superseded by every new request and by every change of mode or identity
  // location, so a fingerprint that resolves after the operator left
  // certificate mode or moved the identity is discarded: either change drops the
  // resolved fingerprint (`receiptsWithField`), and a late resolution must not
  // put back one read from a key the draft no longer names.
  const fingerprintRequests = useRequestGeneration();
  const identityLocationKey = JSON.stringify(draft.identityLocation ?? null);
  // The request the console is running, which it answers even once disowned.
  // It runs one at a time, so a later request takes this one's answer, or waits
  // for it, rather than being refused as busy.
  const running = useRef<RunningRequest>(undefined);
  // Defence in depth for a non-secure origin, where the clipboard API is absent
  // and the value is still selectable by hand. The typings promise it is always
  // there, which is why this check exists by design rather than as redundancy.
  const clipboardAvailable =
    typeof navigator !== "undefined" && Boolean(navigator.clipboard);
  const problems = receiptsProblems(draft, identity).filter(
    (problem) => !resolving || problem !== IDENTITY_MISSING_PROBLEM,
  );
  const advisories = receiptsAdvisories(
    draft,
    rendezvous,
    openedFolderHoldsKeyFolder,
    runSyncsSharedFolder,
  );
  const warnings = advisories.filter(
    (advisory) => advisory.severity === "warning",
  );
  const notices = advisories.filter((advisory) => advisory.severity === "info");
  const requestProblem = fingerprintRequestProblem(identity);
  const signingKey = signingKeyInUse(draft, rendezvous);
  const sharedFolders: JobSharedFolders | undefined = !runSyncsSharedFolder
    ? undefined
    : openedFolderHoldsKeyFolder === undefined
      ? "console"
      : "configuration";
  const partnerStatement = partnerFingerprintStatement(
    draft,
    partnerFingerprint,
  );
  const cadenceNote = maxAgeCadenceNote(draft);
  const fileNamesAnotherKey = inPlaceSigningIdentity?.kind === "file";
  const keyFolderMayBeShared =
    draft.identityLocation === undefined &&
    defaultKeyFolderMayBeShared(
      rendezvous,
      openedFolderHoldsKeyFolder,
      runSyncsSharedFolder,
    );
  // Only the console's report says where a key at the default location lands.
  const reportAwaited =
    draft.identityLocation === undefined &&
    sharedFolderReportAwaited(rendezvous);
  // Read by a choice's request after it waits behind an earlier one.
  const choiceWithheldRef = useRef(false);
  choiceWithheldRef.current =
    requestProblem !== undefined || fileNamesAnotherKey || keyFolderMayBeShared;
  // The host states what holds its step at the same moment.
  const spokenFailure = useSpokenAfterOthers(failure?.message ?? "");
  const makingKey =
    resolving &&
    draft.identityLocation === undefined &&
    draft.ownFingerprint === undefined;
  const divergent = signingIdentityDivergence(draft, identity) !== undefined;
  const regenerationNotice = identityRegenerationNotice(signingKey);
  const set = <TField extends keyof ReceiptsDraft>(
    field: TField,
    value: ReceiptsDraft[TField],
  ): void => onChange(receiptsWithField(draft, field, value));

  // The request state is about one identity in one visit to certificate mode,
  // so leaving the mode or moving the identity ends it: a failure the operator
  // left behind must not re-render as news on their next visit, and a request
  // still in flight is disowned here rather than left to strand a button in a
  // permanent loading state.
  useEffect(() => {
    fingerprintRequests.invalidate();
    setResolving(false);
    setFailure(undefined);
  }, [draft.mode, identityLocationKey, fingerprintRequests]);

  // An effect, so that StrictMode's second mount sends the choice again after
  // the first mount's request is disowned.
  useEffect(() => {
    if (keyOwedToReview) signedReceiptJustChosen.current = true;
  }, []);

  // Declared after the effect that ends the previous visit's request, which
  // would otherwise disown this one.
  useEffect(() => {
    if (!signedReceiptJustChosen.current || draft.mode !== "certificate")
      return;
    if (reportAwaited) return;
    signedReceiptJustChosen.current = false;
    if (choiceWithheldRef.current) return;
    void resolveFingerprint(true);
  });

  useEffect(() => {
    onMakingKey?.(makingKey);
    return () => onMakingKey?.(false);
  }, [makingKey, onMakingKey]);

  /** Send a request and hold it as the running one until it is answered.
   * `readsAt` is the location key it reads a fingerprint at. */
  function send(
    request: () => Promise<SigningFingerprintOutcome>,
    readsAt: string,
  ): Promise<SigningFingerprintOutcome> {
    const sent: RunningRequest = { answer: request(), readsAt };
    running.current = sent;
    void sent.answer.finally(() => {
      if (running.current === sent) running.current = undefined;
    });
    return sent.answer;
  }

  /** Show what a request that produced a value read off the identity. */
  function showIdentity(
    outcome: Extract<SigningFingerprintOutcome, { kind: "ok" }>,
  ): void {
    setIdentityFileName(outcome.identityFileName);
    setIdentityFolder(outcome.identityFolder);
    setJustCreated(outcome.created);
    onChange(
      receiptsWithResolvedIdentity(
        draftRef.current,
        outcome.fingerprint,
        outcome.boundIdentity,
      ),
    );
  }

  /** `onChoice` marks the request that choosing the signed receipt sends,
   * which is dropped after a wait where the card by then withholds it. */
  async function resolveFingerprint(onChoice = false): Promise<void> {
    const request = fingerprintRequests.next();
    setResolving(true);
    setFailure(undefined);
    const location = draftRef.current.identityLocation;
    const earlier = running.current;
    let outcome: SigningFingerprintOutcome;
    if (earlier !== undefined && earlier.readsAt === identityLocationKey)
      outcome = await afterRegionEmptied(earlier.answer);
    else {
      await earlier?.answer;
      if (!fingerprintRequests.isCurrent(request)) return;
      if (onChoice && choiceWithheldRef.current) {
        setResolving(false);
        return;
      }
      outcome = await afterRegionEmptied(
        send(
          () =>
            resolveSigningFingerprint(identity, {
              ...(location !== undefined ? { identityLocation: location } : {}),
              ...(sharedFolders !== undefined ? { sharedFolders } : {}),
            }),
          identityLocationKey,
        ),
      );
    }
    if (!fingerprintRequests.isCurrent(request)) return;
    setResolving(false);
    if (outcome.kind !== "ok") {
      setFailure(fingerprintFailureMessage(outcome, signingKey));
      return;
    }
    showIdentity(outcome);
  }

  return (
    <DisclosureSection
      label="Receipts and record keeping"
      summary={receiptsSummary(draft, partnerFingerprint)}
      open={open}
      onToggle={setOpen}
      headingOrder={2}
    >
      <Stack gap="md" mt="sm">
        <Text size="sm" c="dimmed">
          Every exchange writes an unsigned record of what it did, for your own
          files. With a signed receipt, both parties also sign the same
          statement of the agreed terms, so a third party given both signing
          fingerprints can check later that both agreed to them. Set it up when
          your partnership needs that proof. A signed receipt does not show
          which records were sent, how many, or when.
        </Text>

        <NativeSelect
          label="What this exchange produces"
          description={
            draft.identityLocation === undefined
              ? keyFolderMayBeShared || fileNamesAnotherKey || reportAwaited
                ? "Each party signs with a key of its own."
                : `Each party signs with a key of its own. Choosing the signed receipt makes yours in ${defaultKeyFolderPlace(signingKey.account)} if there is none there.`
              : `Each party signs a signed receipt with a key of its own. Choosing it reads your signing key from ${readKeyFile(draft.identityLocation)}.`
          }
          descriptionProps={{ className: styles.wrapLongText }}
          value={draft.mode}
          data={MODE_CHOICES}
          onChange={(event) => {
            const mode = event.currentTarget.value as SigningMode;
            signedReceiptJustChosen.current = mode === "certificate";
            set("mode", mode);
          }}
        />

        {draft.mode === "certificate" && (
          <>
            <SigningIdentityLocationField
              signingKey={signingKey}
              {...(inPlaceSigningIdentity?.kind === "file"
                ? {
                    fileIdentity: inPlaceSigningIdentity.identityFile,
                    fileLocation: inPlaceSigningIdentity.consoleLocation,
                  }
                : {})}
              pickerOpen={locationPickerOpen}
              onPickerOpen={() => setLocationPickerOpen(true)}
              onPickerClose={() => setLocationPickerOpen(false)}
              onChange={(location) => set("identityLocation", location)}
            />
            {inPlaceSigningIdentity?.kind === "written" && (
              <Text size="sm" c="dimmed">
                {IN_PLACE_IDENTITY_WRITTEN_NOTICE}
              </Text>
            )}

            <Stack gap="xs">
              <Text size="sm" fw={600}>
                Your fingerprint
              </Text>
              <Text size="xs" c="dimmed">
                {draft.identityLocation === undefined
                  ? "This creates your signing key if you do not have one yet, and shows the same fingerprint every time after that."
                  : "This reads the key at the file in use and shows its fingerprint. It makes no key where there is none."}
              </Text>
              <div>
                <BusyButton
                  size="xs"
                  busy={resolving}
                  disabled={requestProblem !== undefined}
                  aria-describedby={
                    requestProblem === undefined ? undefined : requestProblemId
                  }
                  onClick={() => {
                    signedReceiptJustChosen.current = false;
                    void resolveFingerprint();
                  }}
                >
                  {draft.ownFingerprint !== undefined
                    ? "Show it again"
                    : draft.identityLocation === undefined
                      ? "Create or show my fingerprint"
                      : "Show my fingerprint"}
                </BusyButton>
              </div>
              {requestProblem !== undefined && (
                <Text id={requestProblemId} size="xs" c="dimmed">
                  {requestProblem}
                </Text>
              )}
              {draft.ownFingerprint !== undefined && (
                <>
                  <Group gap="xs" wrap="nowrap" align="center">
                    <Text
                      size="sm"
                      className={styles.mono}
                      aria-label="Your signing key fingerprint"
                    >
                      {draft.ownFingerprint}
                    </Text>
                    {clipboardAvailable ? (
                      <CopyButton value={draft.ownFingerprint} timeout={1500}>
                        {({ copied, copy }) => (
                          <Button
                            variant="default"
                            size="compact-xs"
                            onClick={copy}
                            aria-label={
                              copied
                                ? "Your fingerprint copied"
                                : "Copy your fingerprint"
                            }
                          >
                            {copied ? "Copied" : "Copy"}
                          </Button>
                        )}
                      </CopyButton>
                    ) : null}
                  </Group>
                </>
              )}
              <StatusRegion>
                {draft.ownFingerprint !== undefined && !resolving && (
                  <Text size="xs" c="dimmed" className={styles.wrapLongText}>
                    <VisuallyHidden>
                      Your fingerprint is {draft.ownFingerprint}.{" "}
                    </VisuallyHidden>
                    {justCreated
                      ? "Your signing key was made"
                      : "Your signing key was already set up"}
                    {draft.identityLocation?.mount === "configuration"
                      ? ` (${readKeyFile(draft.identityLocation)})`
                      : identityFileName !== undefined
                        ? ` (${sanitizeForDisplay(identityFileName)} in ${
                            draft.identityLocation !== undefined
                              ? "your secrets folder"
                              : identityFolder === undefined
                                ? "your working folder"
                                : signingKeyFolderShown(identityFolder)
                          })`
                        : ""}
                    . Send your partner this fingerprint, so they can check that
                    the key is yours.
                  </Text>
                )}
              </StatusRegion>
              {draft.ownFingerprint !== undefined && divergent && (
                <Text size="sm" c="error">
                  {SIGNING_IDENTITY_DIVERGENCE_POINTER}
                </Text>
              )}
              <StatusRegion>
                {spokenFailure !== "" && (
                  <Text
                    data-testid="signing-key-refusal"
                    c="error"
                    size="sm"
                    className={styles.wrapLongText}
                    style={{ whiteSpace: "pre-line" }}
                  >
                    {spokenFailure}
                  </Text>
                )}
              </StatusRegion>
              {failure?.command !== undefined && (
                <OneOffCommandLines
                  command={failure.command}
                  ariaLabel="fingerprint command"
                />
              )}
            </Stack>

            {partnerStatement !== undefined && (
              <Stack gap={4}>
                <Text size="sm" fw={600}>
                  Your partner&apos;s fingerprint
                </Text>
                <Text size="sm" c="dimmed" className={styles.wrapLongText}>
                  {partnerStatement}
                </Text>
              </Stack>
            )}

            <Alert
              role="note"
              color="secondary"
              icon={<IconInfoCircle aria-hidden />}
              title="About your signing key"
              classNames={{ body: styles.wrapLongText }}
            >
              <Text size="sm">{regenerationNotice.message}</Text>
              {regenerationNotice.command !== undefined && (
                <OneOffCommandLines
                  command={regenerationNotice.command}
                  ariaLabel="command replacing your signing key"
                />
              )}
            </Alert>
          </>
        )}

        <Textarea
          label={RETENTION_NOTE_LABEL}
          description={RETENTION_NOTE_NOTICE}
          placeholder={RETENTION_NOTE_PLACEHOLDER}
          autosize
          minRows={2}
          maxRows={5}
          value={draft.retentionDisposition}
          onChange={(event) =>
            set("retentionDisposition", event.currentTarget.value)
          }
        />

        {maxAgeOffered && (
          <Stack gap={4}>
            <Checkbox
              label={MAX_AGE_LABEL}
              checked={draft.maxAgeEnabled}
              onChange={(event) =>
                set("maxAgeEnabled", event.currentTarget.checked)
              }
            />
            {draft.maxAgeEnabled && (
              <NamedStepNumberInput
                label={MAX_AGE_DAYS_LABEL}
                stepUnit="day"
                fieldName={MAX_AGE_FIELD_NAME}
                value={draft.maxAgeDays}
                min={1}
                max={MAX_TOKEN_MAX_AGE_DAYS}
                step={1}
                allowDecimal={false}
                error={maxAgeDaysError(draft.maxAgeDays)}
                onChange={(value) => set("maxAgeDays", value)}
              />
            )}
            {cadenceNote !== undefined && (
              <Text size="sm" c="dimmed">
                {cadenceNote}
              </Text>
            )}
          </Stack>
        )}

        {warnings.length > 0 && (
          <Alert
            role="note"
            color="warn"
            icon={<IconAlertTriangle aria-hidden />}
            title="Before you start this run"
            classNames={{ body: styles.wrapLongText }}
          >
            <ul>
              {warnings.map((advisory) => (
                <li key={advisory.message}>
                  {advisory.message}
                  {advisory.command !== undefined && (
                    <OneOffCommandLines
                      command={advisory.command}
                      ariaLabel="command creating your signing key"
                    />
                  )}
                </li>
              ))}
            </ul>
          </Alert>
        )}

        {notices.length > 0 && (
          <Alert
            role="note"
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title="Where your signing key and receipt are kept"
            classNames={{ body: styles.wrapLongText }}
          >
            <ul>
              {notices.map((advisory) => (
                <li key={advisory.message}>
                  {advisory.message}
                  {advisory.command !== undefined && (
                    <OneOffCommandLines
                      command={advisory.command}
                      ariaLabel="command creating your signing key"
                    />
                  )}
                </li>
              ))}
            </ul>
          </Alert>
        )}

        {problems.length > 0 && (
          <SpokenAlert
            color="error"
            icon={<IconAlertTriangle aria-hidden />}
            title="These settings cannot be used"
          >
            <ul>
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </SpokenAlert>
        )}
      </Stack>
    </DisclosureSection>
  );
}
