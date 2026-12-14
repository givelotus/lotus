#!/usr/bin/env python3
"""Publication guards for daemon component releases.

Any job that publishes a component release runs both checks, in this order,
with nothing between the second check and the upload:

  tag     The tag names exactly one release-enabled component, the reviewed
          manifest carries that component and tag and builds Chronik, the
          tagged commit is on main, and the destination repository has no
          release for the tag.
  assets  The assets were built from the reviewed manifest: the manifest
          bytes are identical, every promised target has its archive and
          build info, and every checksum verifies. Writes SHA256SUMS.

The checks need git and gh on PATH. They never create tags or releases.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

VERSION = r'-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
REPOSITORY = re.compile(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+')
COMMIT = re.compile(r'[0-9a-f]{40}')
SHA256 = re.compile(r'[0-9a-f]{64}')


class GuardError(Exception):
    pass


def run(*command, cwd):
    return subprocess.run(command, cwd=cwd, check=True, capture_output=True, text=True).stdout


def component_for_tag(root, tag):
    components = json.loads((root / 'daemon/components.json').read_text())['components']
    matched = [
        name for name, config in components.items()
        if config.get('release_enabled', True) and re.fullmatch(re.escape(name) + VERSION, tag)
    ]
    if len(matched) != 1:
        raise GuardError('Invalid component tag')
    return matched[0]


def reviewed_manifest(root, component, tag):
    path = root / 'daemon/releases' / component / 'manifest.json'
    manifest = json.loads(path.read_text())
    if manifest.get('component') != component or manifest.get('tag') != tag:
        raise GuardError('Tag differs from the reviewed component manifest')
    chronik = [flag for flag in manifest.get('cmake_args', []) if flag.startswith('-DBUILD_CHRONIK=')]
    if not chronik or chronik[-1] != '-DBUILD_CHRONIK=ON':
        raise GuardError(f'{component} release must select an in-process Chronik profile')
    return path


def check_tag(root, tag, commit, repository):
    if not COMMIT.fullmatch(commit):
        raise GuardError('The tagged commit must be a full commit ID')
    if not REPOSITORY.fullmatch(repository):
        raise GuardError('The release repository must be OWNER/NAME')
    component = component_for_tag(root, tag)
    reviewed_manifest(root, component, tag)
    try:
        run('git', 'fetch', '--no-tags', 'origin', 'main', cwd=root)
        run('git', 'merge-base', '--is-ancestor', commit, 'origin/main', cwd=root)
    except subprocess.CalledProcessError as error:
        raise GuardError('The tagged commit is not on main') from error
    existing = run('gh', 'api', '--paginate', f'repos/{repository}/releases',
                   '--jq', '.[].tag_name', cwd=root).split()
    if tag in existing:
        raise GuardError('Release already exists; preserve its assets and prepare a new version')
    return component


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_assets(root, tag, assets, targets):
    if not targets:
        raise GuardError('Name every target the release promises')
    component = component_for_tag(root, tag)
    reviewed = reviewed_manifest(root, component, tag)
    staged = assets / 'manifest.json'
    if not staged.is_file() or staged.read_bytes() != reviewed.read_bytes():
        raise GuardError('Assets were not built from the reviewed component manifest')
    for target in targets:
        for name in (f'{tag}-{target}.tar.gz', f'build-info-{target}.json'):
            if not (assets / name).is_file():
                raise GuardError(f'Missing release asset: {name}')
    if component == 'lotusd':
        if not list(assets.glob('lotusd_*_amd64.deb')) or not list(assets.glob('lotusd-*.rpm')):
            raise GuardError('Lotus releases carry Debian and RPM packages')
    sidecars = sorted(assets.glob('*.sha256'))
    lines = set()
    for sidecar in sidecars:
        for line in sidecar.read_text().splitlines():
            checksum, _, name = line.partition('  ')
            name = name.lstrip('*')
            if not SHA256.fullmatch(checksum) or not name or '/' in name or name.startswith('.'):
                raise GuardError(f'Invalid checksum entry in {sidecar.name}')
            path = assets / name
            if not path.is_file() or digest(path) != checksum:
                raise GuardError(f'Checksum mismatch: {name}')
            lines.add(f'{checksum}  {name}\n')
    covered = {line.split('  ', 1)[1].strip() for line in lines}
    for target in targets:
        if f'{tag}-{target}.tar.gz' not in covered:
            raise GuardError(f'No checksum covers {tag}-{target}.tar.gz')
    (assets / 'SHA256SUMS').write_text(''.join(sorted(lines)))
    for sidecar in sidecars:
        sidecar.unlink()
    return component


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    commands = parser.add_subparsers(dest='command', required=True)
    tag = commands.add_parser('tag')
    tag.add_argument('--tag', required=True)
    tag.add_argument('--commit', required=True)
    tag.add_argument('--repository', required=True, help='OWNER/NAME that will hold the release')
    assets = commands.add_parser('assets')
    assets.add_argument('--tag', required=True)
    assets.add_argument('--assets', type=Path, required=True)
    assets.add_argument('--target', action='append', default=[], help='Repeat for every promised target')
    arguments = parser.parse_args()
    try:
        if arguments.command == 'tag':
            print(check_tag(arguments.root, arguments.tag, arguments.commit, arguments.repository))
        else:
            print(check_assets(arguments.root, arguments.tag, arguments.assets, arguments.target))
    except GuardError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
