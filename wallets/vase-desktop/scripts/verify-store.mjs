import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditNoMiningInDirectory } from '../../vase-web/scripts/build-desktop.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const desktopDir = resolve(__dirname, '..');
const storeDistDir = resolve(desktopDir, '../vase-web/dist-desktop-store');

const targets = [
  { label: 'Vase desktop store dist', path: storeDistDir },
];

const extraTargets = process.argv.slice(2);
for (const extra of extraTargets) {
  targets.push({ label: `Assembled Tauri store bundle (${extra})`, path: resolve(extra) });
}

// Automatically audit the assembled macOS .app bundle Resources if present.
const macAppResources = resolve(
  desktopDir,
  'src-tauri/target/release/bundle/macos/Vase.app/Contents/Resources',
);
try {
  await access(macAppResources);
  targets.push({ label: 'macOS Vase.app Resources', path: macAppResources });
} catch {
  // Bundle not built yet in this checkout; dist audit still runs.
}

for (const target of targets) {
  const { checkedFiles } = await auditNoMiningInDirectory(target.path, target.label);
  console.log(`[verify:store] PASS: ${target.label} (${checkedFiles} files audited, 0 forbidden mining patterns).`);
}
