import { useState } from "react";

import {
  Alert,
  Button,
  Group,
  Stack,
  Text,
  Textarea,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconDownload,
  IconInfoCircle,
  IconUpload,
} from "@tabler/icons-react";

import { fieldSourceColumnTypes } from "@alcove/standardization/standardization";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  DISCLOSURE_LABELS,
  SEMANTIC_TYPE_LABELS,
  withIndefiniteArticle,
} from "@psi/metadataEditing";
import { exportLinkageTerms, importLinkageTerms } from "@psi/linkageTermsIO";
import { importedConstraintDivergenceMessage } from "@psi/authoring/advancedInvite";

import { triggerBlobDownload } from "./blobDownload";

import type { CleaningNotLoaded } from "@psi/authoring/advancedInvite";
import type { InviterEditor } from "@psi/inviterEditor";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const IMPORT_SUCCESS = "Imported. Review the loaded terms before you continue.";

/** Why one field's cleaning did not load, and what to do where a column
 * setting under Matching & sharing would load it on the next paste. */
function notLoadedSentence(entry: CleaningNotLoaded): string {
  const field = sanitizeForDisplay(entry.output);
  if (entry.reason === "column-not-stated")
    return (
      `${field}: nothing says which of your columns holds this Common ID. ` +
      "Choose its column under Cleaning."
    );
  const column = sanitizeForDisplay(entry.input);
  switch (entry.reason) {
    case "no-field":
      return `${field}: these terms declare no field of that name.`;
    case "no-column":
      return `${field}: your file has no column named ${column}.`;
    case "not-matching":
      return (
        `${field}: your column ${column} is not used to match. Set it to ` +
        `"${DISCLOSURE_LABELS.match}" under Matching & sharing, then paste ` +
        "the configuration again."
      );
    case "other-type":
      return (
        `${field}: your column ${column} is not ` +
        `${withIndefiniteArticle(SEMANTIC_TYPE_LABELS[entry.fieldType])} column. Set its type under ` +
        "Matching & sharing, then paste the configuration again."
      );
    case "other-name": {
      const label = SEMANTIC_TYPE_LABELS[entry.fieldType];
      if (
        entry.builtType !== undefined &&
        fieldSourceColumnTypes(entry.fieldType).includes(entry.builtType)
      )
        return (
          `${field}: ${withIndefiniteArticle(label)} field taken from your column ${column} ` +
          `loads only under its standard name, ${entry.fieldType}. Rename ` +
          "the field in the configuration, then paste the configuration again."
        );
      return (
        `${field}: the name ${field} cannot name ${withIndefiniteArticle(label)} field taken ` +
        `from your column ${column}` +
        (entry.builtType === undefined
          ? ""
          : ", because it is the standard name of " +
            `${withIndefiniteArticle(SEMANTIC_TYPE_LABELS[entry.builtType])} field`) +
        ". Rename the field in the configuration, then paste the " +
        "configuration again."
      );
    }
  }
}

/** What an import left undone, as its notice is titled. */
function notLoadedTitle(notLoaded: ReadonlyArray<CleaningNotLoaded>): string {
  return notLoaded.every(({ reason }) => reason === "column-not-stated")
    ? "A Common ID has no column yet"
    : "Some cleaning steps were not loaded";
}

/** The import confirmation, stating for each field whose cleaning in the
 * pasted configuration did not load why it did not, and naming each Common ID
 * whose column is still to choose. The names come from the pasted document, so
 * each is sanitized for display. */
function importConfirmation(
  notLoaded: ReadonlyArray<CleaningNotLoaded>,
): string {
  if (notLoaded.length === 0) return IMPORT_SUCCESS;
  return [
    notLoaded.every(({ reason }) => reason === "column-not-stated")
      ? "Imported, but not every Common ID has a column."
      : "Imported, but some cleaning steps were not loaded.",
    ...notLoaded.map(notLoadedSentence),
    "Review the loaded terms before you continue.",
  ].join(" ");
}

/**
 * Import or export linkage terms as JSON/YAML, for authoring outside the GUI
 * controls. Export writes the snake_case on-disk form (the "exported from the
 * GUI" reference). Import routes through {@link importLinkageTerms} -- which
 * validates through `safeParseLinkageTerms`, the single validation source --
 * then loads the document (`pasted`) and refuses it where the loaded
 * draft would emit per-field constraints other than the document's
 * ({@link importedConstraintDivergenceMessage}), so they cannot reach the
 * draft past the GUI's own controls. A rejected import shows a readable,
 * value-free error and leaves the draft untouched. A pasted configuration's
 * cleaning steps load with its terms, and each field whose steps did not load,
 * or whose column is still to choose, is named.
 */
export function TermsImportExport({
  currentTerms,
  pasted,
  onImport,
}: {
  /** The terms the current draft represents, for export. */
  currentTerms: LinkageTerms;
  /** The editor validated terms, and a pasted configuration's cleaning steps,
   * load to, and the cleaning that did not load. Puts nothing in place: the
   * refusal is decided on the editor it returns. */
  pasted: (
    terms: LinkageTerms,
    standardization: Standardization | undefined,
  ) => { editor: InviterEditor; notLoaded: ReadonlyArray<CleaningNotLoaded> };
  /** Called with the editor an import that was not refused loaded. */
  onImport: (editor: InviterEditor) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  // The cleaning the last import did not load; undefined until an import
  // succeeds.
  const [imported, setImported] = useState<ReadonlyArray<CleaningNotLoaded>>();

  const handleImport = () => {
    setImported(undefined);
    const result = importLinkageTerms(text);
    if (!result.success) {
      setError(result.error);
      return;
    }
    // Refuse a document whose per-field constraints the loaded draft would
    // silently normalize away (the editor cannot represent custom constraints),
    // which would otherwise generate a different agreement than the document
    // declared.
    const loaded = pasted(result.terms, result.standardization);
    const constraintDivergence = importedConstraintDivergenceMessage(
      result.terms,
      loaded.editor.draft,
    );
    if (constraintDivergence !== undefined) {
      setError(constraintDivergence);
      return;
    }
    setError(undefined);
    onImport(loaded.editor);
    setImported(loaded.notLoaded);
    // Clear the consumed document so a later Reset + Import cannot silently
    // re-import this now-stale paste (the Import button disables on empty text).
    setText("");
  };

  // A single message for the persistent live region below. Conditionally-mounted
  // alerts are missed by screen readers that only watch regions already in the DOM,
  // so the announcement lives in an always-present region whose content changes.
  const liveMessage =
    error ?? (imported !== undefined ? importConfirmation(imported) : "");

  return (
    <Stack gap="sm">
      <div>
        <Text size="sm" fw={600}>
          Import or export
        </Text>
        <Text size="xs" c="dimmed">
          Export the current terms to a JSON or YAML document, or paste one
          below to load it. Everything stays in your browser.
        </Text>
      </div>

      <Group gap="sm">
        <Button
          variant="default"
          size="xs"
          leftSection={<IconDownload size={14} aria-hidden />}
          onClick={() =>
            triggerBlobDownload(
              "linkage-terms.json",
              exportLinkageTerms(currentTerms, "json"),
              "application/json",
            )
          }
        >
          Download JSON
        </Button>
        <Button
          variant="default"
          size="xs"
          leftSection={<IconDownload size={14} aria-hidden />}
          onClick={() =>
            triggerBlobDownload(
              "linkage-terms.yaml",
              exportLinkageTerms(currentTerms, "yaml"),
              "application/yaml",
            )
          }
        >
          Download YAML
        </Button>
      </Group>

      <Textarea
        label="Paste a JSON or YAML linkage-terms document to import"
        value={text}
        onChange={(e) => {
          setText(e.currentTarget.value);
          setImported(undefined);
          setError(undefined);
        }}
        autosize
        minRows={3}
        maxRows={12}
        placeholder="{ ... }"
        styles={{ input: { fontFamily: "monospace" } }}
      />
      {/* Visual-only status; the persistent live region holds the announcement
          at the end so it is not missed when newly mounted. */}
      {error !== undefined && (
        <Alert
          role="alert"
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title="Could not import these terms"
        >
          {error}
        </Alert>
      )}
      {imported !== undefined && imported.length > 0 && (
        // A note, not a second live region: the persistent region below
        // announces the same text.
        <Alert
          role="note"
          color="info"
          icon={<IconInfoCircle aria-hidden />}
          title={notLoadedTitle(imported)}
        >
          {importConfirmation(imported)}
        </Alert>
      )}
      {imported !== undefined && imported.length === 0 && (
        <Text size="xs" c="success">
          {IMPORT_SUCCESS}
        </Text>
      )}
      <Group>
        <Button
          size="xs"
          leftSection={<IconUpload size={14} aria-hidden />}
          onClick={handleImport}
          disabled={text.trim() === ""}
        >
          Import
        </Button>
      </Group>

      {/* Persistent polite live region: always in the DOM, only its text changes,
          so the import result is announced reliably (the visual alert/text above
          mirror it). */}
      <VisuallyHidden role="status" aria-live="polite">
        {liveMessage}
      </VisuallyHidden>
    </Stack>
  );
}
