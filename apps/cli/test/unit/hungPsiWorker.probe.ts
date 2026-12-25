// A process whose PSI worker hangs in a native call, handling signals, a
// closed standard input and the end of its command as an exchange run does.
// `hungPsiWorker.test.ts` runs it and reads how it ends. It prints `BUSY`
// once the worker is about to enter the call.
//
// Usage: node --import tsx hungPsiWorker.probe.ts <worker file>
//   <progress timeout ms> <return gate budget ms>

import {
  INTERRUPTED_EXIT_CODE,
  TERMINATED_EXIT_CODE,
} from "@alcove/cli-contract";

import {
  offerExitAtOnceWhilePsiWorkersStop,
  psiWorkerInit,
  startPsiWorkerThread,
  stopPsiWorkersBeforeExit,
  trackWorkerPsiEngine,
  type PsiWorkerExitSignal,
} from "../../src/psiWorkerHost";
import { exitCodeForError } from "../../src/util/exit";
import {
  armProcessReturnGate,
  endProcess,
  noteSignalOwnsExit,
} from "../../src/util/exitGate";
import { armStdinStopRequest } from "../../src/util/stdinStopRequest";

const [entry, timeoutMs, gateMs] = process.argv.slice(2);
if (entry === undefined || timeoutMs === undefined || gateMs === undefined)
  throw new Error("usage: hungPsiWorker.probe.ts <worker> <ms> <ms>");

const codeOf = (signal: PsiWorkerExitSignal): number =>
  signal === "SIGINT" ? INTERRUPTED_EXIT_CODE : TERMINATED_EXIT_CODE;
const exitWait = {
  announce: (line: string) => console.log(line),
  exitAtOnce: (signal: PsiWorkerExitSignal) => endProcess(codeOf(signal)),
};
const onSignal = (signal: NodeJS.Signals): void => {
  noteSignalOwnsExit();
  offerExitAtOnceWhilePsiWorkersStop(exitWait);
  void stopPsiWorkersBeforeExit(exitWait).then(() =>
    endProcess(codeOf(signal as PsiWorkerExitSignal)),
  );
};
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
armStdinStopRequest();

const engine = trackWorkerPsiEngine(
  startPsiWorkerThread(
    entry,
    psiWorkerInit("native", "joiner", "run-id", "identifier-revealing"),
  ),
  undefined,
  Number(timeoutMs),
);
engine.observeProcessedElements(() => console.log("BUSY"));
void engine
  .createClientRequest(["x"])
  .catch((error: unknown) => {
    process.exitCode = exitCodeForError(error);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    console.log((error as Error).message);
  })
  .finally(() => {
    engine.dispose();
    armProcessReturnGate(Number(gateMs));
  });
