import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const siteDir = resolve(scriptDir, '..')

const OUT_PATH = resolve(siteDir, 'public/downloads/lotus-brand-kit.zip')

const ASSET_ENTRIES = [
  { name: 'lotus-primary.png', path: resolve(siteDir, 'public/assets/lotus-primary.png') },
  { name: 'lotus-icon.png', path: resolve(siteDir, 'public/assets/lotus-icon.png') },
  { name: 'lotus-icon-512.png', path: resolve(siteDir, 'public/citizens/icon-512.png') },
  { name: 'lotus-share-card.png', path: resolve(siteDir, 'public/assets/lotus-share-card.png') },
  { name: 'lotus-mark.svg', path: resolve(siteDir, 'public/assets/lotus-mark.svg') },
]

const README_TXT = `Lotus (XPI) Official Brand & Media Kit
======================================

Website: https://lotus.net
Brand Kit Page: https://lotus.net/brand/

Included Files
--------------
- lotus-primary.png      Primary horizontal Lotus wordmark + flower mark (transparent PNG)
- lotus-mark.svg         Vector Lotus flower mark (scalable SVG)
- lotus-icon.png         Square Lotus icon (PNG)
- lotus-icon-512.png     High-resolution 512x512 Lotus icon (PNG)
- lotus-share-card.png   Social / OpenGraph share card (1200x630 PNG)

Color Palette
-------------
- Lotus Purple (Accent): #6b0080
- Deep Plum:             #54244e
- Ink (Text):            #221c25
- Soft Tint (Surface):   #faf6fb
- Paper (Background):    #ffffff

Naming & Usage Rules
--------------------
1. Always write "Lotus" and "XPI" when referring to the current protocol and monetary unit.
2. Never prefix Lotus, tools, or packages with "V2" or "v2".
3. Keep brand and product names untranslated: Lotus, XPI, Vase, Rapture, Explorer, Snowstorm, Lotusia.
4. Do not alter the aspect ratio of the wordmark or distort the lotus flower silhouette.
5. Maintain clear space around the mark and ensure legible contrast on light (#ffffff / #faf6fb) or dark (#221c25) backgrounds.

Trademark Notice
----------------
"Lotus" is a trademark owned by Shammah Chancellor. All repositories and official distributions under givelotus/ use the mark with permission.
`

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Build a deterministic standard PKZIP archive in memory using raw deflate (method 8)
 * or store (method 0) when compression does not shrink the entry.
 */
function buildZip(entries) {
  // Fixed DOS timestamp: 2026-01-01 00:00:00
  const dosTime = 0
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1

  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = entry.data
    const crc = crc32(raw)
    const deflated = deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? deflated : raw

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4)         // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6)     // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)         // Extra field length

    localParts.push(localHeader, nameBuf, payload)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central directory signature
    centralHeader.writeUInt16LE(20, 4)         // Version made by
    centralHeader.writeUInt16LE(20, 6)         // Version needed
    centralHeader.writeUInt16LE(0x0800, 8)     // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(payload.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)         // Extra field length
    centralHeader.writeUInt16LE(0, 32)         // File comment length
    centralHeader.writeUInt16LE(0, 34)         // Disk number start
    centralHeader.writeUInt16LE(0, 36)         // Internal file attributes
    centralHeader.writeUInt32LE(0, 38)         // External file attributes
    centralHeader.writeUInt32LE(offset, 42)    // Relative offset of local header

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + payload.length
  }

  const centralDirSize = centralParts.reduce((sum, buf) => sum + buf.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)         // End of central directory signature
  eocd.writeUInt16LE(0, 4)                  // Number of this disk
  eocd.writeUInt16LE(0, 6)                  // Disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8)     // Entries on this disk
  eocd.writeUInt16LE(entries.length, 10)    // Total entries
  eocd.writeUInt32LE(centralDirSize, 12)    // Size of central directory
  eocd.writeUInt32LE(offset, 16)            // Offset of start of central directory
  eocd.writeUInt16LE(0, 20)                 // Comment length

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

const entries = [
  ...ASSET_ENTRIES.map((item) => ({
    name: item.name,
    data: readFileSync(item.path),
  })),
  {
    name: 'README.txt',
    data: Buffer.from(README_TXT, 'utf8'),
  },
]

mkdirSync(dirname(OUT_PATH), { recursive: true })
const zipBuffer = buildZip(entries)
writeFileSync(OUT_PATH, zipBuffer)
console.log(`Wrote ${OUT_PATH} (${zipBuffer.length} bytes, ${entries.length} entries)`)
