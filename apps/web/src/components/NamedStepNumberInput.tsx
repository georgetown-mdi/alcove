import { IconChevronDown, IconChevronUp } from "@tabler/icons-react";
import { NumberInput, UnstyledButton } from "@mantine/core";
import { useRef } from "react";

import styles from "@styles/app.module.css";

import type { NumberInputHandlers, NumberInputProps } from "@mantine/core";

/** The step buttons' names: "One more day of inactivity", "Five fewer
 * hours of window length", or "Increase Length" where the field counts nothing
 * with a name. The field name keeps two fields sharing a unit apart. */
function stepButtonNames(
  step: number,
  stepUnit: string | undefined,
  fieldName: string,
): { up: string; down: string } {
  if (stepUnit === undefined)
    return { up: `Increase ${fieldName}`, down: `Decrease ${fieldName}` };
  const amount = step === 1 ? "One" : String(step);
  const unit = step === 1 ? stepUnit : `${stepUnit}s`;
  return {
    up: `${amount} more ${unit} of ${fieldName}`,
    down: `${amount} fewer ${unit} of ${fieldName}`,
  };
}

/**
 * A Mantine NumberInput whose step buttons are named controls rather than
 * Mantine's own, which are unnamed, for every number field. The buttons stay
 * out of the Tab order, as Mantine's are: the arrow keys step the focused
 * field.
 */
export function NamedStepNumberInput({
  stepUnit,
  fieldName,
  ...props
}: Omit<NumberInputProps, "rightSection" | "handlersRef"> & {
  /** The singular unit one step adds or removes ("day", "hour"). */
  stepUnit?: string;
  /** The field's name as the step buttons say it: in lower case
   * ("inactivity") beside a unit, its label without one. */
  fieldName: string;
}) {
  const handlers = useRef<NumberInputHandlers>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const { value, min, max, disabled, readOnly } = props;
  const names = stepButtonNames(props.step ?? 1, stepUnit, fieldName);
  const atMax = typeof value === "number" && max !== undefined && value >= max;
  const atMin = typeof value === "number" && min !== undefined && value <= min;
  const step = (direction: "up" | "down") => {
    if (direction === "up") handlers.current?.increment();
    else handlers.current?.decrement();
    input.current?.focus();
  };
  return (
    <NumberInput
      {...props}
      ref={input}
      handlersRef={handlers}
      rightSection={
        readOnly === true ? undefined : (
          <div className={styles.stepControls}>
            <UnstyledButton
              className={styles.stepControl}
              tabIndex={-1}
              aria-label={names.up}
              disabled={disabled === true || atMax}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => step("up")}
            >
              <IconChevronUp size={14} aria-hidden="true" />
            </UnstyledButton>
            <UnstyledButton
              className={styles.stepControl}
              tabIndex={-1}
              aria-label={names.down}
              disabled={disabled === true || atMin}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => step("down")}
            >
              <IconChevronDown size={14} aria-hidden="true" />
            </UnstyledButton>
          </div>
        )
      }
    />
  );
}
