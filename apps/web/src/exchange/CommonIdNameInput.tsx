import { useState } from "react";

import { TextInput } from "@mantine/core";

import { normalizeLinkageTermsText } from "@psi/linkageTermsText";

import { ColumnName } from "@components/ColumnName";

import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import type { CommonIdField } from "@psi/authoring/advancedInvite";

/**
 * The name of one common ID field, which the partner reads beside "Common ID".
 * The text as typed is held here while the draft's normalized name matches it,
 * so a space can be typed at the end of a word.
 */
export function CommonIdNameInput({
  field,
  onChange,
}: {
  field: CommonIdField;
  onChange: (typed: string) => void;
}) {
  const [text, setText] = useState(field.typed);
  const shown =
    normalizeLinkageTermsText(text) === normalizeLinkageTermsText(field.typed)
      ? text
      : field.typed;
  return (
    <TextInput
      label={
        <>
          Common ID name for <ColumnName name={field.column} />
        </>
      }
      description='Your partner sees this name beside "Common ID" in the terms.'
      value={shown}
      maxLength={MAX_NAME_LENGTH}
      error={field.problem}
      errorProps={{ role: "alert" }}
      onChange={(event) => {
        setText(event.currentTarget.value);
        onChange(event.currentTarget.value);
      }}
    />
  );
}
