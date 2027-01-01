import { useEffect, useRef, useState } from "react";

import {
  Button,
  FileButton,
  Group,
  Input,
  PasswordInput,
  Radio,
  Stack,
  Text,
} from "@mantine/core";

import { BrowserSshKeyFileError } from "@psi/transport/browserSsh/browserSshErrors";

import { BusyButton } from "@components/BusyButton";
import { SpokenText } from "@components/SpokenText";
import { fileDialogWaitMs } from "@components/useDeferredAnnouncement";
import { focusNotMovedFrom } from "@components/focusWhenGone";
import styles from "@styles/app.module.css";
import { whenDiagnostic } from "@utils/diagnostics";

import { emptySftpSignIn } from "@exchange/sftpSignIn";

import type { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** The password field's label. */
export const SFTP_PASSWORD_LABEL = "SFTP password";

/** The description of a password or key file given for one run alone. */
export const RUN_SIGN_IN_DESCRIPTION =
  "Used for this run only. Alcove does not save it.";

/** The description of a password or key file given for a run whose page offers
 * to save the exchange, and the sign-in with it. */
export const ONE_OFF_SIGN_IN_DESCRIPTION =
  "Alcove saves it only if you save this exchange as a recurring one after " +
  "it runs. You can choose then not to keep it.";

/** The description of a password or key file given for an exchange to keep. */
export const SAVED_SIGN_IN_DESCRIPTION =
  "Saved in this browser once a run signs in with it, or when you choose " +
  "Save sign-in.";

/** The password's description at a retry, true also where the failed run
 * signed in with a key file. */
export const RETRY_PASSWORD_DESCRIPTION =
  "Alcove does not keep a password after a run fails. Enter it for the next " +
  "run.";

/** The key file's description at a retry, true also where the failed run
 * signed in with a password. */
export const RETRY_KEY_FILE_DESCRIPTION =
  "Alcove does not keep a key file after a run fails. Choose it for the next " +
  "run.";

/** Shown where the code that reads a key file did not load. */
export const KEY_FILE_READER_NOT_LOADED =
  "This page could not load a part it needs to open the key file. Reload the " +
  "page and choose the file again.";

/** Read `file`, loading the SSH code on the first one chosen. What it throws
 * is in words for the page, except where `signal` ended the read. */
async function openKeyFile(
  file: File,
  passphrase: string | undefined,
  signal: AbortSignal,
): Promise<KeyFileKeyPair> {
  const { readSshKeyFile } =
    await import("@psi/transport/browserSsh/sshKeyFile").catch(() => {
      throw new Error(KEY_FILE_READER_NOT_LOADED);
    });
  return await readSshKeyFile(file, {
    signal,
    ...(passphrase !== undefined && { passphrase }),
  });
}

interface SignInFieldProps<TMethod extends SftpSignIn["method"]> {
  signIn: Extract<SftpSignIn, { method: TMethod }>;
  onChange: (signIn: SftpSignIn) => void;
  description: string;
  error: string | undefined;
  fixed: boolean;
  /** Takes the control a person starts with. */
  firstRef: ((node: HTMLElement | null) => void) | undefined;
}

/**
 * The person's private key file, opened as it is chosen. A file that needs a
 * passphrase stays chosen, unopened, while the passphrase is asked for. The
 * file and the passphrase are held here alone, until the file is open. The
 * passphrase field takes the focus, and a refused file is spoken, once the file
 * dialog has closed.
 */
function KeyFileField({
  signIn,
  onChange,
  description,
  error,
  fixed,
  firstRef,
}: SignInFieldProps<"key-file">) {
  const [locked, setLocked] = useState<{ file: File; asks: string }>();
  const [passphrase, setPassphrase] = useState("");
  const [opening, setOpening] = useState<"file" | "passphrase">();
  const [refusal, setRefusal] = useState<string>();
  const reading = useRef<AbortController>(undefined);
  const chosenAt = useRef<number>(undefined);
  const refusalText = useRef<HTMLParagraphElement>(null);
  const resetChoice = useRef<() => void>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const passphraseField = useRef<HTMLInputElement>(null);
  const passphraseForm = useRef<HTMLFormElement>(null);

  useEffect(() => () => reading.current?.abort(), []);
  useEffect(() => {
    if (locked === undefined) return;
    const timer = setTimeout(() => {
      if (focusNotMovedFrom(chooseButton.current))
        passphraseField.current?.focus();
    }, fileDialogWaitMs(chosenAt.current));
    return () => clearTimeout(timer);
  }, [locked]);

  /** Take the passphrase controls off the page. The focus moves only from one
   * of them or from nothing. */
  function dropPassphraseStep() {
    if (
      passphraseForm.current?.contains(document.activeElement) ||
      focusNotMovedFrom(null)
    )
      chooseButton.current?.focus();
    setLocked(undefined);
    setPassphrase("");
  }

  async function open(file: File, typed?: string) {
    reading.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    reading.current = controller;
    setOpening(typed === undefined ? "file" : "passphrase");
    setRefusal(undefined);
    try {
      const key = await openKeyFile(file, typed, signal);
      if (signal.aborted) return;
      if (typed !== undefined) dropPassphraseStep();
      onChange({ method: "key-file", keyFile: { name: file.name, key } });
    } catch (caught) {
      if (signal.aborted) return;
      const { message, cause } = caught as Error;
      if (cause !== undefined)
        whenDiagnostic(() => console.error("key file refused:", cause));
      const refused =
        caught instanceof BrowserSshKeyFileError ? caught.refusal : undefined;
      if (typed === undefined && refused === "passphrase-needed")
        setLocked({ file, asks: message });
      else {
        // No passphrase opens a file that cannot be read.
        if (typed !== undefined && refused === "unreadable")
          dropPassphraseStep();
        setRefusal(message);
      }
    }
    setOpening(undefined);
  }

  function choose(file: File | null) {
    if (file === null) return;
    resetChoice.current?.();
    chosenAt.current = performance.now();
    setLocked(undefined);
    setPassphrase("");
    onChange({ method: "key-file" });
    void open(file);
  }

  function cancel() {
    reading.current?.abort();
    setOpening(undefined);
    passphraseField.current?.focus();
  }

  const working = opening === "passphrase";
  const fileName = signIn.keyFile?.name ?? locked?.file.name;
  return (
    <Stack gap="xs">
      <Text size="sm" c="dimmed">
        {description}
      </Text>
      <div>
        <Group>
          <FileButton
            onChange={choose}
            resetRef={resetChoice}
            disabled={fixed}
            inputProps={{ "aria-label": "Choose private key file" }}
          >
            {(props) => (
              <BusyButton
                {...props}
                ref={(node) => {
                  chooseButton.current = node;
                  firstRef?.(node);
                }}
                variant="default"
                busy={opening === "file"}
                disabled={fixed}
              >
                Choose private key file
              </BusyButton>
            )}
          </FileButton>
        </Group>
        <Text size="sm" role="status" mt={fileName === undefined ? 0 : "xs"}>
          {signIn.keyFile !== undefined ? (
            <>
              <span className={styles.fileName}>{signIn.keyFile.name}</span> is
              open.
            </>
          ) : (
            locked !== undefined && (
              <>
                <span className={styles.fileName}>{locked.file.name}</span>{" "}
                {working
                  ? "is being opened. This can take a while."
                  : "is not open yet."}
              </>
            )
          )}
        </Text>
      </div>
      {locked !== undefined && (
        <form
          ref={passphraseForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (!working) void open(locked.file, passphrase);
          }}
        >
          <PasswordInput
            ref={passphraseField}
            label="Passphrase"
            description={locked.asks}
            value={passphrase}
            error={refusal}
            errorProps={{ role: "alert" }}
            readOnly={working}
            autoComplete="new-password"
            visibilityToggleFocusable
            onChange={(event) => {
              setPassphrase(event.currentTarget.value);
              setRefusal(undefined);
            }}
          />
          <Group mt="xs">
            <BusyButton type="submit" variant="default" busy={working}>
              Open key file
            </BusyButton>
            {working && (
              <Button variant="default" onClick={cancel}>
                Cancel
              </Button>
            )}
          </Group>
        </form>
      )}
      {refusal !== undefined && locked === undefined && (
        <>
          <Input.Error ref={refusalText}>{refusal}</Input.Error>
          <SpokenText parts={[refusalText]} />
        </>
      )}
      {error !== undefined && <Input.Error role="alert">{error}</Input.Error>}
    </Stack>
  );
}

/** The password typed for the SFTP account. Its field is `new-password`: the
 * value is the server's password, never one the browser saved for this
 * site. */
function PasswordField({
  signIn,
  onChange,
  description,
  error,
  fixed,
  firstRef,
}: SignInFieldProps<"password">) {
  return (
    <PasswordInput
      ref={firstRef}
      label={SFTP_PASSWORD_LABEL}
      description={description}
      value={signIn.password}
      error={error}
      errorProps={{ role: "alert" }}
      readOnly={fixed}
      autoComplete="new-password"
      visibilityToggleFocusable
      onChange={(event) =>
        onChange({ method: "password", password: event.currentTarget.value })
      }
    />
  );
}

/**
 * How a browser SFTP run signs in: with a password, or with the person's own
 * private key file. The caller holds `signIn` in memory until a run takes it or
 * it is stored for a saved exchange.
 */
export function SftpSignInFields({
  signIn,
  onChange,
  error,
  retry = false,
  saved = false,
  savedWithExchange = false,
  fixed = false,
  firstRef,
}: {
  signIn: SftpSignIn;
  onChange: (signIn: SftpSignIn) => void;
  error?: string | undefined;
  /** Whether the run before this one failed and dropped what it was given. */
  retry?: boolean;
  /** Whether what is given is to be stored for later runs too. */
  saved?: boolean;
  /** Whether the page offers, after the run, to save the exchange and what it
   * signed in with. */
  savedWithExchange?: boolean;
  /** Whether a started exchange took the choice, so nothing changes. */
  fixed?: boolean;
  firstRef?: (node: HTMLElement | null) => void;
}) {
  const shared = { onChange, error, fixed, firstRef };
  const describe = (retryDescription: string) =>
    saved
      ? SAVED_SIGN_IN_DESCRIPTION
      : retry
        ? retryDescription
        : savedWithExchange
          ? ONE_OFF_SIGN_IN_DESCRIPTION
          : RUN_SIGN_IN_DESCRIPTION;
  return (
    <Stack gap="xs">
      <Radio.Group
        label="Sign in with"
        value={signIn.method}
        onChange={(method) =>
          onChange(
            emptySftpSignIn(method === "key-file" ? "key-file" : "password"),
          )
        }
      >
        <Group gap="lg" mt={4}>
          <Radio value="password" label="Password" disabled={fixed} />
          <Radio value="key-file" label="Private key file" disabled={fixed} />
        </Group>
      </Radio.Group>
      {signIn.method === "password" ? (
        <PasswordField
          {...shared}
          signIn={signIn}
          description={describe(RETRY_PASSWORD_DESCRIPTION)}
        />
      ) : (
        <KeyFileField
          {...shared}
          signIn={signIn}
          description={describe(RETRY_KEY_FILE_DESCRIPTION)}
        />
      )}
    </Stack>
  );
}
