// Loaded into an `alcove` process with `node --import` to hold the write of
// its result file part-way, as a folder that stops responding does: once
// ALCOVE_TEST_HOLD_RESULT_WRITE_AFTER bytes of it are written, no later write
// to it is answered until a file is at ALCOVE_TEST_RELEASE_RESULT_WRITE. With a
// FIFO at ALCOVE_TEST_BLOCK_FIFO, what ALCOVE_TEST_BLOCK names, that "write",
// the file's "removal", or the "lookup" of the name localhost, never returns
// from a system call: it writes to that FIFO, full.

import dns from "node:dns";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import workerThreads from "node:worker_threads";

const holdAfter = Number(process.env.ALCOVE_TEST_HOLD_RESULT_WRITE_AFTER);
const releasedBy = process.env.ALCOVE_TEST_RELEASE_RESULT_WRITE;
const fifo = process.env.ALCOVE_TEST_BLOCK_FIFO;
const blocked = process.env.ALCOVE_TEST_BLOCK;
const written = new Map();

/** A descriptor of the full FIFO, on which a write waits in the kernel. */
function fullFifo() {
  const { O_RDWR, O_NONBLOCK } = fs.constants;
  const filling = fs.openSync(fifo, O_RDWR | O_NONBLOCK);
  try {
    for (;;) fs.writeSync(filling, Buffer.alloc(65_536));
  } catch (error) {
    if (error.code !== "EAGAIN") throw error;
  }
  return fs.openSync(fifo, O_RDWR);
}
const blockingFd = fifo === undefined ? undefined : fullFifo();

if (blocked === "lookup") {
  const lookup = dns.lookup;
  dns.lookup = (name, ...rest) =>
    name === "localhost"
      ? fs.write(blockingFd, Buffer.alloc(65_536), () => {})
      : lookup(name, ...rest);
}

if (blocked === "removal") {
  const unlinkSync = fs.unlinkSync;
  fs.unlinkSync = (file) => {
    if (written.size > 0 && String(file).includes("alcove-results-"))
      fs.writeSync(blockingFd, Buffer.alloc(65_536));
    return unlinkSync(file);
  };
  // A thread started from a string has its own `fs`, without this file's.
  const { Worker } = workerThreads;
  workerThreads.Worker = class extends Worker {
    constructor(code, options) {
      const blocking =
        'require("node:fs").unlinkSync = () => ' +
        `require("node:fs").writeSync(${blockingFd}, Buffer.alloc(65_536));\n`;
      super(options?.eval === true ? blocking + code : code, options);
    }
  };
  syncBuiltinESMExports();
}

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
      if (blocked === "write") return write(blockingFd, data, ...rest);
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
