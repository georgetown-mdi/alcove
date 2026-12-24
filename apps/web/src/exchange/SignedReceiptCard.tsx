import { useCallback, useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  Checkbox,
  CopyButton,
  FileButton,
  Group,
  NativeSelect,
  Stack,
  Text,
} from "@mantine/core";

import { alertRoleFor } from "@theme";

import {
  IDENTITY_LIST_FAILED_MESSAGE,
  browserSigningProblem,
} from "@psi/browserSigning";
import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  REPLACED_OPTION_SUFFIX,
  createSigningIdentity,
  fingerprintStart,
  listSigningIdentities,
  loadSigningIdentityFile,
  replacedFingerprints,
  signingIdentityFailureMessage,
} from "@psi/signingIdentityStore";
import styles from "@styles/app.module.css";
import { useRequestGeneration } from "@utils/requestGeneration";

import {
  NewIdentityFileOffer,
  SaveCertificateButton,
} from "../components/SigningIdentities";
import { DisclosureSection } from "../components/DisclosureSection";
import { triggerBlobDownload } from "../components/blobDownload";

import type {
  BrowserSigningIdentity,
  SigningIdentityFileOffer,
  SigningIdentityListing,
} from "@psi/signingIdentityStore";
import type { BrowserSigningChoice } from "@psi/browserSigning";

/** How long a copied fingerprint's button says so. */
const COPIED_MS = 1500;

function usableIdentities(
  entries: ReadonlyArray<SigningIdentityListing>,
): Array<BrowserSigningIdentity> {
  return entries.flatMap((entry) =>
    entry.kind === "usable" ? [entry.identity] : [],
  );
}

function summaryOf(choice: BrowserSigningChoice): string {
  if (choice.kind === "off") return "Off";
  return choice.identity === undefined
    ? "No signing key chosen"
    : `Signed as "${choice.identity.name}"`;
}

/**
 * The signed receipt of an exchange this browser runs, and the identity that
 * signs it: one already in this browser, a new one, or one loaded from a
 * file, all through the browser's identity store. Turning the receipt on
 * chooses the one usable identity there, or makes one where there is none.
 * Choosing an identity sets the exchange's party name to the one its
 * certificate states, through `onChoice`. A new identity is named `partyName`,
 * and its file is offered until the receipt is turned off, Done, another make
 * or load, or the card unmounting.
 */
export function SignedReceiptCard({
  choice,
  partyName,
  fixed = false,
  onChoice,
}: {
  choice: BrowserSigningChoice;
  /** The party name the exchange's terms state. */
  partyName: string;
  /** The identity is fixed on what a minted invitation states: shown, with no
   * change offered. */
  fixed?: boolean;
  onChoice: (choice: BrowserSigningChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [identities, setIdentities] = useState<Array<BrowserSigningIdentity>>(
    [],
  );
  const [replaced, setReplaced] = useState<ReadonlySet<string>>(new Set());
  const [made, setMade] = useState<{ name: string; written: boolean }>();
  const [refusal, setRefusal] = useState<string>();
  const [listFailed, setListFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const offer = useRef<SigningIdentityFileOffer | undefined>(undefined);
  const unmounted = useRef(false);
  const resetFileChoice = useRef<() => void>(null);
  const fixedRef = useRef(fixed);
  fixedRef.current = fixed;
  const partyNameRef = useRef(partyName);
  partyNameRef.current = partyName;
  // Superseded once the setting is off, so a listing, a make, or a load that
  // finishes later does not turn it on again.
  const requests = useRequestGeneration();
  // Tasks run one at a time: turning the receipt off and on while a key is
  // being made lists the keys after that one is stored, and makes no second.
  const work = useRef(Promise.resolve());

  const readListing = useCallback(async (): Promise<
    Array<SigningIdentityListing> | undefined
  > => {
    let entries: Array<SigningIdentityListing>;
    try {
      entries = await listSigningIdentities();
    } catch {
      if (!unmounted.current) setListFailed(true);
      return undefined;
    }
    if (unmounted.current) return undefined;
    setListFailed(false);
    setReplaced(replacedFingerprints(entries));
    setIdentities(usableIdentities(entries));
    return entries;
  }, []);

  useEffect(() => {
    unmounted.current = false;
    void readListing();
    return () => {
      unmounted.current = true;
      offer.current?.discard();
      offer.current = undefined;
    };
  }, [readListing]);

  useEffect(() => {
    if (choice.kind === "off") requests.invalidate();
  }, [choice.kind, requests]);

  function replaceOffer(next: SigningIdentityFileOffer | undefined) {
    offer.current?.discard();
    offer.current = next;
  }

  function choose(identity: BrowserSigningIdentity) {
    if (fixedRef.current) return;
    onChoice({ kind: "on", identity });
  }

  /** Whether what `request` was started for still applies. */
  function applies(request: number): boolean {
    return requests.isCurrent(request) && !fixedRef.current;
  }

  function run(task: () => Promise<void>) {
    setRefusal(undefined);
    setBusy(true);
    const running = work.current.then(task).finally(() => {
      if (work.current === running) setBusy(false);
    });
    work.current = running;
  }

  async function make(request: number): Promise<void> {
    try {
      const created = await createSigningIdentity(partyNameRef.current);
      if (applies(request)) {
        replaceOffer(created.file);
        setMade({ name: created.identity.name, written: false });
        choose(created.identity);
      } else created.file.discard();
    } catch (error) {
      if (applies(request)) setRefusal(signingIdentityFailureMessage(error));
    }
    await readListing();
  }

  /** Choose the one key this browser holds, or make one where it holds none.
   * A listing that failed says nothing about what it holds, so it makes none. */
  async function chooseOrMake(request: number): Promise<void> {
    const entries = await readListing();
    if (entries === undefined || !applies(request)) return;
    const usable = usableIdentities(entries);
    if (usable.length === 1) choose(usable[0]);
    else if (entries.length === 0) await make(request);
  }

  async function read(file: File, request: number): Promise<void> {
    try {
      const { identity } = await loadSigningIdentityFile(await file.text());
      if (applies(request)) {
        replaceOffer(undefined);
        setMade(undefined);
        choose(identity);
      }
    } catch (error) {
      if (applies(request)) setRefusal(signingIdentityFailureMessage(error));
    }
    await readListing();
  }

  function load(file: File | null) {
    if (file === null) return;
    resetFileChoice.current?.();
    if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES) {
      setRefusal(OVERSIZE_IDENTITY_FILE_MESSAGE);
      return;
    }
    const request = requests.next();
    run(() => read(file, request));
  }

  function writeFile() {
    const current = offer.current;
    if (current === undefined || made === undefined) return;
    triggerBlobDownload(
      current.fileName,
      current.contents(),
      "application/json",
    );
    setMade({ ...made, written: true });
  }

  const chosen = choice.kind === "on" ? choice.identity : undefined;
  const nameProblem =
    chosen === undefined ? undefined : browserSigningProblem(choice, partyName);

  return (
    <DisclosureSection
      label="Signed receipt"
      summary={summaryOf(choice)}
      open={open}
      onToggle={setOpen}
      headingOrder={2}
    >
      <Stack gap="md" mt="sm">
        <Checkbox
          label="Sign a receipt"
          description="You and your partner both sign it. The exchange stops if your partner does not sign. Turning this on makes your signing key if this browser has none."
          checked={choice.kind === "on"}
          disabled={fixed}
          onChange={(event) => {
            if (event.currentTarget.checked) {
              onChoice({ kind: "on", identity: undefined });
              const request = requests.next();
              run(() => chooseOrMake(request));
              return;
            }
            replaceOffer(undefined);
            setMade(undefined);
            setRefusal(undefined);
            onChoice({ kind: "off" });
          }}
        />
        {choice.kind === "on" && (
          <>
            <NativeSelect
              disabled={fixed}
              label="Sign as"
              value={chosen?.fingerprint ?? ""}
              data={[
                { value: "", label: "Choose a signing key", disabled: true },
                ...identities.map((identity) => ({
                  value: identity.fingerprint,
                  label: `${identity.name} (${fingerprintStart(identity.fingerprint)})${replaced.has(identity.fingerprint) ? ` ${REPLACED_OPTION_SUFFIX}` : ""}`,
                })),
              ]}
              onChange={(event) => {
                const picked = identities.find(
                  (identity) =>
                    identity.fingerprint === event.currentTarget.value,
                );
                if (picked !== undefined) choose(picked);
              }}
            />
            {listFailed && (
              <Text size="sm" c="error">
                {IDENTITY_LIST_FAILED_MESSAGE}
              </Text>
            )}
            {chosen !== undefined && (
              <Group gap="xs" wrap="nowrap" align="center">
                <Text
                  size="sm"
                  className={`${styles.mono} ${styles.wrapAnywhere}`}
                  aria-label="Your fingerprint"
                >
                  {chosen.fingerprint}
                </Text>
                <CopyButton value={chosen.fingerprint} timeout={COPIED_MS}>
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
                <SaveCertificateButton identity={chosen} size="compact-xs" />
              </Group>
            )}
            {chosen !== undefined && (
              <Text size="sm" c="dimmed">
                A partner who does not trust this key yet will be asked to: send
                them the fingerprint to check.
              </Text>
            )}
            {nameProblem !== undefined && (
              <Text size="sm" c="error">
                {nameProblem}
              </Text>
            )}
            {!fixed && (
              <Group gap="sm">
                <Button
                  variant="default"
                  disabled={busy || partyName === ""}
                  onClick={() => {
                    const request = requests.next();
                    run(() => make(request));
                  }}
                >
                  {`Make a new signing key for "${partyName}"`}
                </Button>
                <FileButton
                  accept="application/json,.json"
                  onChange={load}
                  resetRef={resetFileChoice}
                  disabled={busy}
                >
                  {(props) => (
                    <Button variant="default" disabled={busy} {...props}>
                      Load a signing key from a file
                    </Button>
                  )}
                </FileButton>
              </Group>
            )}
            {made !== undefined && (
              <NewIdentityFileOffer
                name={made.name}
                written={made.written}
                onWrite={writeFile}
                onDone={() => {
                  replaceOffer(undefined);
                  setMade(undefined);
                }}
              />
            )}
            {refusal !== undefined && (
              <Alert
                color="error"
                role={alertRoleFor("error")}
                title="The signing key was not added"
              >
                {refusal}
              </Alert>
            )}
          </>
        )}
      </Stack>
    </DisclosureSection>
  );
}
