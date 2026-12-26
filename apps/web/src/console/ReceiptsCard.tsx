import { useEffect, useId, useRef, useState } from "react";

import {
  Alert,
  Button,
  Checkbox,
  CopyButton,
  Group,
  NativeSelect,
  NumberInput,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";

import { MAX_TOKEN_MAX_AGE_DAYS } from "@alcove/connection-settings/connection";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  resolveSigningFingerprint,
  upgradeSigningIdentity,
} from "@psi/jobClient/signingIdentityClient";
import { useRequestGeneration } from "@utils/requestGeneration";

import {
  CERTIFICATE_EXPORT_NOTICE,
  IDENTITY_MISSING_PROBLEM,
  MAX_AGE_DAYS_LABEL,
  MAX_AGE_LABEL,
  NEW_IDENTITY_ARGS,
  RETENTION_NOTE_LABEL,
  RETENTION_NOTE_NOTICE,
  RETENTION_NOTE_PLACEHOLDER,
  SIGNING_IDENTITY_DIVERGENCE_POINTER,
  certificateNotExportedNotice,
  commandBelow,
  defaultKeyFolderMayBeShared,
  defaultKeyFolderPlace,
  fingerprintCommand,
  fingerprintRequestProblem,
  identityRegenerationNotice,
  identityUpgradeNotice,
  identityUpgradedStatement,
  maxAgeCadenceNote,
  openExchangeSharesKeyFolder,
  partnerFingerprintStatement,
  readKeyFile,
  receiptsAdvisories,
  receiptsProblems,
  receiptsSummary,
  receiptsWithField,
  receiptsWithResolvedIdentity,
  receiptsWithoutResolvedIdentity,
  sharedFolderReportAwaited,
  signingFolderRemedy,
  signingIdentityDivergence,
  signingKeyFolderShown,
  signingKeyInUse,
  upgradeIdentityCommand,
} from "@psi/receiptsModel";
import { maxAgeDaysError } from "@psi/tokenMaxAge";
import styles from "@styles/app.module.css";

import { DisclosureSection } from "../components/DisclosureSection";

import { IN_PLACE_IDENTITY_WRITTEN_NOTICE } from "./mountedConfiguration";
import { IdentityCommandLines } from "./IdentityCommandLines";
import { SigningIdentityLocationField } from "./SigningIdentityLocationField";
import { WorkingFolderCommandLines } from "./WorkingFolderCommandLines";

import type {
  IdentityCommand,
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
  SigningKeyInUse,
} from "@psi/receiptsModel";
import type {
  JobSharedFolders,
  JobSigningIdentityLocation,
} from "@alcove/console-job-api/intentSchemas";
import type { InPlaceSigningIdentityShown } from "./mountedConfiguration";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { SigningFingerprintOutcome } from "@psi/jobClient/signingIdentityClient";
import type { SigningMode } from "@alcove/core/config/signing";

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
 * value. Each names the remedy, since every one of them is recoverable. The
 * `refused` message holds the whole CLI exit-64 class, unsplittable once stderr
 * is discarded (`runSigningFingerprint` in `jobs/signingIdentity.ts`); one member
 * is a malformed `alcove.yaml` a partner can write when the mount is also the
 * synced folder, so the copy sends the operator to read that file too. The
 * `absent` message answers a read of a location holding nothing, and names the
 * command that puts an identity there. At a location other than the default,
 * the messages that would otherwise name the mounted folder and a create name
 * that file and a read instead: nothing is created there except through the
 * file-removed-mid-check window a read-only mount closes, and the folder
 * holding it may be mounted read-only. */
function fingerprintFailureMessage(
  outcome: Exclude<SigningFingerprintOutcome, { kind: "ok" }>,
  key: SigningKeyInUse,
): FingerprintFailure {
  const { location, account, onWindows } = key;
  const picked = location?.mount === "secrets";
  const file = location === undefined ? "" : readKeyFile(location);
  const folder = defaultKeyFolderPlace(account);
  switch (outcome.kind) {
    case "absent":
      return {
        message:
          `There is no signing key at ${file}. The console ` +
          "reads that location and creates no key there, except a file " +
          "removed between this check and the read that follows it. So " +
          "create the key yourself at the command line with the " +
          `${commandBelow(key)}, with NAME your name` +
          (picked ? " and FILE the file you picked" : "") +
          ", then show the fingerprint again. Or " +
          (picked ? "pick" : "copy there") +
          " the file that already holds your key.",
        command: fingerprintCommand(key, NEW_IDENTITY_ARGS),
      };
    case "refused":
      return location !== undefined
        ? {
            message:
              `Your signing key could not be read from ${file}. It may be ` +
              "unreadable, or not a signing key file. Check that file, or " +
              "pick another one. " +
              "Check too that any alcove.yaml in your working folder is valid " +
              "YAML. If that folder is also the one your partner syncs into, " +
              "the alcove.yaml may be theirs, so read it before changing your " +
              "own setup. An alcove.yaml your partner wrote cannot move where " +
              "your key is read from or change whose name it binds, because " +
              "both are passed explicitly here. Fix what you find and try " +
              `again. The ${commandBelow(key)}` +
              (picked ? ", with FILE the file you picked," : "") +
              " prints the reason.",
            command: fingerprintCommand(key),
          }
        : {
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
              "Fix what you find and try again. " +
              `The ${commandBelow(key)} prints the reason.`,
            command: fingerprintCommand(key),
          };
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

/** What the operator is told about an upgrade that did not produce a value.
 * The CLI's reason is on the stderr the console discards, so the refusal and
 * the failure name the command the console ran, which upgrades the identity
 * or prints why it cannot; the other outcomes are the fingerprint request's
 * own. An upgrade the console read as having replaced the identity is an
 * `ok` outcome, whatever the child's exit. */
function upgradeFailureMessage(
  outcome: Exclude<SigningFingerprintOutcome, { kind: "ok" }>,
  exportCertificate: boolean,
  key: SigningKeyInUse,
): FingerprintFailure {
  switch (outcome.kind) {
    case "sharedFolder":
      return {
        message:
          "The console did not upgrade your signing key: it is in " +
          `${defaultKeyFolderPlace(key.account)}, which this exchange shares ` +
          "with your partner, and the upgraded key would be too. The warning beside the button that starts this exchange says " +
          "how to replace the key.",
      };
    case "openExchange":
      return {
        message:
          "The console did not upgrade your signing key. " +
          `${openExchangeSharesKeyFolder(defaultKeyFolderPlace(key.account))}` +
          ", then upgrade the key.",
      };
    case "refused":
      return {
        message:
          "Your signing key was not upgraded and is unchanged. " +
          `The ${commandBelow(key)} upgrades it, or prints ` +
          "the reason it cannot, such as a signing key file that changed " +
          "while the upgrade ran.",
        command: upgradeIdentityCommand(exportCertificate, key),
      };
    case "timeout":
    case "error":
      return {
        message:
          "The console could not tell whether your signing key was " +
          "upgraded, so its fingerprint is no longer shown here. Run the " +
          `${commandBelow(key)}: it upgrades your signing key if ` +
          "that is still needed, or prints the reason it cannot. Then show " +
          "your fingerprint again before you send it to your partner.",
        command: upgradeIdentityCommand(exportCertificate, key),
      };
    default:
      return fingerprintFailureMessage(outcome, key);
  }
}

/** The folder of a key the console reads at a location, in the words for each
 * mount. */
function keyFolderRead({ mount }: JobSigningIdentityLocation): string {
  switch (mount) {
    case "workingFolder":
      return "your working folder";
    case "signingFolder":
      return "your signing folder";
    case "secrets":
      return "your secrets folder";
  }
}

/** Why a fingerprint request produced no value, and the command its message
 * points to, where it names one. */
interface FingerprintFailure {
  message: string;
  command?: IdentityCommand;
}

/** A signing-key request the console has not answered yet. */
interface RunningRequest {
  answer: Promise<SigningFingerprintOutcome>;
  /** The identity-location key it reads a fingerprint at, or undefined for an
   * upgrade. */
  readsAt: string | undefined;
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
  onMakingKey,
  onUpgrade,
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
  /** Told that an upgrade is being sent. What it returns is told the answer,
   * even once the card has disowned the request or left the screen. */
  onUpgrade?: () => (outcome: SigningFingerprintOutcome) => void;
  onChange: (draft: ReceiptsDraft) => void;
}) {
  const requestProblemId = useId();
  const keyOwedToReview =
    chosenOnReview &&
    draft.mode === "certificate" &&
    draft.ownFingerprint === undefined;
  const [open, setOpen] = useState(keyOwedToReview);
  const [resolving, setResolving] = useState(false);
  const [failure, setFailure] = useState<FingerprintFailure>();
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [exportCertificate, setExportCertificate] = useState(false);
  const [exportedName, setExportedName] = useState<string>();
  // At a picked location this is the name of the file the operator chose in the
  // browse, which admits any character but a control one or a separator, so it
  // is escaped where it renders below -- the browse's own listing escapes it the
  // same way.
  const [identityFileName, setIdentityFileName] = useState<string>();
  const [identityFolder, setIdentityFolder] = useState<string>();
  const [justCreated, setJustCreated] = useState(false);
  const [upgradable, setUpgradable] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [upgradedStatement, setUpgradedStatement] = useState<string>();
  const [certificateNotExported, setCertificateNotExported] = useState(false);
  // The draft as of this render, so a resolved fingerprint merges into whatever
  // the operator has by the time it lands, not the draft captured at the button
  // press: `onChange` replaces the whole draft, and the request spawns a real
  // process on the console, so an edit made while it runs would otherwise be
  // undone by the resolution. The handlers below read this closure instead,
  // which holds the same value without depending on when it ran.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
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
  const makingKey =
    resolving &&
    draft.identityLocation === undefined &&
    draft.ownFingerprint === undefined;
  const divergent = signingIdentityDivergence(draft, identity) !== undefined;
  const regenerationNotice = identityRegenerationNotice(signingKey);
  const notExportedNotice = certificateNotExportedNotice(signingKey);
  const upgradeNotice = identityUpgradeNotice(signingKey);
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
    setUpgrading(false);
    setFailure(undefined);
    setUpgradable(false);
    setUpgradedStatement(undefined);
    setCertificateNotExported(false);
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

  // A card gone before an upgrade is answered cannot correct the draft then, so
  // the fingerprint read before the upgrade is dropped as the card leaves.
  useEffect(
    () => () => {
      const sent = running.current;
      if (sent !== undefined && sent.readsAt === undefined)
        onChangeRef.current(receiptsWithoutResolvedIdentity(draftRef.current));
    },
    [],
  );

  useEffect(() => {
    onMakingKey?.(makingKey);
    return () => onMakingKey?.(false);
  }, [makingKey, onMakingKey]);

  /** Send a request and hold it as the running one until it is answered.
   * `readsAt` is the location key it reads a fingerprint at. */
  function send(
    request: () => Promise<SigningFingerprintOutcome>,
    readsAt?: string,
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
    setExportedName(outcome.certificateFileName);
    setJustCreated(outcome.created);
    setUpgradable(outcome.upgradable === true);
    onChange(
      receiptsWithResolvedIdentity(
        draftRef.current,
        outcome.fingerprint,
        outcome.boundIdentity,
      ),
    );
  }

  async function upgradeIdentity(): Promise<void> {
    const request = fingerprintRequests.next();
    setUpgrading(true);
    setFailure(undefined);
    setUpgradedStatement(undefined);
    setCertificateNotExported(false);
    const answered = onUpgrade?.();
    const outcome = await send(() =>
      upgradeSigningIdentity({
        exportCertificate,
        ...(sharedFolders !== undefined ? { sharedFolders } : {}),
      }),
    );
    answered?.(outcome);
    if (!fingerprintRequests.isCurrent(request)) return;
    setUpgrading(false);
    if (outcome.kind !== "ok") {
      setFailure(upgradeFailureMessage(outcome, exportCertificate, signingKey));
      if (outcome.kind === "timeout" || outcome.kind === "error")
        onChange(receiptsWithoutResolvedIdentity(draftRef.current));
      return;
    }
    showIdentity(outcome);
    setCertificateNotExported(outcome.certificateExportFailed === true);
    if (outcome.replacedFingerprint !== undefined)
      setUpgradedStatement(
        identityUpgradedStatement(
          outcome.replacedFingerprint,
          outcome.fingerprint,
        ),
      );
  }

  /** `onChoice` marks the request that choosing the signed receipt sends,
   * which is dropped after a wait where the card by then withholds it. */
  async function resolveFingerprint(onChoice = false): Promise<void> {
    const request = fingerprintRequests.next();
    setResolving(true);
    setFailure(undefined);
    setUpgradedStatement(undefined);
    setCertificateNotExported(false);
    const location = draftRef.current.identityLocation;
    const earlier = running.current;
    let outcome: SigningFingerprintOutcome;
    if (earlier !== undefined && earlier.readsAt === identityLocationKey)
      outcome = await earlier.answer;
    else {
      await earlier?.answer;
      if (!fingerprintRequests.isCurrent(request)) return;
      if (onChoice && choiceWithheldRef.current) {
        setResolving(false);
        return;
      }
      outcome = await send(
        () =>
          resolveSigningFingerprint(identity, {
            exportCertificate,
            ...(location !== undefined ? { identityLocation: location } : {}),
            ...(sharedFolders !== undefined ? { sharedFolders } : {}),
          }),
        identityLocationKey,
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
                  : "This reads the key at the file in use and shows its fingerprint. A file that is not yet in place is reported rather than created, with one exception: a file removed between that check and the read is created again at that path."}
              </Text>
              <Checkbox
                checked={exportCertificate}
                onChange={(event) =>
                  setExportCertificate(event.currentTarget.checked)
                }
                label="Also write out my public certificate"
                description={CERTIFICATE_EXPORT_NOTICE}
              />
              <div>
                <Button
                  size="xs"
                  loading={resolving}
                  disabled={requestProblem !== undefined || upgrading}
                  aria-describedby={
                    requestProblem === undefined ? undefined : requestProblemId
                  }
                  onClick={() => {
                    signedReceiptJustChosen.current = false;
                    void resolveFingerprint();
                  }}
                >
                  {draft.ownFingerprint !== undefined
                    ? exportCertificate
                      ? "Write out my certificate"
                      : "Show it again"
                    : draft.identityLocation === undefined
                      ? "Create or show my fingerprint"
                      : "Show my fingerprint"}
                </Button>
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
                  <Text
                    size="xs"
                    c="dimmed"
                    role="status"
                    className={styles.wrapLongText}
                  >
                    {justCreated
                      ? "Your signing key was made"
                      : "Your signing key was already set up"}
                    {identityFileName !== undefined
                      ? ` (${sanitizeForDisplay(identityFileName)} in ${
                          draft.identityLocation === undefined
                            ? identityFolder === undefined
                              ? "your working folder"
                              : signingKeyFolderShown(identityFolder)
                            : keyFolderRead(draft.identityLocation)
                        })`
                      : ""}
                    .
                    {exportedName !== undefined
                      ? ` Your public certificate is in ${exportedName}.`
                      : ""}{" "}
                    Send your partner this fingerprint, so they can check that
                    the key is yours.
                  </Text>
                  {divergent && (
                    <Text size="sm" c="error">
                      {SIGNING_IDENTITY_DIVERGENCE_POINTER}
                    </Text>
                  )}
                  {upgradedStatement !== undefined && (
                    <Text
                      size="sm"
                      role="status"
                      className={styles.wrapLongText}
                    >
                      {upgradedStatement}
                    </Text>
                  )}
                  {certificateNotExported && (
                    <>
                      <Text
                        size="sm"
                        role="status"
                        className={styles.wrapLongText}
                      >
                        {notExportedNotice.message}
                      </Text>
                      <IdentityCommandLines
                        command={notExportedNotice.command}
                        ariaLabel="command exporting your public certificate"
                      />
                    </>
                  )}
                  {upgradable && (
                    <Alert
                      color="info"
                      icon={<IconInfoCircle aria-hidden />}
                      title="Upgrade your signing key"
                      classNames={{ body: styles.wrapLongText }}
                    >
                      <Text size="sm">{upgradeNotice.message}</Text>
                      {upgradeNotice.command !== undefined ? (
                        <IdentityCommandLines
                          command={upgradeNotice.command}
                          ariaLabel="command upgrading your signing key"
                        />
                      ) : (
                        <Button
                          size="xs"
                          mt="xs"
                          loading={upgrading}
                          disabled={resolving}
                          onClick={() => void upgradeIdentity()}
                        >
                          Upgrade my signing key
                        </Button>
                      )}
                    </Alert>
                  )}
                </>
              )}
              {failure !== undefined && (
                <>
                  <Text
                    role="alert"
                    c="error"
                    size="sm"
                    className={styles.wrapLongText}
                  >
                    {failure.message}
                  </Text>
                  {failure.command !== undefined && (
                    <IdentityCommandLines
                      command={failure.command}
                      ariaLabel="fingerprint command"
                    />
                  )}
                </>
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
              color="secondary"
              icon={<IconInfoCircle aria-hidden />}
              title="About your signing key"
              classNames={{ body: styles.wrapLongText }}
            >
              <Text size="sm">{regenerationNotice.message}</Text>
              <IdentityCommandLines
                command={regenerationNotice.command}
                ariaLabel="command replacing your signing key"
              />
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
              <NumberInput
                label={MAX_AGE_DAYS_LABEL}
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
                    <WorkingFolderCommandLines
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
                    <WorkingFolderCommandLines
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
          <Alert
            role="alert"
            color="error"
            icon={<IconAlertTriangle aria-hidden />}
            title="These settings cannot be used"
          >
            <ul>
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </Alert>
        )}
      </Stack>
    </DisclosureSection>
  );
}
