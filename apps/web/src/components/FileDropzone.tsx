import { Dropzone } from "@mantine/dropzone";

import styles from "@styles/app.module.css";

import type { DropzoneProps } from "@mantine/dropzone";

/**
 * A drop zone for one file. The file button inside it, not the zone around it,
 * takes the focus and the name: `label`, with the chosen file's name once there
 * is one.
 */
export function FileDropzone({
  label,
  chosenName,
  prompt,
  maxMb,
  disabled = false,
  loading = false,
  onFile,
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
  return (
    <Dropzone
      {...zone}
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
          chosenName === undefined ? label : `${label}, chosen: ${chosenName}`,
        "aria-disabled": loading || undefined,
        disabled,
        tabIndex: 0,
        // The zone empties the input before it opens it; the keyboard opens the
        // input itself, which sends no change for the file it still holds.
        onClick: (event) => {
          event.currentTarget.value = "";
        },
      }}
      onDrop={(files) => {
        const file = files.at(0);
        if (file !== undefined) onFile(file);
      }}
    >
      <p>
        <strong>{prompt}</strong>
      </p>
      <p className={styles.dropzoneMax}>(Max file size: {maxMb} MB)</p>
    </Dropzone>
  );
}
