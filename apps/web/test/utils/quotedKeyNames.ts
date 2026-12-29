/**
 * Names a partner could give a key, each with what a "Matched on" row shows of
 * it between its quotes. `kept` is how many characters of a long name the page
 * keeps before its truncation marker.
 */
export function quotedKeyNames(kept: number): Array<[string, string, string]> {
  const filler = (length: number) => "K".repeat(length);
  const rest = filler(300);
  const marker = "...[truncated]";
  const armor = (edge: string) => `-----${edge} OPENSSH PRIVATE KEY-----`;
  const keyBlock = `${armor("BEGIN")}unrepeatable-secret${armor("END")}`;
  const redacted = "org [redacted private key]";
  const same = (label: string, name: string): [string, string, string] => [
    label,
    name,
    name,
  ];
  return [
    same("that spells out a field list", "SSN + DOB (SSN - date of birth)"),
    same("with balanced brackets", "a (b) c"),
    same("with unbalanced brackets", "a) (SSN - county"),
    ["with a quote", 'a" (SSN) "b', 'a\\" (SSN) \\"b'],
    ["with a backslash before a quote", 'a\\"b', 'a\\\\\\"b'],
    [
      "cut just after a quote",
      `${filler(kept - 1)}"${rest}`,
      `${filler(kept - 1)}\\"${marker}`,
    ],
    [
      "cut before a backslash",
      `${filler(kept - 1)}\\${rest}`,
      `${filler(kept - 1)}${marker}`,
    ],
    [
      "cut before an escape",
      `${filler(kept - 3)}\u202e${rest}`,
      `${filler(kept - 3)}${marker}`,
    ],
    [
      "cut just after an escape",
      `${filler(kept - 6)}\u202e${rest}`,
      `${filler(kept - 6)}\\u202e${marker}`,
    ],
    [
      "cut after a private-key block",
      `org ${keyBlock}${rest}`,
      `${redacted}${filler(kept - redacted.length)}${marker}`,
    ],
  ];
}
