import { publishReference } from './docs-reference.mjs'
import { publishFullSpec } from './full-spec.mjs'

// The single-page reader, the documentation index and the opcode index are built from the
// same rendered specification pages as /developers/specs/.
export function publishDocs({ project, revision, chapters, registry, instructionAnchors, escape }) {
  publishFullSpec({ project, revision, chapters, escape })
  publishReference({ project, revision, chapters, registry, instructionAnchors, escape })
}
