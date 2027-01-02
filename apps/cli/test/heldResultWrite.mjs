// Loaded into an `alcove` process with `node --import` to hold the write of
// its result file part-way, as a folder that stops responding does: once
// ALCOVE_TEST_HOLD_RESULT_WRITE_AFTER bytes of it are written, no later write
// to it is answered until a file is at ALCOVE_TEST_RELEASE_RESULT_WRITE.

import fs from "node:fs";

const holdAfter = Number(process.env.ALCOVE_TEST_HOLD_RESULT_WRITE_AFTER);
const releasedBy = process.env.ALCOVE_TEST_RELEASE_RESULT_WRITE;
const written = new Map();

const openSync = fs.openSync;
fs.openSync = (file, ...rest) => {
  const fd = openSync(file, ...rest);
  if (String(file).includes("alcove-results-")) written.set(fd, 0);
  return fd;
};

for (const name of ["write", "writev"]) {
  const write = fs[name];
  fs[name] = (fd, data, ...rest) => {
    const before = written.get(fd);
    if (before === undefined) return write(fd, data, ...rest);
    if (before >= holdAfter) {
      // A request the system has not answered keeps the process alive.
      const held = setInterval(() => {
        if (!fs.existsSync(releasedBy)) return;
        clearInterval(held);
        written.delete(fd);
        write(fd, data, ...rest);
      }, 20);
      return;
    }
    const chunks = Array.isArray(data) ? data : [data];
    written.set(
      fd,
      chunks.reduce((total, chunk) => total + chunk.length, before),
    );
    write(fd, data, ...rest);
  };
}
