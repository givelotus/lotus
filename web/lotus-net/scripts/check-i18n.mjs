import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const localesDir = path.resolve(__dirname, "../app/locales")
const canonicalFile = "en.json"

function flattenMessages(obj, prefix = "", out = new Map(), errors = [], fileLabel = "") {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    errors.push(`${fileLabel}: root or nested object at "${prefix}" must be a plain JSON object`)
    return out
  }

  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      flattenMessages(value, fullKey, out, errors, fileLabel)
    } else if (typeof value !== "string") {
      errors.push(`${fileLabel}: key "${fullKey}" must be a string (got ${Array.isArray(value) ? "array" : typeof value})`)
    } else if (value.trim().length === 0) {
      errors.push(`${fileLabel}: key "${fullKey}" must not be empty`)
    } else {
      out.set(fullKey, value)
    }
  }
  return out
}

function extractPlaceholders(text) {
  const matches = new Set()
  const regex = /\{([a-zA-Z0-9_]+)\}/g
  let match
  while ((match = regex.exec(text)) !== null) {
    matches.add(match[1])
  }
  return [...matches].sort()
}

function main() {
  if (!fs.existsSync(localesDir)) {
    console.error(`i18n check failed: locales directory not found at ${localesDir}`)
    process.exit(1)
  }

  const files = fs
    .readdirSync(localesDir)
    .filter((file) => file.endsWith(".json"))
    .sort()

  if (!files.includes(canonicalFile)) {
    console.error(`i18n check failed: canonical locale "${canonicalFile}" not found in ${localesDir}`)
    process.exit(1)
  }

  const errors = []

  const readLocale = (file) => {
    const fullPath = path.join(localesDir, file)
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"))
    } catch (err) {
      errors.push(`${file}: invalid JSON (${err.message})`)
      return null
    }
    return flattenMessages(parsed, "", new Map(), errors, file)
  }

  const canonicalMap = readLocale(canonicalFile)
  if (!canonicalMap) {
    for (const err of errors) console.error(`  - ${err}`)
    process.exit(1)
  }

  const summary = [{ file: canonicalFile, keys: canonicalMap.size }]

  for (const file of files) {
    if (file === canonicalFile) continue
    const map = readLocale(file)
    if (!map) continue

    summary.push({ file, keys: map.size })

    for (const [key, canonicalValue] of canonicalMap.entries()) {
      if (!map.has(key)) {
        errors.push(`${file}: missing key "${key}"`)
        continue
      }
      const expectedVars = extractPlaceholders(canonicalValue)
      const actualVars = extractPlaceholders(map.get(key))
      if (expectedVars.join(",") !== actualVars.join(",")) {
        errors.push(
          `${file}: placeholder mismatch for "${key}" (expected {${expectedVars.join(", ")}}, got {${actualVars.join(", ")}})`,
        )
      }
    }

    for (const key of map.keys()) {
      if (!canonicalMap.has(key)) {
        errors.push(`${file}: extra/orphan key "${key}" not present in ${canonicalFile}`)
      }
    }
  }

  if (errors.length > 0) {
    console.error(`i18n check failed with ${errors.length} error(s):`)
    for (const err of errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  const counts = summary.map(({ file, keys }) => `${file.replace(/\.json$/, "")}=${keys}`).join(", ")
  console.log(`i18n check passed (${files.length} locales, ${canonicalMap.size} keys each: ${counts})`)
}

main()
