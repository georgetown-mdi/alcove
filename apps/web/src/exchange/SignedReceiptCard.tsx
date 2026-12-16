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

import {
  NewIdentityFileOffer,
  SaveCertificateButton,
} from "../components/SigningIdentities";
import { DisclosureSection } from "../components/DisclosureSection";
import { triggerBlobDownload } from "../components/blobDownload";

import type {
  BrowserSigningIdentity,
  SigningIdentityFileOffer,
} from "@psi/signingIdentityStore";
import type { BrowserSigningChoice } from "@psi/browserSigning";

/** How long a copied fingerprint's button says so. */
const COPIED_MS = 1500;

function summaryOf(choice: BrowserSigningChoice): string {
  if (choice.kind === "off") return "Off";
  return choice.identity === undefined
    ? "No identity chosen"
    : `Signed as "${choice.identity.name}"`;
}

/**
 * The signed receipt of an exchange this browser runs, and the identity that
 * signs it: one already in this browser, a new one, or one loaded from a
 * file, all through the browser's identity store. Choosing an identity sets
 * the exchange's party name to the one its certificate states, through
 * `onChoice`. A new identity is named `partyName`, and its file is offered
 * until Done, another make or load, or the card unmounting.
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

  const reload = useCallback(() => {
    void listSigningIdentities().then(
      (entries) => {
        if (unmounted.current) return;
        setListFailed(false);
        setReplaced(replacedFingerprints(entries));
        setIdentities(
          entries.flatMap((entry) =>
            entry.kind === "usable" ? [entry.identity] : [],
          ),
        );
      },
      () => {
        if (!unmounted.current) setListFailed(true);
      },
    );
  }, []);

  useEffect(() => {
    unmounted.current = false;
    reload();
    return () => {
      unmounted.current = true;
      offer.current?.discard();
      offer.current = undefined;
    };
  }, [reload]);

  function replaceOffer(next: SigningIdentityFileOffer | undefined) {
    offer.current?.discard();
    offer.current = next;
  }

  function choose(identity: BrowserSigningIdentity) {
    if (fixedRef.current) return;
    onChoice({ kind: "on", identity });
  }

  function make() {
    setRefusal(undefined);
    setBusy(true);
    void createSigningIdentity(partyName)
      .then(
        (created) => {
          if (unmounted.current || fixedRef.current) {
            created.file.discard();
            return;
          }
          replaceOffer(created.file);
          setMade({ name: created.identity.name, written: false });
          choose(created.identity);
        },
        (error: unknown) => setRefusal(signingIdentityFailureMessage(error)),
      )
      .finally(() => {
        setBusy(false);
        reload();
      });
  }

  function load(file: File | null) {
    if (file === null) return;
    resetFileChoice.current?.();
    if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES) {
      setRefusal(OVERSIZE_IDENTITY_FILE_MESSAGE);
      return;
    }
    setRefusal(undefined);
    setBusy(true);
    void file
      .text()
      .then(loadSigningIdentityFile)
      .then(
        ({ identity }) => {
          if (unmounted.current || fixedRef.current) return;
          replaceOffer(undefined);
          setMade(undefined);
          choose(identity);
        },
        (error: unknown) => setRefusal(signingIdentityFailureMessage(error)),
      )
      .finally(() => {
        setBusy(false);
        reload();
      });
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
          description="You and your partner both sign it. The exchange stops if your partner does not sign."
          checked={choice.kind === "on"}
          disabled={fixed}
          onChange={(event) => {
            if (event.currentTarget.checked) {
              onChoice({ kind: "on", identity: undefined });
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
                { value: "", label: "Choose an identity", disabled: true },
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
                  onClick={make}
                >
                  {`Make a new identity for "${partyName}"`}
                </Button>
                <FileButton
                  accept="application/json,.json"
                  onChange={load}
                  resetRef={resetFileChoice}
                  disabled={busy}
                >
                  {(props) => (
                    <Button variant="default" disabled={busy} {...props}>
                      Load an identity from a file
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
                title="The identity was not added"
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
