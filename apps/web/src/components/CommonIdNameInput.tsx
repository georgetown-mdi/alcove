import { TextInput } from "@mantine/core";

import { ColumnName } from "@components/ColumnName";
import { ErrorAfterLeavingField } from "@components/ErrorAfterLeavingField";

import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import type { CommonIdField } from "@psi/authoring/advancedInvite";

/**
 * The name of one common ID field, which the partner reads beside "Common ID".
 */
export function CommonIdNameInput({
  field,
  onChange,
}: {
  field: CommonIdField;
  onChange: (typed: string) => void;
}) {
  return (
    <ErrorAfterLeavingField
      input={TextInput}
      // It starts filled in, so an empty one was emptied.
      emptied
      label={
        <>
          Common ID name for <ColumnName name={field.column} />
        </>
      }
      description='Your partner sees this name beside "Common ID" in the terms.'
      value={field.typed}
      maxLength={MAX_NAME_LENGTH}
      error={field.problem}
      errorProps={{ role: "alert" }}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}
