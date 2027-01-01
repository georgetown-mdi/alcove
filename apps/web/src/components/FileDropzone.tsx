import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Text, VisuallyHidden } from "@mantine/core";

import { Dropzone } from "@mantine/dropzone";

import styles from "@styles/app.module.css";

import {
  AFTER_FILE_DIALOG_MS,
  fileDialogWaitMs,
} from "./useDeferredAnnouncement";

import type { DropzoneProps } from "@mantine/dropzone";

/** One choice of a file with a drop zone: a new object each time, since a
 * second file can have the same name. */
export interface FileChoice {
  name: string;
  /** When it was chosen, on the `performance.now()` clock. */
  chosenAt: number;
  /** Whether it was dropped on the zone, so that no file dialog was open. */
  dropped: boolean;
}

/**
 * What the zone's status region says: the name of the chosen file, once the
 * page has it, each time one is chosen, and `alsoSaid` after it. `picked` is
 * the last choice made with the zone. `readFrom`, from a page that reads a file
 * before it names it, is the choice its file was read from: nothing is said
 * while that is not `picked`. Nothing is said of a file the page had when the
 * zone was shown. A `refusal` is spoken once for each `refusals`, the number of
 * refused choices. A name that has not been spoken when the page still shows a
 * refusal is of a file chosen before the refused one, and is spoken as that.
 */
function useChosenSpoken({
  chosenName,
  picked,
  readFrom,
  loading,
  alsoSaid,
  refusal,
  refusals,
}: {
  chosenName: string | undefined;
  picked: FileChoice | undefined;
  readFrom: FileChoice | undefined;
  loading: boolean;
  alsoSaid: string | undefined;
  refusal: string | undefined;
  refusals: number;
}): string {
  const [spoken, setSpoken] = useState("");
  const answered = useRef({ chosenName, picked });
  const refusalsSpoken = useRef(refusals);
  useEffect(() => {
    setSpoken("");
    if (loading) return;
    if (chosenName === undefined) answered.current = { chosenName, picked };
    const last = answered.current;
    // The page may not have read the last choice yet.
    const lastRead =
      readFrom === undefined || picked === undefined || readFrom === picked;
    const nameDue =
      chosenName !== undefined &&
      lastRead &&
      (chosenName !== last.chosenName ||
        (picked !== last.picked && picked?.name === chosenName));
    const refusalDue =
      refusal !== undefined && refusals !== refusalsSpoken.current;
    if (!nameDue && !refusalDue) return;
    // The dialog closed at the choice, so a read's time counts toward the wait.
    const wait =
      readFrom === undefined || refusal !== undefined
        ? AFTER_FILE_DIALOG_MS
        : fileDialogWaitMs(readFrom.chosenAt);
    const timer = setTimeout(() => {
      refusalsSpoken.current = refusals;
      const said = refusal === undefined ? [] : [refusal];
      if (nameDue) {
        answered.current = { chosenName, picked };
        said.push(
          `You chose ${chosenName}${refusal === undefined ? "" : " before that"}.`,
        );
        if (alsoSaid !== undefined) said.push(alsoSaid);
      }
      setSpoken(said.join(" "));
    }, wait);
    return () => clearTimeout(timer);
  }, [chosenName, picked, readFrom, loading, alsoSaid, refusal, refusals]);
  return spoken;
}

/**
 * A drop zone for one file. The file button inside it, not the zone around it,
 * takes the focus and the name: `label`. A browser says the name of the file an
 * input holds, or that none is chosen, so an input that does not hold the file
 * the page has, as a dropped or a sample one, is given an empty file of that
 * name, which nothing reads. `label` has the name only while the chooser is
 * open, which empties the input. An input whose file the page dropped is
 * replaced: NVDA still read the old name from an emptied one.
 *
 * The page keeps the text of a refusal, from `onReject` until it takes a file
 * chosen after that, by the zone or in another way.
 * The zone shows it, and its status region speaks it once the file dialog has
 * closed: an alert was spoken while the dialog still closed, and not heard.
 */
export function FileDropzone({
  label,
  chosenName,
  readFrom,
  prompt,
  maxMb,
  disabled = false,
  loading = false,
  alsoSaid,
  refusal,
  onFile,
  onReject,
  ...zone
}: Pick<
  DropzoneProps,
  "accept" | "disabled" | "loading" | "maxSize" | "mt" | "onReject" | "openRef"
> & {
  /** Which file the zone takes. */
  label: string;
  /** The name of the file it holds. */
  chosenName: string | undefined;
  /** For a page that reads a file before it names it: the choice `chosenName`
   * was read from. The wait before the name is spoken counts from it. */
  readFrom?: FileChoice | undefined;
  prompt: string;
  /** The largest file taken, in megabytes. */
  maxMb: number;
  /** What the choice of the file changed elsewhere on the page, as a sentence
   * spoken after its name. */
  alsoSaid?: string | undefined;
  /** Why the last file was refused, while that stands. */
  refusal: string | undefined;
  onFile: (file: File, choice: FileChoice) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [heldByInput, setHeldByInput] = useState(false);
  const [picked, setPicked] = useState<FileChoice>();
  const [refusals, setRefusals] = useState(0);
  const spoken = useChosenSpoken({
    chosenName,
    picked,
    readFrom,
    loading,
    alsoSaid,
    refusal,
    refusals,
  });
  const [dropped, setDropped] = useState(0);
  const namedBefore = useRef(chosenName);

  const fileInput = () =>
    root.current?.querySelector<HTMLInputElement>('input[type="file"]');
  function matchInputToChosen() {
    const input = fileInput();
    if (input == null) return;
    if (chosenName === undefined) input.value = "";
    else if (input.files?.item(0)?.name !== chosenName) {
      const named = new DataTransfer();
      named.items.add(new File([], chosenName));
      input.files = named.files;
    }
    setHeldByInput(chosenName !== undefined);
  }
  // The zone answers a closed chooser only where the zone opened it.
  useEffect(() => {
    const input = fileInput();
    input?.addEventListener("cancel", matchInputToChosen);
    return () => input?.removeEventListener("cancel", matchInputToChosen);
  });
  // While a file is read, the input holds one the page does not name yet.
  useLayoutEffect(() => {
    if (loading) return;
    matchInputToChosen();
    if (
      chosenName === undefined &&
      namedBefore.current !== undefined &&
      root.current?.contains(document.activeElement) === false
    )
      setDropped((count) => count + 1);
    namedBefore.current = chosenName;
  }, [chosenName, loading]);

  const zoneShown = (
    <Dropzone
      key={dropped}
      {...zone}
      ref={root}
      className={styles.dropzone}
      disabled={disabled}
      loading={loading}
      multiple={false}
      tabIndex={-1}
      // While a file is read the button keeps the focus and opens nothing: the
      // zone would drop what is chosen.
      onClickCapture={(event) => {
        if (loading) event.preventDefault();
      }}
      inputProps={{
        "aria-label":
          chosenName === undefined || heldByInput
            ? label
            : `${label}, chosen: ${chosenName}`,
        "aria-disabled": loading || undefined,
        disabled,
        tabIndex: 0,
        // The zone empties the input before it opens it; the keyboard opens the
        // input itself, which sends no change for the file it still holds.
        onClick: (event) => {
          event.currentTarget.value = "";
          setHeldByInput(false);
        },
      }}
      // Mantine's type leaves out the event, which the zone below it passes on.
      onDrop={(files, event?: { type: string }) => {
        const file = files.at(0);
        if (file === undefined) return;
        // A pick under the chosen name changes nothing the effect watches.
        if (
          chosenName !== undefined &&
          fileInput()?.files?.item(0)?.name === chosenName
        )
          setHeldByInput(true);
        const choice = {
          name: file.name,
          chosenAt: performance.now(),
          dropped: event?.type === "drop",
        };
        setPicked(choice);
        onFile(file, choice);
      }}
      onReject={(rejections) => {
        matchInputToChosen();
        setRefusals((count) => count + 1);
        onReject?.(rejections);
      }}
      // Opening the chooser from the zone empties the input.
      onFileDialogCancel={matchInputToChosen}
    >
      <p>
        <strong>{prompt}</strong>
      </p>
      <p className={styles.dropzoneMax}>(Max file size: {maxMb} MB)</p>
    </Dropzone>
  );
  return (
    <>
      {zoneShown}
      <VisuallyHidden role="status">{spoken}</VisuallyHidden>
      {refusal !== undefined && (
        <Text c="error" size="sm" mt="xs">
          {refusal}
        </Text>
      )}
    </>
  );
}
