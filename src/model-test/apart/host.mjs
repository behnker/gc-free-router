// Runs in the module's own box: loads the module, then calls its functions as the tests
// ask over the wire. Nothing this process prints and no exit code of it counts as a
// result; it can only answer calls.
//   node host.mjs <module file>
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Objects, wire } from "./link.mjs";

const { send, receive } = wire(4, 3);
const objects = new Objects(1);
const said = (err) => String(err?.message ?? err).replace(/\s+/g, " ").slice(0, 500);

let loaded;
try {
  loaded = await import(pathToFileURL(path.resolve(process.argv[2])));
} catch (err) {
  send({ failed: said(err) });
  process.exit(1);
}
send({ ready: true });

for (let ask = receive(); ask; ask = receive()) {
  const args = objects.unpack(ask);
  let answer;
  let thrown = false;
  try {
    const f = loaded[ask.call];
    if (typeof f !== "function") throw new TypeError(`${ask.call} is not a function`);
    answer = f(...args);
  } catch (err) {
    thrown = true;
    answer = err;
  }
  // the arguments go back too: the function may have changed them
  send({ thrown, ...objects.pack([answer, ...args]) });
}
process.exit(0);
