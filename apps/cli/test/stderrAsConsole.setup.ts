// Sends what a test writes to `process.stderr`, the CLI's log lines above all,
// through Vitest's console, so `silent` in vitest.config.mts applies to it as
// it does to `console.error`: printed with a failing test, not with a passing
// one. A child process writes to the descriptor and is not reached; a test's
// own `process.stderr.write` spy wraps this one.
//
// Both functions are captured here, so a test's spy on `console.error` sees
// none of these lines.
const writeToDescriptor = process.stderr.write.bind(process.stderr);
const consoleError = console.error.bind(console);

// Under --disable-console-intercept the console itself writes to
// `process.stderr`; that nested write goes to the descriptor.
let forwarding = false;

type WriteCallback = (error?: Error | null) => void;

process.stderr.write = ((
  chunk: string | Uint8Array,
  encodingOrCallback?: BufferEncoding | WriteCallback,
  callback?: WriteCallback,
): boolean => {
  if (forwarding)
    return writeToDescriptor(chunk, encodingOrCallback as never, callback);
  const text =
    typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  forwarding = true;
  try {
    consoleError("%s", text.replace(/\n$/, ""));
  } finally {
    forwarding = false;
  }
  const done =
    typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
  if (done !== undefined) process.nextTick(done);
  return true;
}) as typeof process.stderr.write;
