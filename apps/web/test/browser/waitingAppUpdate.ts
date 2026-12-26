import { registerAppShell } from "@utils/appShellUpdate";

import type { ShellContainer, ShellWorker } from "@utils/appShellUpdate";

/**
 * Register a page with an update waiting, recording in order what pressing
 * Reload does: ask the waiting worker to take over, and reload. The page never
 * unloads, as when the user answers the prompt with Stay. `resetAppShellUpdate`
 * undoes it.
 */
export async function pageWithUpdateWaiting(): Promise<Array<string>> {
  const steps: Array<string> = [];
  const claims: Array<() => void> = [];
  const worker = (onMessage: () => void): ShellWorker => ({
    state: "installed",
    postMessage: onMessage,
    addEventListener: () => undefined,
  });
  const registration = {
    installing: null,
    waiting: worker(() => {
      steps.push("take over");
      setTimeout(() => {
        steps.push("landed");
        for (const claim of claims) claim();
      });
    }),
    addEventListener: () => undefined,
    update: () => Promise.resolve(),
  };
  const container: ShellContainer = {
    controller: worker(() => undefined),
    register: () => Promise.resolve(registration),
    addEventListener: (_type, listener) => claims.push(listener),
  };
  await registerAppShell(container, {
    reload: () => steps.push("reload"),
    onPageUnloading: () => undefined,
  });
  return steps;
}
