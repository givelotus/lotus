import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { baseCompile } from "@intlify/message-compiler"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, "../app")
const pagesDir = path.join(appDir, "pages")
const localesDir = path.join(appDir, "locales")
const localesUtilPath = path.join(appDir, "utils/locales.ts")
const canonicalFile = "en.json"

function walkVueFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkVueFiles(full, out)
    else if (entry.isFile() && entry.name.endsWith(".vue")) out.push(full)
  }
  return out
}

function pageFileToPublicPath(filePath) {
  const rel = path.relative(pagesDir, filePath).split(path.sep).join("/")
  if (rel.includes("[") || rel.startsWith("citizens/")) return null
  if (rel === "index.vue") return "/"
  if (rel.endsWith("/index.vue")) return `/${rel.slice(0, -"/index.vue".length)}/`
  return `/${rel.slice(0, -".vue".length)}/`
}

function lintVueI18n(canonicalMap, errors) {
  const pageFiles = walkVueFiles(pagesDir)
  let registeredPaths = null
  if (fs.existsSync(localesUtilPath)) {
    const src = fs.readFileSync(localesUtilPath, "utf8")
    const block = src.match(/LOCALIZED_PATHS[^=]*=\s*\[([\s\S]*?)\]/)
    if (block) {
      registeredPaths = new Set([...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]))
    }
  }

  for (const file of pageFiles) {
    const rel = path.relative(appDir, file)
    const src = fs.readFileSync(file, "utf8")
    if (!/\buseI18n\b|\$t\s*\(/.test(src)) {
      errors.push(`${rel}: page does not use vue-i18n (add useI18n({ useScope: "global" }) and localize user-facing copy)`)
    }
    if (registeredPaths) {
      const pubPath = pageFileToPublicPath(file)
      if (pubPath && !registeredPaths.has(pubPath)) {
        errors.push(`${rel}: static public route "${pubPath}" is missing from LOCALIZED_PATHS in app/utils/locales.ts`)
      }
    }
  }

  const scanDirs = [pagesDir, path.join(appDir, "components"), path.join(appDir, "review")]
  const vueFiles = scanDirs.flatMap((d) => walkVueFiles(d))
  const keyCallRe = /(?:^|[^\w$])(?:\$?t)\(\s*["']([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)["']\s*(?:,|\))/g
  for (const file of vueFiles) {
    const rel = path.relative(appDir, file)
    const src = fs.readFileSync(file, "utf8")
    let m
    while ((m = keyCallRe.exec(src)) !== null) {
      const key = m[1]
      if (!canonicalMap.has(key)) {
        errors.push(`${rel}: references unknown i18n key "${key}" (not found in ${canonicalFile})`)
      }
    }
  }

  return { pageCount: pageFiles.length, scannedVueCount: vueFiles.length }
}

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
      let compileErr = null
      try {
        baseCompile(value, {
          onError(err) {
            compileErr = err
          },
        })
      } catch (err) {
        compileErr = err
      }
      if (compileErr) {
        errors.push(`${fileLabel}: key "${fullKey}" has invalid vue-i18n syntax (${compileErr.message || compileErr.code}); escape literal @ as {'@'}`)
      }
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

function walkSourceFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkSourceFiles(full, exts, out)
    else if (entry.isFile() && exts.some((e) => entry.name.endsWith(e))) out.push(full)
  }
  return out
}

function findUnusedKeys(canonicalMap) {
  const sourceFiles = walkSourceFiles(appDir, [".vue", ".ts", ".js"])
  const usedExact = new Set()
  const dynamicPrefixes = new Set()

  const stringLitRe = /["']([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)["']/g
  const tplPrefixRe = /`([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)\.\$\{/g
  const scopedKRe = /\bk\(\s*["']([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)["']\s*(?:,|\))/g

  for (const file of sourceFiles) {
    if (file.includes(`${path.sep}locales${path.sep}`)) continue
    const src = fs.readFileSync(file, "utf8")
    let m
    while ((m = stringLitRe.exec(src)) !== null) usedExact.add(m[1])
    while ((m = tplPrefixRe.exec(src)) !== null) dynamicPrefixes.add(`${m[1]}.`)
    if (src.includes("raptureInfographic.")) {
      while ((m = scopedKRe.exec(src)) !== null) usedExact.add(`raptureInfographic.${m[1]}`)
    }
  }

  const unused = []
  for (const key of canonicalMap.keys()) {
    if (usedExact.has(key)) continue
    let matchedDynamic = false
    for (const pref of dynamicPrefixes) {
      if (key.startsWith(pref)) {
        matchedDynamic = true
        break
      }
    }
    if (!matchedDynamic) unused.push(key)
  }
  return unused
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

  const lintStats = lintVueI18n(canonicalMap, errors)

  if (errors.length > 0) {
    console.error(`i18n check failed with ${errors.length} error(s):`)
    for (const err of errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  const counts = summary.map(({ file, keys }) => `${file.replace(/\.json$/, "")}=${keys}`).join(", ")
  console.log(`i18n check passed (${files.length} locales, ${canonicalMap.size} keys each, ${lintStats.pageCount} pages + ${lintStats.scannedVueCount} Vue files linted: ${counts})`)

  if (process.argv.includes("--unused") || process.argv.includes("--strict-unused")) {
    const unused = findUnusedKeys(canonicalMap)
    if (unused.length > 0) {
      console.warn(`Found ${unused.length} potentially unused i18n key(s) in ${canonicalFile}:`)
      for (const k of unused) console.warn(`  - ${k}`)
      if (process.argv.includes("--strict-unused")) process.exit(1)
    } else {
      console.log(`Dead-key check passed: 0 unused keys in ${canonicalFile}.`)
    }
  }
}

main()
