// Locating optional test dependencies: a Python with the runtime's modules and the
// Lotus V2 reference implementation. Tests that need them skip when they are absent.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const probes = new Map();

/** The Python to run (LOTUS_V2_PYTHON, else python3) if it can import `modules` from `cwd`. */
export function pythonWith(modules = [], cwd = undefined) {
  const python = process.env.LOTUS_V2_PYTHON ?? "python3";
  const key = `${python}\0${cwd ?? ""}\0${modules.join(",")}`;
  if (!probes.has(key)) {
    const code = modules.length ? `import ${modules.join(", ")}` : "pass";
    const run = spawnSync(python, ["-c", code], { cwd, encoding: "utf8" });
    probes.set(key, run.status === 0 ? python : undefined);
  }
  return probes.get(key);
}

/**
 * The reference implementation directory: LOTUS_V2_REFERENCE, else the sibling
 * checkout tools/lotus-v2-reference when it exists, else undefined.
 */
export function referencePath() {
  const configured = process.env.LOTUS_V2_REFERENCE ?? process.env.LOTUS_V2_VM_REFERENCE_PACKAGE;
  if (configured) return existsSync(join(configured, "lotus_v2_reference")) ? resolve(configured) : undefined;
  const sibling = resolve(here, "..", "..", "lotus-v2-reference");
  return existsSync(join(sibling, "lotus_v2_reference")) ? sibling : undefined;
}

/** A Python that can import the reference package, with its directory, or undefined. */
export function referencePython(modules = ["blake3"]) {
  const reference = referencePath();
  if (!reference) return undefined;
  const python = pythonWith(["lotus_v2_reference", ...modules], reference);
  return python ? { python, reference } : undefined;
}
