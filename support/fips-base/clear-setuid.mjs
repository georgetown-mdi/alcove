// Takes the setuid and setgid bits off every file under the folder named by the
// one argument. It does not follow links or enter a folder on another device.
// layer.sh runs it in Node because not every base image has `find`.

import { chmodSync, lstatSync, readdirSync } from "node:fs";

const SLASH = Buffer.from("/");
// Paths stay bytes: a base image can hold a file name that is not UTF-8.
const root = Buffer.from(process.argv[2]);
const { dev } = lstatSync(root);

function clear(folder) {
  for (const name of readdirSync(folder, { encoding: "buffer" })) {
    const path = Buffer.concat([folder, SLASH, name]);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      if (stat.dev === dev) clear(path);
    } else if (stat.isFile() && stat.mode & 0o6000) {
      chmodSync(path, stat.mode & 0o1777);
    }
  }
}

clear(root);
