// src/growing-file.mjs — The lines of a log file, kept in memory: reading and parsing all of it holds up the router
import fs from "node:fs";

const LF = 0x0a;
const MARK_BYTES = 256;
const fileId = (st) => `${st.dev}:${st.ino}:${st.birthtimeMs}`;

// lines() returns the lines that are not blank, oldest first, or null when there is no such file. Until the file
// changes that is the same array, and of a file that only grew just the new part is read. The caller may replace a
// line in the array by what it made of it, so that each line is parsed once.
// With maxBytes, at most that much more is read; `behind` says whether there was more.
export class GrowingFile {
  constructor(filePath) {
    this.filePath = filePath;
    this.#forget();
  }

  #forget() {
    this.id = null;
    this.size = 0;
    this.mtimeMs = 0;
    this.behind = false;
    this.kept = [];
    this.offset = 0; // where the first line starts that was not yet complete
    this.mark = Buffer.alloc(0); // the bytes before that: another text there means another file
    this.lastIsOpen = false; // the last line has no line end yet, so it is read again
  }

  // After a rotation, the kept lines go with the file: all of `other` is taken over if its file is now this one.
  takeOver(other) {
    const st = fs.statSync(this.filePath, { throwIfNoEntry: false });
    if (!st || other.id === null || fileId(st) !== other.id) return;
    const { id, size, mtimeMs, behind, kept, offset, mark, lastIsOpen } = other;
    Object.assign(this, { id, size, mtimeMs, behind, kept, offset, mark, lastIsOpen });
    other.#forget();
  }

  lines(maxBytes = Infinity) {
    let fd;
    try {
      fd = fs.openSync(this.filePath, "r");
    } catch {
      this.#forget();
      return null;
    }
    try {
      const st = fs.fstatSync(fd);
      const id = fileId(st);
      if (this.id === id && this.size === st.size && this.mtimeMs === st.mtimeMs) return this.kept;
      const upTo = (from) => Math.min(st.size, from + maxBytes);
      let part = this.id === id && st.size > this.size ? this.#read(fd, this.offset - this.mark.length, upTo(this.size)) : null;
      if (part?.subarray(0, this.mark.length).equals(this.mark)) {
        part = part.subarray(this.mark.length);
      } else {
        this.#forget();
        part = this.#read(fd, 0, upTo(0));
      }
      const size = this.offset + part.length;
      this.#take(part);
      Object.assign(this, { id, size, mtimeMs: st.mtimeMs, behind: size < st.size });
      return this.kept;
    } finally {
      fs.closeSync(fd);
    }
  }

  #read(fd, from, to) {
    const bytes = Buffer.alloc(to - from);
    return bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, from));
  }

  #take(part) {
    if (this.lastIsOpen) this.kept.pop();
    const end = part.lastIndexOf(LF) + 1;
    for (const line of part.toString("utf8", 0, end).split("\n")) if (line.trim()) this.kept.push(line);
    const open = part.toString("utf8", end);
    this.lastIsOpen = open.trim() !== "";
    if (this.lastIsOpen) this.kept.push(open);
    this.mark = Buffer.from(Buffer.concat([this.mark, part.subarray(0, end)]).subarray(-MARK_BYTES));
    this.offset += end;
  }
}
