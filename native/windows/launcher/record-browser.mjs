// Stands in for the browser in scripts/packaged-console-smoke.mjs, which has
// every Node.js the console runs load it, through NODE_OPTIONS. Where the
// console starts Windows' own program to open an address, this starts nothing
// and adds a line to the file SMOKE_OPENED names: the program's arguments, and
// whether the program is there.

import childProcess from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { spawn } = childProcess;
childProcess.spawn = (program, args, options) => {
  if (!/rundll32\.exe$/i.test(program)) return spawn(program, args, options);
  appendFileSync(
    process.env.SMOKE_OPENED,
    `${JSON.stringify({ exists: existsSync(program), args })}\n`,
  );
  return spawn(process.execPath, ["-e", "0"], { env: {}, stdio: "ignore" });
};
syncBuiltinESMExports();
