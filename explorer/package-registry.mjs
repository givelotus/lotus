import {copyFile} from 'node:fs/promises';

await copyFile(new URL('../docs/lotus/network-profiles/v1.json', import.meta.url),
  new URL('./dist/network-profiles.json', import.meta.url));
