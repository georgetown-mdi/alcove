import { expect, vi } from "vitest";

import { page } from "vitest/browser";

import styles from "@styles/app.module.css";

/** The line beside the button over a file read as one column. */
export const ONE_COLUMN_LINE = "Set how your file separates fields to proceed.";

/** Whether the line beside a held button is the gray of a value still to be
 * filled in or the red of one refused, read from what is painted. */
export async function heldLineColor(
  text: string | RegExp,
): Promise<"gray" | "red"> {
  // The line is also spoken, by a region of its own.
  const line = await vi.waitFor(() => {
    const shown = page
      .getByText(text)
      .elements()
      .filter((element) => element.getAttribute("role") !== "status");
    expect(shown).toHaveLength(1);
    return shown[0];
  });
  await expect.element(line).toBeVisible();
  const painted = (className: string): string => {
    const sample = document.createElement("p");
    sample.className = className;
    line.after(sample);
    const { color } = getComputedStyle(sample);
    sample.remove();
    return color;
  };
  const gray = painted(styles.statusLine);
  const red = painted(`${styles.statusLine} ${styles.statusLineDanger}`);
  expect(gray).not.toBe(red);
  const { color } = getComputedStyle(line);
  expect([gray, red]).toContain(color);
  return color === red ? "red" : "gray";
}

/** The file step shows one box, which says why the file cannot be matched, and
 * the line beside its button. */
export async function expectOneRefusal(
  container: HTMLElement,
  reason: string,
  line = "Choose a file that can be matched to proceed.",
): Promise<void> {
  const box = page.getByRole("group", { name: "This file cannot be matched" });
  await expect.element(box).toBeVisible();
  await expect.element(box).toMatchTextContent(reason);
  expect(container.querySelectorAll(".mantine-Alert-root")).toHaveLength(1);
  expect(container.querySelector('section[aria-label="Problems"]')).toBeNull();
  expect(await heldLineColor(line)).toBe("red");
  expect(container.textContent).not.toContain("needed to proceed");
}
