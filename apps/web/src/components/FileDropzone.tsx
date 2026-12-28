import { useLayoutEffect, useRef, useState } from "react";

import { Dropzone } from "@mantine/dropzone";

import styles from "@styles/app.module.css";

import type { DropzoneProps } from "@mantine/dropzone";

/**
 * A drop zone for one file. The file button inside it, not the zone around it,
 * takes the focus and the name: `label`. A browser says the name of the file an
 * input holds, so `label` has the chosen file's name only where the input does
 * not hold it, as for a dropped or a sample file. An input holding any other
 * file is emptied.
 */
export function FileDropzone({
  label,
  chosenName,
  prompt,
  maxMb,
  disabled = false,
  loading = false,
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
  onFile: (file: File) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [heldByInput, setHeldByInput] = useState(false);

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
    if (!loading) matchInputToChosen();
  }, [chosenName, loading]);

  return (
    <Dropzone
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
}
