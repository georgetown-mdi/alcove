// A process whose PSI worker hangs in a native call, ending as a failed
// command does. `hungPsiWorker.test.ts` runs it and reads its exit code.
//
// Usage: node --import tsx hungPsiWorker.probe.ts <worker file> <timeout ms>

import {
  psiWorkerInit,
  startPsiWorkerThread,
  trackWorkerPsiEngine,
} from "../../src/psiWorkerHost";
import { exitCodeForError } from "../../src/util/exit";
import { armProcessReturnGate } from "../../src/util/exitGate";

const [entry, timeoutMs] = process.argv.slice(2);
if (entry === undefined || timeoutMs === undefined)
  throw new Error("usage: hungPsiWorker.probe.ts <worker file> <timeout ms>");

const worker = startPsiWorkerThread(
  entry,
  psiWorkerInit("native", "joiner", "run-id", "identifier-revealing"),
);
const engine = trackWorkerPsiEngine(worker, undefined, Number(timeoutMs));
void engine
  .createClientRequest(["x"])
  .catch((error: unknown) => {
    console.log((error as Error).message);
    process.exitCode = exitCodeForError(error);
  })
  .finally(() => {
    engine.dispose();
    armProcessReturnGate(100);
  });
