import { spawnSync } from 'node:child_process';

const targetPath = process.argv[2];
const signCmd = process.env.VASE_WINDOWS_SIGN_CMD?.trim();

if (!signCmd) {
  console.log(`[sign-windows-hook] VASE_WINDOWS_SIGN_CMD not set; skipping Authenticode signing for ${targetPath ?? '(unspecified)'}.`);
  process.exit(0);
}

if (!targetPath) {
  console.error('[sign-windows-hook] Missing artifact path argument.');
  process.exit(1);
}

const command = signCmd.includes('%1')
  ? signCmd.replaceAll('%1', `"${targetPath.replaceAll('"', '\\"')}"`)
  : `${signCmd} "${targetPath.replaceAll('"', '\\"')}"`;

const result = spawnSync(command, { shell: true, stdio: 'inherit' });
process.exit(result.status ?? 1);
