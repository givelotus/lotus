"""Exercise the exact-manifest and same-build asset guards for component releases."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

REPOSITORY = Path(__file__).resolve().parents[2]
GUARD = REPOSITORY / 'daemon/scripts/component-release-guard.py'
TARGETS = ('x86_64-linux-gnu', 'aarch64-linux-gnu')


class ComponentReleaseGuardTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        release_dir = self.root / 'daemon/releases/bitcoin-core'
        release_dir.mkdir(parents=True)
        shutil.copy2(REPOSITORY / 'daemon/components.json', self.root / 'daemon/components.json')
        self.manifest = {'component': 'bitcoin-core', 'tag': 'bitcoin-core-v1.0.0',
                         'source_tree': 'a' * 40, 'cmake_args': ['-DBUILD_CHRONIK=ON']}
        self.release_dir = release_dir
        self.write_manifest()
        self.tools = self.root / 'bin'
        self.tools.mkdir()
        self.stub('git', '''case "$1" in
  fetch|merge-base) exit ${GIT_STATUS:-0} ;;
  *) echo "unexpected git command: $*" >&2; exit 2 ;;
esac''')
        self.stub('gh', '''case "$1" in
  api) printf '%s\\n' "$3" >> "$GH_LOG"; printf '%s' "${EXISTING_TAGS:-}"; exit 0 ;;
  *) echo "unexpected gh command: $*" >&2; exit 2 ;;
esac''')
        self.env = {'PATH': str(self.tools) + ':' + os.environ['PATH'],
                    'GH_LOG': str(self.root / 'gh-log')}

    def write_manifest(self):
        self.payload = (json.dumps(self.manifest, indent=2) + '\n').encode()
        (self.release_dir / 'manifest.json').write_bytes(self.payload)

    def stub(self, name, body):
        path = self.tools / name
        path.write_text('#!/bin/sh\n' + body + '\n')
        path.chmod(0o755)

    def guard(self, *arguments, **env):
        return subprocess.run([sys.executable, str(GUARD), '--root', str(self.root), *arguments],
                              env={**self.env, **env}, capture_output=True, text=True)

    def tag(self, tag=None, **env):
        return self.guard('tag', '--tag', tag or self.manifest['tag'], '--commit', 'b' * 40,
                          '--repository', 'givelotus/bitcoind', **env)

    def stage(self):
        assets = self.root / 'release-assets'
        assets.mkdir()
        (assets / 'manifest.json').write_bytes(self.payload)
        (assets / 'NOTES.md').write_text('candidate release\n')
        with (assets / 'candidate.sha256').open('w') as checksums:
            for target in TARGETS:
                archive = assets / f'{self.manifest["tag"]}-{target}.tar.gz'
                archive.write_bytes(target.encode())
                (assets / f'build-info-{target}.json').write_text('{}\n')
                checksums.write(f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n')
        return assets

    def assets(self, assets, targets=TARGETS):
        arguments = [argument for target in targets for argument in ('--target', target)]
        return self.guard('assets', '--tag', self.manifest['tag'], '--assets', str(assets), *arguments)

    def test_tag_requires_matching_manifest_mainline_commit_and_no_existing_release(self):
        result = self.tag()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.strip(), 'bitcoin-core')
        self.assertEqual((self.root / 'gh-log').read_text().split(), ['repos/givelotus/bitcoind/releases'])
        self.assertNotEqual(self.tag(GIT_STATUS='1').returncode, 0)
        self.assertNotEqual(self.tag(EXISTING_TAGS='bitcoin-core-v0.9.0\nbitcoin-core-v1.0.0\n').returncode, 0)
        self.assertNotEqual(self.tag('bitcoin-core-v1.0.1').returncode, 0)
        self.assertNotEqual(self.tag('bitcoin-abc-v1.0.0').returncode, 0)
        self.assertNotEqual(self.tag('unknown-v1.0.0').returncode, 0)

    def test_tag_rejects_a_manifest_without_chronik(self):
        self.manifest['cmake_args'] = ['-DBUILD_CHRONIK=ON', '-DBUILD_CHRONIK=OFF']
        self.write_manifest()
        result = self.tag()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Chronik', result.stderr)

    def test_assets_require_the_reviewed_manifest_and_every_promised_target(self):
        assets = self.stage()
        result = self.assets(assets)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        sums = (assets / 'SHA256SUMS').read_text().splitlines()
        self.assertEqual(len(sums), len(TARGETS))
        self.assertFalse(list(assets.glob('*.sha256')))

    def test_assets_reject_a_missing_target(self):
        self.assertNotEqual(self.assets(self.stage(), TARGETS + ('arm64-apple-darwin',)).returncode, 0)

    def test_assets_reject_an_unnamed_target_list(self):
        self.assertNotEqual(self.assets(self.stage(), ()).returncode, 0)

    def test_assets_reject_changed_bytes(self):
        assets = self.stage()
        (assets / f'{self.manifest["tag"]}-{TARGETS[0]}.tar.gz').write_bytes(b'other')
        self.assertNotEqual(self.assets(assets).returncode, 0)
        self.assertFalse((assets / 'SHA256SUMS').exists())

    def test_assets_reject_another_manifest(self):
        assets = self.stage()
        (assets / 'manifest.json').write_text('{}\n')
        self.assertNotEqual(self.assets(assets).returncode, 0)


if __name__ == '__main__':
    unittest.main()
