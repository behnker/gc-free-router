// Runs in the tests' box, behind the file that stands in for the module: each function
// of the module becomes a call over the wire.
import { Objects, wire } from "./link.mjs";

const { send, receive } = wire(4, 3);
const objects = new Objects(0);

const first = receive();
if (!first?.ready) throw new Error(first ? `the module could not be loaded: ${first.failed}` : "the module ended its process while it was loaded");

export const functionOf = (name) => (...args) => {
  send({ call: name, ...objects.pack(args) });
  const answer = receive();
  if (!answer) throw new Error(`the module ended its process in ${name}()`);
  const [value] = objects.unpack(answer);
  if (answer.thrown) throw value;
  return value;
};
