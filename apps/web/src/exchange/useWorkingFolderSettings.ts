import { useEffect, useRef, useState } from "react";

import { fetchWorkingFolderSettings } from "@psi/jobClient/workingFolderSettingsClient";

import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/**
 * The settings of the `alcove.yaml` in the console's working folder, read
 * from `alcove config show` each time `active` becomes true or any of
 * `readAgainOn` changes, and when the tab regains focus while `active`. A read started on
 * return does not overlap one in flight, and keeps the held answer where it
 * does not answer. The answer is held after `active` turns false, and is
 * undefined until the first read answers.
 */
export function useWorkingFolderSettings(
  active: boolean,
  ...readAgainOn: ReadonlyArray<unknown>
): WorkingFolderSettingsAnswer | undefined {
  const [answer, setAnswer] = useState<WorkingFolderSettingsAnswer | undefined>(
    undefined,
  );
  const readsInFlight = useRef(0);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const read = (onReturn: boolean) => {
      if (onReturn && readsInFlight.current > 0) return;
      readsInFlight.current += 1;
      void fetchWorkingFolderSettings().then((result) => {
        readsInFlight.current -= 1;
        if (cancelled || (onReturn && result.kind === "unavailable")) return;
        setAnswer(result);
      });
    };
    const returned = () => {
      if (document.visibilityState === "visible") read(true);
    };
    read(false);
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("focus", returned);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", returned);
      window.removeEventListener("focus", returned);
    };
  }, [active, ...readAgainOn]);
  return answer;
}
