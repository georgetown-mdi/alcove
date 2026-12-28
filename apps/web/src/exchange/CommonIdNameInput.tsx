import { TextInput } from "@mantine/core";

import { ColumnName } from "@components/ColumnName";
import { useErrorAfterLeaving } from "@components/useErrorAfterLeaving";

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
  // It starts filled in, so an empty one was emptied.
  const name = useErrorAfterLeaving(field.typed, field.problem, {
    emptied: true,
  });
  return (
    <TextInput
      label={
        <>
          Common ID name for <ColumnName name={field.column} />
        </>
      }
      description='Your partner sees this name beside "Common ID" in the terms.'
      value={field.typed}
      maxLength={MAX_NAME_LENGTH}
      error={name.error}
      errorProps={{ role: "alert" }}
      onBlur={name.onLeave}
      onChange={(event) => {
        name.onType();
        onChange(event.currentTarget.value);
      }}
    />
  );
}
