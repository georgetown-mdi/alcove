// A run-level vitest `globalSetup` for the temporary folder. macOS reaches its
// own through a symbolic link (/var -> /private/var), while a program such as
// the CLI reports the resolved path of a file it was given and a child process
// reads its working directory back resolved. Setting TMPDIR to the real path
// before the workers start gives them, and their children, one spelling.

import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

export default function setup() {
  const real = realpathSync(tmpdir());
  if (real !== tmpdir()) process.env.TMPDIR = real;
}
