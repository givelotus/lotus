export type ReleaseFile = { platform: string; name: string; url: string }

// What opens with a double click comes first; archives are for the rest.
const EXTENSIONS = ['.dmg', '.exe', '.appimage', '.apk', '.zip', '.tar.gz', '.deb']
const rank = (file: ReleaseFile) => EXTENSIONS.findIndex(extension => file.name.toLowerCase().endsWith(extension))

/** One file per system a program runs on, in the release's order: no debug archives, sources or browser extensions. */
export function platformFiles<T extends ReleaseFile>(files: readonly T[]): T[] {
  const best = new Map<string, T>()
  for (const file of files) {
    if (!/^(macOS|Linux|Windows|Android)\b/.test(file.platform) || file.name.includes('-debug.') || rank(file) < 0) continue
    const other = best.get(file.platform)
    if (!other || rank(file) < rank(other)) best.set(file.platform, file)
  }
  return [...best.values()]
}

export const platformLabel = (platform: string) =>
  platform === 'macOS ARM64' ? 'macOS (Apple Silicon)' : platform === 'macOS Universal' ? 'macOS' : platform

/**
 * The platforms, as releases name them, whose files run on the visitor's system;
 * empty when none do or it is not known. `architecture` ('arm' or 'x86') and
 * `bitness` are the browser's own hints, which only some browsers give: without
 * them a Mac counts as Apple Silicon.
 */
export function visitorPlatforms(agent: string, touchPoints = 0, { architecture = '', bitness = '' } = {}): string[] {
  if (bitness === '32') return []
  if (/Android/.test(agent)) return ['Android']
  // An iPad asks for desktop pages as a Mac; no Mac has a touch screen.
  if (/iPhone|iPad|iPod|CrOS/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1)) return []
  if (/Macintosh/.test(agent)) return architecture === 'x86' ? ['macOS Universal', 'macOS x86-64'] : ['macOS Universal', 'macOS ARM64']
  // Windows on ARM runs x86-64 programs.
  if (/Windows.*(Win64|WOW64|x64)/.test(agent)) return ['Windows x86-64']
  if (/Linux (aarch64|arm64)/.test(agent) || (/Linux/.test(agent) && architecture === 'arm')) return ['Linux ARM64']
  if (/Linux (x86_64|amd64)/.test(agent)) return ['Linux x86-64']
  return []
}
