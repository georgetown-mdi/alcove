// A process with a request in its PSI worker, handling signals, a closed
// standard input and the end of its command as an exchange run does.
// `hungPsiWorker.test.ts` runs it over a worker that hangs in a native call,
// and `psiWorkerRealWorker.test.ts` over the bundled one. It prints `POSTED`
// once the request is posted, and `BUSY` on each processed count reported.
//
// Usage: node --import tsx hungPsiWorker.probe.ts <worker file>
//   <progress timeout ms> <return gate budget ms> [<backend> <value count>]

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

const [entry, timeoutMs, gateMs, backend = "native", values = "1"] =
  process.argv.slice(2);
if (entry === undefined || timeoutMs === undefined || gateMs === undefined)
  throw new Error("usage: hungPsiWorker.probe.ts <worker> <ms> <ms>");
if (backend !== "native" && backend !== "wasm")
  throw new Error(`unknown backend: ${backend}`);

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
    psiWorkerInit(backend, "joiner", "run-id", "identifier-revealing"),
  ),
  backend,
  undefined,
  Number(timeoutMs),
);
engine.observeProcessedElements(() => console.log("BUSY"));
void engine
  .createClientRequest(
    Array.from({ length: Number(values) }, (_, index) => `value-${index}`),
  )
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
console.log("POSTED");
