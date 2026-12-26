import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterAll } from "vitest";

// Every test file runs as in the image with no signing folder mounted, so the
// default signing identity is the working folder's. A test of a mounted folder
// sets ALCOVE_SIGNING_DIR to one that exists, and one of a console outside the
// image empties it, which leaves the account's folder, a temporary one here.
const signingHome = mkdtempSync(path.join(tmpdir(), "alcove-signing-home-"));
process.env["XDG_CONFIG_HOME"] = signingHome;
process.env["LOCALAPPDATA"] = signingHome;
process.env["ALCOVE_SIGNING_DIR"] = path.join(signingHome, "not-mounted");

afterAll(() => {
  rmSync(signingHome, { recursive: true, force: true });
});
