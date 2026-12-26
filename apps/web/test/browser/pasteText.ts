/** Paste `text` into `field` as the browser would, and report whether the
 * field itself took it: false where a paste handler did. */
export function pasteText(field: Element, text: string): boolean {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  return field.dispatchEvent(
    new ClipboardEvent("paste", {
      clipboardData,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** Everything the page shows or holds in a field, as one string. */
export function shownAndHeldText(): string {
  const held = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea",
    ),
  ].map((field) => field.value);
  return [document.documentElement.outerHTML, ...held].join("\n");
}
