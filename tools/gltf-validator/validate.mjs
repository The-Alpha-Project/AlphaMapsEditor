// Validates GLB files with the Khronos glTF-Validator.
//
//   node validate.mjs <file or directory> ...
//
// Directories are searched for *.glb. External resources (texture URIs) are
// resolved relative to each GLB, so a missing texture is reported. Prints one
// line per file and the issues that are not "info"; exits 1 if any file has
// an error.

import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import validator from "gltf-validator";

const MAX_FILES = 200000;

async function collect(target, found) {
  const info = await stat(target);
  if (info.isFile()) {
    if (target.endsWith(".glb")) found.push(target);
    return;
  }
  for (const entry of (await readdir(target)).sort()) {
    if (found.length >= MAX_FILES) throw new Error(`more than ${MAX_FILES} files`);
    await collect(path.join(target, entry), found);
  }
}

async function validate(file) {
  const data = new Uint8Array(await readFile(file));
  return validator.validateBytes(data, {
    uri: path.basename(file),
    maxIssues: 50,
    externalResourceFunction: (uri) =>
      readFile(path.join(path.dirname(file), decodeURIComponent(uri))).then((bytes) => new Uint8Array(bytes)),
  });
}

const files = [];
for (const target of process.argv.slice(2)) await collect(target, files);
if (files.length === 0) {
  console.error("no .glb files given");
  process.exit(2);
}
let failed = 0;
const totals = { errors: 0, warnings: 0, infos: 0 };
const byCode = new Map();
for (const file of files) {
  const report = await validate(file);
  const counts = report.issues;
  totals.errors += counts.numErrors;
  totals.warnings += counts.numWarnings;
  totals.infos += counts.numInfos;
  if (counts.numErrors > 0) failed += 1;
  for (const message of counts.messages) byCode.set(message.code, (byCode.get(message.code) ?? 0) + 1);
  if (counts.numErrors > 0 || counts.numWarnings > 0 || files.length <= 20) {
    console.log(`${file}: ${counts.numErrors} errors, ${counts.numWarnings} warnings, ${counts.numInfos} infos`);
    const shown = files.length <= 20 ? 3 : 2; // with few files, show infos too
    for (const message of counts.messages.filter((m) => m.severity < shown)) {
      const label = ["error", "warning", "info"][message.severity];
      console.log(`    ${label} ${message.code} ${message.pointer ?? ""}: ${message.message}`);
    }
  }
}
console.log(`issues by code: ${[...byCode].map(([code, count]) => `${code} ${count}`).join(", ") || "none"}`);
console.log(`${files.length} files: ${failed} with errors; ${totals.errors} errors, ${totals.warnings} warnings, ${totals.infos} infos`);
process.exit(failed > 0 ? 1 : 0);
