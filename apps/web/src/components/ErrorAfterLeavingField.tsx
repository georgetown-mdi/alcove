import { useErrorAfterLeaving } from "@components/useErrorAfterLeaving";

import type { ComponentProps, ComponentType } from "react";
import type {
  PasswordInput,
  TextInput,
  TextInputProps,
  Textarea,
} from "@mantine/core";

/** The Mantine inputs {@link ErrorAfterLeavingField} draws. */
type TypedInput = typeof PasswordInput | typeof TextInput | typeof Textarea;

/**
 * A field that is checked as the person types, drawn with `input` and taking
 * its props. `error` shows when {@link useErrorAfterLeaving} says to, which
 * takes `waits` and `emptied` and starts again each time the field appears.
 */
export function ErrorAfterLeavingField<TInput extends TypedInput>({
  input,
  waits,
  emptied,
  ...props
}: ComponentProps<TInput> & {
  input: TInput;
  value: string;
  error: string | undefined;
  waits?: boolean;
  emptied?: boolean;
}) {
  // The three inputs differ in props this component only passes on.
  const Input = input as ComponentType<TextInputProps>;
  const { value, error, onBlur, onChange, ...passedOn } =
    props as TextInputProps & { value: string; error: string | undefined };
  const shown = useErrorAfterLeaving(value, error, {
    ...(waits !== undefined && { waits }),
    ...(emptied !== undefined && { emptied }),
  });
  return (
    <Input
      {...passedOn}
      value={value}
      error={shown.error}
      onBlur={(event) => {
        shown.onLeave();
        onBlur?.(event);
      }}
      onChange={(event) => {
        shown.onType();
        onChange?.(event);
      }}
    />
  );
}
