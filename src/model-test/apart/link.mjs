// The Test stage runs the module under test in a process and a box of its own, apart
// from the tests that judge it. This is the wire between the two: JSON lines over two
// pipes, read and written synchronously, so that the tests can call the module's
// functions as if they had imported them.
//
// Objects keep their identity on both sides (each has a number) and every message holds
// the present state of all objects it reaches. So a function that changes an object it
// was given changes the caller's object too, two objects that share a part go on sharing
// it, and an object the caller froze is frozen for the module. Only data crosses: a
// function or a symbol arrives as a stand-in.
import fs from "node:fs";

const { readSync, writeSync } = fs;
const pause = new Int32Array(new SharedArrayBuffer(4));
const waiting = (err) => {
  if (err.code !== "EAGAIN") throw err;
  Atomics.wait(pause, 0, 0, 1);
};

// send(message) and receive() on the two pipes; receive gives null once the other side is gone.
export function wire(readFd, writeFd) {
  const chunk = Buffer.alloc(65536);
  let parts = [];
  return {
    send(message) {
      const data = Buffer.from(`${JSON.stringify(message)}\n`);
      for (let at = 0; at < data.length;) {
        try {
          at += writeSync(writeFd, data, at);
        } catch (err) {
          waiting(err);
        }
      }
    },
    receive() {
      for (;;) {
        const have = parts.at(-1);
        const end = have ? have.indexOf(10) : -1;
        if (end >= 0) {
          const text = Buffer.concat([...parts.slice(0, -1), have.subarray(0, end)]).toString("utf8");
          parts = [have.subarray(end + 1)];
          return JSON.parse(text);
        }
        let n;
        try {
          n = readSync(readFd, chunk);
        } catch (err) {
          waiting(err);
          continue;
        }
        if (!n) return null;
        parts.push(Buffer.from(chunk.subarray(0, n)));
      }
    },
  };
}

const ERRORS = { RangeError, TypeError, SyntaxError, ReferenceError, EvalError, URIError, Error };
const errorClass = (e) => Object.keys(ERRORS).find((name) => e instanceof ERRORS[name]);
// what an object of a class of the module's own becomes: not a plain object
class Foreign {}

const levelOf = (o) => (Object.isExtensible(o) ? 0 : Object.isFrozen(o) ? 3 : Object.isSealed(o) ? 2 : 1);
const close = [() => {}, Object.preventExtensions, Object.seal, Object.freeze];
const put = (o, key, value) => {
  if (Object.hasOwn(o, key)) {
    if (!Object.is(o[key], value)) o[key] = value;
  } else Object.defineProperty(o, key, { value, writable: true, enumerable: true, configurable: true });
};

export class Objects {
  // `first` is 0 on one side and 1 on the other, so that both can number new objects.
  constructor(first) {
    this.next = first;
    this.ids = new WeakMap();
    this.byId = new Map();
  }

  keep(o, id) {
    this.ids.set(o, id);
    this.byId.set(id, o);
    return o;
  }

  // The values as data: { v: [...], o: { number: state of an object } }.
  pack(values) {
    const o = {};
    const one = (x) => {
      if (x === null || typeof x === "string" || typeof x === "boolean") return x;
      if (typeof x === "number") return Number.isFinite(x) && !Object.is(x, -0) ? x : { n: Object.is(x, -0) ? "-0" : String(x) };
      if (x === undefined) return { u: 1 };
      if (typeof x === "bigint") return { b: String(x) };
      if (typeof x === "symbol") return { s: x.description ?? "" };
      if (typeof x === "function") return { f: String(x.name) };
      let id = this.ids.get(x);
      if (id === undefined) {
        id = this.next;
        this.next += 2;
        this.keep(x, id);
      }
      if (!Object.hasOwn(o, id)) {
        const node = { z: levelOf(x) };
        o[id] = node;
        const proto = Object.getPrototypeOf(x);
        if (Array.isArray(x)) Object.assign(node, { k: "array", l: x.length });
        else if (x instanceof Date) Object.assign(node, { k: "date", t: one(x.getTime()) });
        else if (x instanceof Map) Object.assign(node, { k: "map", e: [...x].map(([a, b]) => [one(a), one(b)]) });
        else if (x instanceof Set) Object.assign(node, { k: "set", e: [...x].map(one) });
        else if (x instanceof Error) Object.assign(node, { k: "error", c: errorClass(x), a: String(x.name), m: String(x.message) });
        else node.k = proto === Object.prototype ? "object" : proto === null ? "null" : "foreign";
        node.p = Object.keys(x).map((key) => [key, one(x[key])]);
      }
      return { r: id };
    };
    return { v: values.map(one), o };
  }

  // The values of pack() on the other side. Objects already known are brought up to date in place.
  unpack({ v, o }) {
    const made = (node) => {
      if (node.k === "array") return [];
      if (node.k === "date") return new Date(NaN);
      if (node.k === "map") return new Map();
      if (node.k === "set") return new Set();
      if (node.k === "error") {
        const e = new (Object.hasOwn(ERRORS, node.c) ? ERRORS[node.c] : Error)(String(node.m));
        if (e.name !== node.a) Object.defineProperty(e, "name", { value: String(node.a), writable: true, configurable: true });
        return e;
      }
      return node.k === "null" ? Object.create(null) : node.k === "object" ? {} : new Foreign();
    };
    const nodes = Object.entries(o).map(([id, node]) => [this.byId.get(Number(id)) ?? this.keep(made(node), Number(id)), node]);
    const one = (x) => {
      if (x === null || typeof x !== "object") return x;
      if ("r" in x) {
        const known = this.byId.get(x.r);
        if (!known) throw new Error("the module's process sent an object that is not there");
        return known;
      }
      if ("n" in x) return Number(x.n);
      if ("u" in x) return undefined;
      if ("b" in x) return BigInt(x.b);
      if ("s" in x) return Symbol(x.s);
      const stand = () => { throw new Error("a function cannot be passed between the tests and the module"); };
      return Object.defineProperty(stand, "name", { value: String(x.f) });
    };
    for (const [x, node] of nodes) {
      // a frozen object cannot have changed
      if (Object.isFrozen(x) && !["date", "map", "set"].includes(node.k)) continue;
      const wanted = new Map(node.p.map(([key, value]) => [key, one(value)]));
      for (const key of Object.keys(x)) if (!wanted.has(key)) delete x[key];
      for (const [key, value] of wanted) put(x, key, value);
      if (node.k === "array" && x.length !== node.l) x.length = node.l;
      if (node.k === "date") x.setTime(one(node.t));
      if (node.k === "map") {
        x.clear();
        for (const [a, b] of node.e) x.set(one(a), one(b));
      }
      if (node.k === "set") {
        x.clear();
        for (const a of node.e) x.add(one(a));
      }
      close[node.z]?.(x);
    }
    return v.map(one);
  }
}
