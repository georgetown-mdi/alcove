import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { VisuallyHidden } from "@mantine/core";

import { Dropzone } from "@mantine/dropzone";

import styles from "@styles/app.module.css";

import type { DropzoneProps } from "@mantine/dropzone";

/** How long after a file is chosen its name is spoken: the file dialog has
 * closed by then, and the button the focus is back on has been read. */
const CHOSEN_SPOKEN_DELAY_MS = 1000;

/**
 * What the zone's status region says: the name of the chosen file, once the
 * page has it, each time one is chosen, and `alsoSaid` after it. `picked` is
 * the last file taken with the zone, a new object each time, since a second
 * file can have the same name. Nothing is said of a file the page had when the
 * zone was shown.
 */
function useChosenSpoken({
  chosenName,
  picked,
  loading,
  alsoSaid,
}: {
  chosenName: string | undefined;
  picked: { name: string } | undefined;
  loading: boolean;
  alsoSaid: string | undefined;
}): string {
  const [spoken, setSpoken] = useState("");
  const answered = useRef({ chosenName, picked });
  useEffect(() => {
    setSpoken("");
    if (loading) return;
    if (chosenName === undefined) {
      answered.current = { chosenName, picked };
      return;
    }
    const last = answered.current;
    if (
      chosenName === last.chosenName &&
      (picked === last.picked || picked?.name !== chosenName)
    )
      return;
    const timer = setTimeout(() => {
      answered.current = { chosenName, picked };
      setSpoken(
        `You chose ${chosenName}.${alsoSaid === undefined ? "" : ` ${alsoSaid}`}`,
      );
    }, CHOSEN_SPOKEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [chosenName, picked, loading, alsoSaid]);
  return spoken;
}

/**
 * A drop zone for one file. The file button inside it, not the zone around it,
 * takes the focus and the name: `label`. A browser says the name of the file an
 * input holds, so `label` has the chosen file's name only where the input does
 * not hold it, as for a dropped or a sample file. An input holding any other
 * file is emptied, and one whose file the page dropped is replaced: NVDA still
 * read the old name from an emptied one.
 */
export function FileDropzone({
  label,
  chosenName,
  prompt,
  maxMb,
  disabled = false,
  loading = false,
  alsoSaid,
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
  prompt: string;
  /** The largest file taken, in megabytes. */
  maxMb: number;
  /** What the choice of the file changed elsewhere on the page, as a sentence
   * spoken after its name. */
  alsoSaid?: string | undefined;
  onFile: (file: File) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [heldByInput, setHeldByInput] = useState(false);
  const [picked, setPicked] = useState<{ name: string }>();
  const spoken = useChosenSpoken({ chosenName, picked, loading, alsoSaid });
  const [dropped, setDropped] = useState(0);
  const namedBefore = useRef(chosenName);

  function matchInputToChosen() {
    const input =
      root.current?.querySelector<HTMLInputElement>('input[type="file"]');
    if (input == null) return;
    const held =
      chosenName !== undefined && input.files?.item(0)?.name === chosenName;
    if (!held) input.value = "";
    setHeldByInput(held);
  }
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
      onDrop={(files) => {
        const file = files.at(0);
        if (file === undefined) return;
        // A pick under the chosen name changes nothing the effect watches.
        const input =
          root.current?.querySelector<HTMLInputElement>('input[type="file"]');
        if (
          chosenName !== undefined &&
          input?.files?.item(0)?.name === chosenName
        )
          setHeldByInput(true);
        setPicked({ name: file.name });
        onFile(file);
      }}
      onReject={(rejections) => {
        matchInputToChosen();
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
    </>
  );
}
