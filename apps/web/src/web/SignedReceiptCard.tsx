import { useCallback, useEffect, useRef, useState } from "react";

import {
  Button,
  Checkbox,
  CopyButton,
  Group,
  NativeSelect,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";

import {
  IDENTITY_LIST_FAILED_MESSAGE,
  SIGNED_RECEIPT_EFFECT,
  browserSigningFingerprint,
  browserSigningProblem,
} from "@psi/browserSigning";
import {
  createSigningIdentity,
  fingerprintStart,
  listSigningIdentities,
  signingIdentityFailureMessage,
} from "@psi/signingIdentityStore";
import styles from "@styles/app.module.css";
import { useRequestGeneration } from "@utils/requestGeneration";

import {
  LoadSigningKeyButton,
  SigningKeyRefusal,
  loadSigningKeyFile,
} from "@components/LoadSigningKey";
import {
  NewIdentityFileOffer,
  useSpokenIdentityOffer,
} from "@components/SigningIdentities";
import { BusyButton } from "@components/BusyButton";
import { DisclosureSection } from "@components/DisclosureSection";
import { triggerBlobDownload } from "@components/blobDownload";

import type {
  BrowserSigningIdentity,
  SigningIdentityFileOffer,
  SigningIdentityListing,
} from "@psi/signingIdentityStore";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { OfferedIdentity } from "@components/SigningIdentities";

/** What turning the receipt on does where this browser holds no key. */
const MAKES_KEY_LINE = "Turning this on makes your signing key.";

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
 * chooses the one usable identity there named `partyName`, or makes one where the store has no entry.
 * Choosing an identity sets the exchange's party name to the one its
 * certificate states, through `onChoice`. A new identity is named `partyName`,
 * and its file is offered until the receipt is turned off, Done, another make
 * or load, or the card unmounting. A receipt turned on at the accept page's
 * review (`chosenOnReview`) with no key chosen there gets one the same way when
 * the card is shown, and the card opens to show it. Where that review named the
 * keys to choose among (`keysNamedOnReview`), none is made then.
 */
export function SignedReceiptCard({
  choice,
  partyName,
  partyNameFixed = false,
  fixed = false,
  chosenOnReview = false,
  keysNamedOnReview = false,
  startsOpen = false,
  onMakingKey,
  onOpenChange,
  onChoice,
}: {
  choice: BrowserSigningChoice;
  /** The party name the exchange's terms state. */
  partyName: string;
  /** The agreed terms fix the party name, so choosing an identity cannot change
   * it. */
  partyNameFixed?: boolean;
  /** The identity is fixed on what a minted invitation states: shown, with no
   * change offered. */
  fixed?: boolean;
  /** The receipt was turned on at the accept page's review, before this card
   * was shown. */
  chosenOnReview?: boolean;
  /** That review named the keys this browser has, and offered to make none. */
  keysNamedOnReview?: boolean;
  /** The card is shown open from the start. */
  startsOpen?: boolean;
  /** Told whether an identity is being made. */
  onMakingKey?: (making: boolean) => void;
  /** Told when the person opens or closes the card. */
  onOpenChange?: (open: boolean) => void;
  onChoice: (choice: BrowserSigningChoice) => void;
}) {
  const keyOwedToReview =
    chosenOnReview && choice.kind === "on" && choice.identity === undefined;
  const [open, setOpen] = useState(startsOpen || keyOwedToReview);
  const [identities, setIdentities] = useState<Array<BrowserSigningIdentity>>(
    [],
  );
  const [made, setMade] = useState<OfferedIdentity>();
  const [refusal, setRefusal] = useState<string>();
  const [listFailed, setListFailed] = useState(false);
  const [noneUsable, setNoneUsable] = useState(false);
  const [holdsNone, setHoldsNone] = useState(false);
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState<"choose" | "make" | "load">();
  const spokenOffer = useSpokenIdentityOffer(
    choice.kind === "on" ? made : undefined,
  );
  const offer = useRef<SigningIdentityFileOffer | undefined>(undefined);
  const unmounted = useRef(false);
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
      if (!unmounted.current) {
        setListFailed(true);
        setHoldsNone(false);
      }
      return undefined;
    }
    if (unmounted.current) return undefined;
    setListFailed(false);
    const usable = usableIdentities(entries);
    setIdentities(usable);
    setNoneUsable(entries.length > 0 && usable.length === 0);
    setHoldsNone(entries.length === 0);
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

  // The page can choose a key this card did not list, such as one made for a
  // re-invite taken beside it.
  const chosenFingerprint = browserSigningFingerprint(choice);
  const chosenUnlisted =
    chosenFingerprint !== undefined &&
    !identities.some(({ fingerprint }) => fingerprint === chosenFingerprint);
  useEffect(() => {
    if (chosenUnlisted) void readListing();
  }, [chosenUnlisted, chosenFingerprint, readListing]);

  useEffect(() => {
    if (choice.kind === "off") requests.invalidate();
  }, [choice.kind, requests]);

  useEffect(() => {
    onMakingKey?.(making);
    return () => onMakingKey?.(false);
  }, [making, onMakingKey]);

  useEffect(() => {
    if (keyOwedToReview) turnedOn(!keysNamedOnReview);
  }, []);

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

  function run(kind: "choose" | "make" | "load", task: () => Promise<void>) {
    setRefusal(undefined);
    setBusy(kind);
    const running = work.current.then(task).finally(() => {
      if (work.current === running) setBusy(undefined);
    });
    work.current = running;
  }

  async function make(request: number): Promise<void> {
    setMaking(true);
    try {
      const created = await createSigningIdentity(partyNameRef.current);
      if (applies(request)) {
        replaceOffer(created.file);
        setMade({ identity: created.identity, timesSaved: 0 });
        choose(created.identity);
      } else created.file.discard();
    } catch (error) {
      if (applies(request)) setRefusal(signingIdentityFailureMessage(error));
    } finally {
      setMaking(false);
    }
    await readListing();
  }

  /** Choose the one key this browser holds under the party name, or, where
   * `mayMake`, make one where it holds none at all and the
   * party has a name.
   * A listing that failed says nothing about what it holds, so it makes none. */
  async function chooseOrMake(
    request: number,
    mayMake: boolean,
  ): Promise<void> {
    const entries = await readListing();
    if (entries === undefined || !applies(request)) return;
    const own = usableIdentities(entries).filter(
      ({ name }) => name === partyNameRef.current,
    );
    if (own.length === 1) choose(own[0]);
    else if (
      mayMake &&
      entries.length === 0 &&
      partyNameRef.current.trim() !== ""
    )
      await make(request);
  }

  function turnedOn(mayMake = true) {
    const request = requests.next();
    run("choose", () => chooseOrMake(request, mayMake));
  }

  async function read(file: File, request: number): Promise<void> {
    const loaded = await loadSigningKeyFile(file);
    if (applies(request)) {
      if (loaded.kind === "refused") setRefusal(loaded.message);
      else {
        replaceOffer(undefined);
        setMade(undefined);
        choose(loaded.identity);
      }
    }
    await readListing();
  }

  function load(file: File) {
    const request = requests.next();
    run("load", () => read(file, request));
  }

  function writeFile() {
    const current = offer.current;
    if (current === undefined || made === undefined) return;
    triggerBlobDownload(
      current.fileName,
      current.contents(),
      "application/json",
    );
    setMade({ ...made, timesSaved: made.timesSaved + 1 });
  }

  const chosen = choice.kind === "on" ? choice.identity : undefined;
  const nameProblem =
    chosen === undefined ? undefined : browserSigningProblem(choice, partyName);

  return (
    <DisclosureSection
      label="Signed receipt"
      summary={summaryOf(choice)}
      open={open}
      onToggle={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
      headingOrder={2}
    >
      <VisuallyHidden role="status">{spokenOffer}</VisuallyHidden>
      <Stack gap="md" mt="sm">
        <Checkbox
          label="Sign a receipt"
          description={
            holdsNone && choice.kind === "off"
              ? `${SIGNED_RECEIPT_EFFECT} ${MAKES_KEY_LINE}`
              : SIGNED_RECEIPT_EFFECT
          }
          checked={choice.kind === "on"}
          disabled={fixed}
          onChange={(event) => {
            if (event.currentTarget.checked) {
              onChoice({ kind: "on", identity: undefined });
              turnedOn();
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
              description={
                partyNameFixed
                  ? undefined
                  : "Your partner sees the name on the key you choose."
              }
              value={chosen?.fingerprint ?? ""}
              data={[
                { value: "", label: "Choose a signing key", disabled: true },
                ...identities.map((identity) => ({
                  value: identity.fingerprint,
                  label: `${identity.name} (${fingerprintStart(identity.fingerprint)})`,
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
            {noneUsable && !listFailed && !fixed && (
              <Text size="sm" c="error">
                The signing keys in this browser cannot be used. Make a new one,
                or load one from its file.
              </Text>
            )}
            {chosen !== undefined && (
              <Group gap="xs" align="center">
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
              </Group>
            )}
            {nameProblem !== undefined && (
              <Text size="sm" c="error">
                {nameProblem}
              </Text>
            )}
            {!fixed && (
              <Group gap="sm">
                <BusyButton
                  variant="default"
                  className={styles.wrapLabel}
                  busy={busy === "make"}
                  disabled={busy !== undefined || partyName === ""}
                  onClick={() => {
                    const request = requests.next();
                    run("make", () => make(request));
                  }}
                >
                  {`Make a new signing key for "${partyName}"`}
                </BusyButton>
                <LoadSigningKeyButton
                  busy={busy === "load"}
                  disabled={busy !== undefined}
                  onFile={load}
                />
              </Group>
            )}
            {made !== undefined && (
              <NewIdentityFileOffer
                name={made.identity.name}
                written={made.timesSaved > 0}
                onWrite={writeFile}
                onDone={() => {
                  replaceOffer(undefined);
                  setMade(undefined);
                }}
              />
            )}
            {refusal !== undefined && <SigningKeyRefusal message={refusal} />}
          </>
        )}
      </Stack>
    </DisclosureSection>
  );
}
