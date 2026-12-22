// Locates tools/lotus-v2-compiler for the vector generators.
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

export const compilerDir =
  process.env.LOTUS_V2_COMPILER ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../tools/lotus-v2-compiler');

export const compilerModule = (relative) =>
  import(pathToFileURL(path.join(compilerDir, relative)).href);
