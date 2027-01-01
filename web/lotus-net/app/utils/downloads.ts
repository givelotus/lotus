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
 * empty when it is not known. `architecture` is the browser's own hint ('arm' or
 * 'x86'), which only some browsers give: without it a Mac counts as Apple Silicon.
 */
export function visitorPlatforms(agent: string, touchPoints = 0, architecture = ''): string[] {
  if (/Android/.test(agent)) return ['Android']
  // An iPad asks for desktop pages as a Mac; no Mac has a touch screen.
  if (/iPhone|iPad|iPod|CrOS/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1)) return []
  if (/Macintosh/.test(agent)) return architecture === 'x86' ? ['macOS Universal', 'macOS x86-64'] : ['macOS Universal', 'macOS ARM64']
  // Windows on ARM runs x86-64 programs.
  if (/Windows/.test(agent)) return ['Windows x86-64']
  if (/Linux/.test(agent)) return [architecture === 'arm' || /aarch64|arm/i.test(agent) ? 'Linux ARM64' : 'Linux x86-64']
  return []
}
