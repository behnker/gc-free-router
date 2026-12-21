// Files in an answer. The prompt asks for this form:
//
//   === FILE: src/App.tsx ===
//   ...the whole file...
//   === END FILE ===
//
// A block may be wrapped in one code fence. Only the paths that the stage asks for
// are taken, so an answer can never write anywhere else. As a second form, a line
// that names a wanted path (a heading, bold text or code) followed by one fenced
// block is accepted too; that is recorded as "format not followed".
import { stripOuterFence } from "./normalize.mjs";

const START = /^[ \t]*={3,}[ \t]*FILE:[ \t]*(\S+?)[ \t]*={3,}[ \t]*$/gim;
const END = /^[ \t]*={3,}[ \t]*END[ \t]+FILE[ \t]*={3,}[ \t]*$/im;

const normPath = (p) => String(p).trim().replace(/^[`*'"]+|[`*'":]+$/g, "").replace(/^\.\//, "");

export function filesInAnswer(text, wanted) {
  const s = String(text ?? "").replace(/\r\n?/g, "\n");
  const files = {};
  const unknown = [];
  const matches = [...s.matchAll(START)];
  matches.forEach((m, i) => {
    const from = m.index + m[0].length + 1;
    const next = i + 1 < matches.length ? matches[i + 1].index : s.length;
    let body = s.slice(from, next);
    const end = END.exec(body);
    if (end) body = body.slice(0, end.index);
    const file = normPath(m[1]);
    if (!wanted.includes(file)) unknown.push(file);
    else if (!(file in files)) files[file] = stripOuterFence(body.replace(/\n$/, "")) + "\n";
  });
  let formatFollowed = matches.length > 0;
  if (!matches.length) {
    // the second form: a line naming the file, then a fenced block
    const re = /^[ \t]*(?:#{1,6}[ \t]+|\*\*|`|\/\/[ \t]*|<!--[ \t]*)?(?:File:[ \t]*)?([\w./-]+\.[A-Za-z0-9]+)(?:\*\*|`|[ \t]*-->)?:?[ \t]*\n+(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*$/gm;
    for (const m of s.matchAll(re)) {
      const file = normPath(m[1]);
      if (wanted.includes(file) && !(file in files)) files[file] = `${m[3]}\n`;
    }
  }
  const missing = wanted.filter((f) => !(f in files));
  if (!matches.length) formatFollowed = false;
  return { files, missing, unknown, formatFollowed };
}

// The prompt text that shows the form, with the wanted paths.
export function fileFormatText(wanted) {
  return [
    "Give every file in this form, each file whole, one after the other, and nothing between the files:",
    "",
    ...wanted.flatMap((f) => [`=== FILE: ${f} ===`, `(the whole content of ${f})`, "=== END FILE ==="]),
  ].join("\n");
}
