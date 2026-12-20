import fs from "node:fs";

import { expect } from "vitest";

/**
 * The variables that put the default signing folder at `<configHome>/alcove`
 * on any platform: `LOCALAPPDATA` on Windows, `XDG_CONFIG_HOME` elsewhere.
 *
 * @internal test-only helper
 */
export function configHomeVariables(
  configHome: string,
): Record<string, string> {
  return { XDG_CONFIG_HOME: configHome, LOCALAPPDATA: configHome };
}

/**
 * Fail where Alcove put anything in the per-user folder `configHome`. Windows
 * itself writes there, so the folder need not be empty.
 *
 * @internal test-only helper
 */
export function expectNoSigningFolder(configHome: string): void {
  expect(fs.readdirSync(configHome)).not.toContain("alcove");
}

/**
 * Run `body` with the environment variables set as given, `undefined` deleting
 * one, restoring them afterwards.
 *
 * @internal test-only helper
 */
export async function withSigningEnvironment<T>(
  variables: Record<string, string | undefined>,
  body: () => Promise<T>,
): Promise<T> {
  const previous = Object.fromEntries(
    Object.keys(variables).map((name) => [name, process.env[name]]),
  );
  for (const [name, value] of Object.entries(variables)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await body();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/**
 * Run `body` outside the image, with the default signing folder at
 * `<configHome>/alcove`.
 *
 * @internal test-only helper
 */
export function withConfigHome<T>(
  configHome: string,
  body: () => Promise<T>,
): Promise<T> {
  return withSigningEnvironment(
    { ...configHomeVariables(configHome), ALCOVE_SIGNING_DIR: undefined },
    body,
  );
}
