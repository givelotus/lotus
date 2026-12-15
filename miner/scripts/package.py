#!/usr/bin/env python3
"""Build a standalone CLI/desktop archive with dependency notices and checksums."""
import argparse
import hashlib
import json
import os
import plistlib
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)


def run(*args):
    return subprocess.check_output(args, text=True)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cli-only', action='store_true', help='omit the desktop GUI')
    parser.add_argument(
        '--target',
        default=None,
        help='Rust target triple to build (defaults to rustc host triple)',
    )
    parser.add_argument(
        '--extra-license',
        action='append',
        default=[],
        metavar='NAME=PATH',
        help='Additional third-party license file to include under licenses/NAME/',
    )
    parser.add_argument(
        '--build-note',
        default='OpenCL GPU driver/runtime required.',
        help='Extra line recorded in BUILD.txt',
    )
    return parser.parse_args()


def main():
    options = parse_args()
    host = next(
        line.split(': ', 1)[1]
        for line in run('rustc', '-vV').splitlines()
        if line.startswith('host: ')
    )
    target_triple = options.target or host
    is_windows = '-windows-' in target_triple
    is_macos = target_triple.endswith('apple-darwin')
    is_linux = target_triple.endswith('unknown-linux-gnu')
    if not (is_macos or is_linux or is_windows):
        raise SystemExit(f'Unsupported target triple: {target_triple}')

    exe_suffix = '.exe' if is_windows else ''

    build = ['cargo', 'build', '--locked', '--release', '--target', target_triple, '-p', 'lotus-miner-cli']
    if not options.cli_only:
        build += ['-p', 'lotus-miner-gui']
    subprocess.run(build, check=True)

    metadata = json.loads(
        run('cargo', 'metadata', '--locked', '--format-version', '1', '--filter-platform', target_triple)
    )
    packages = {p['id']: p for p in metadata['packages']}
    nodes = {n['id']: n for n in metadata['resolve']['nodes']}
    cli = next(p for p in packages.values() if p['name'] == 'lotus-miner-cli')
    entrypoints = {'lotus-miner-cli'} if options.cli_only else {'lotus-miner-cli', 'lotus-miner-gui'}
    pending = [p['id'] for p in packages.values() if p['name'] in entrypoints]
    selected = set()
    while pending:
        package_id = pending.pop()
        if package_id in selected:
            continue
        selected.add(package_id)
        pending.extend(nodes[package_id]['dependencies'])

    component = 'lotus-miner-cli' if options.cli_only else 'lotus-miner'
    name = f"{component}-{cli['version']}-{target_triple}"
    dist = ROOT / 'dist'
    dist.mkdir(exist_ok=True)
    # Respect Cargo's target directory override (e.g. shared CI caches).
    target_dir = Path(metadata['target_directory'])

    with tempfile.TemporaryDirectory(prefix='lotus-miner-package-') as temporary:
        stage = Path(temporary) / name
        (stage / 'bin').mkdir(parents=True)
        shutil.copy2(
            target_dir / target_triple / 'release' / f'lotus-miner-cli{exe_suffix}',
            stage / 'bin' / f'lotus-miner-cli{exe_suffix}',
        )
        if not options.cli_only:
            gui_binary = target_dir / target_triple / 'release' / f'lotus-miner-gui{exe_suffix}'
            if is_macos:
                app = stage / 'Lotus GPU Miner.app'
                contents = app / 'Contents'
                (contents / 'MacOS').mkdir(parents=True)
                shutil.copy2(gui_binary, contents / 'MacOS' / 'lotus-miner-gui')
                info = {
                    'CFBundleExecutable': 'lotus-miner-gui',
                    'CFBundleIdentifier': 'org.givelotus.gpu-miner',
                    'CFBundleName': 'Lotus GPU Miner',
                    'CFBundlePackageType': 'APPL',
                    'CFBundleShortVersionString': cli['version'],
                    'CFBundleVersion': cli['version'],
                    'NSHighResolutionCapable': True,
                }
                icon_png = ROOT / 'lotus-miner-gui' / 'assets' / 'icon.png'
                if icon_png.is_file() and shutil.which('sips') and shutil.which('iconutil'):
                    resources = contents / 'Resources'
                    resources.mkdir(parents=True, exist_ok=True)
                    iconset = Path(temporary) / 'AppIcon.iconset'
                    iconset.mkdir()
                    for px, label in (
                        (16, 'icon_16x16.png'),
                        (32, 'icon_16x16@2x.png'),
                        (32, 'icon_32x32.png'),
                        (64, 'icon_32x32@2x.png'),
                        (128, 'icon_128x128.png'),
                        (256, 'icon_128x128@2x.png'),
                        (256, 'icon_256x256.png'),
                        (512, 'icon_256x256@2x.png'),
                        (512, 'icon_512x512.png'),
                    ):
                        subprocess.run(
                            ['sips', '-z', str(px), str(px), str(icon_png), '--out', str(iconset / label)],
                            check=True,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                        )
                    subprocess.run(
                        ['iconutil', '-c', 'icns', str(iconset), '-o', str(resources / 'AppIcon.icns')],
                        check=True,
                    )
                    info['CFBundleIconFile'] = 'AppIcon'
                (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
            else:
                shutil.copy2(gui_binary, stage / 'bin' / f'lotus-miner-gui{exe_suffix}')

        # Package the concise one-page user README as README.md in the archive.
        readme_src = ROOT / 'RELEASE-README.md'
        if not readme_src.is_file():
            readme_src = ROOT / 'README.md'
        shutil.copy2(readme_src, stage / 'README.md')
        for filename in ('LICENSE', 'config.example.toml'):
            shutil.copy2(ROOT / filename, stage / filename)

        notices = []
        for package_id in sorted(selected):
            package = packages[package_id]
            source = Path(package['manifest_path']).parent
            license_paths = set()
            for pattern in (
                'LICENSE*', 'LICENCE*', 'COPYING*', 'NOTICE*',
                'license*', 'licence*', '*/LICENSE*', '*/COPYING*',
            ):
                license_paths.update(p for p in source.glob(pattern) if p.is_file())
            if package.get('license_file'):
                license_paths.add(source / package['license_file'])
            if package['source'] is None:
                license_paths.add(ROOT / 'LICENSE')
            supplement = ROOT / 'licenses' / f"{package['name']}-{package['version']}"
            if supplement.is_dir():
                license_paths.update(p for p in supplement.iterdir() if p.is_file())
            if not any(p.name.upper().startswith(('LICENSE', 'COPYING', 'LICENCE')) for p in license_paths):
                expression = package.get('license') or ''
                standard = {
                    'MIT': 'MIT',
                    'Apache-2.0': 'Apache-2.0',
                    'CC0-1.0': 'CC0-1.0',
                    'BSL-1.0': 'BSL-1.0',
                    'MIT OR Apache-2.0': 'Apache-2.0',
                    'Apache-2.0 OR MIT': 'Apache-2.0',
                    'MIT/Apache-2.0': 'Apache-2.0',
                    'Apache-2.0/MIT': 'Apache-2.0',
                    'Zlib OR Apache-2.0 OR MIT': 'Apache-2.0',
                }.get(expression)
                if standard:
                    license_paths.add(ROOT / 'licenses' / f'{standard}.txt')
                    # Preserve every source notice when upstream omitted a license file.
                    shutil.copytree(source, stage / 'license-sources' / f"{package['name']}-{package['version']}")
                else:
                    raise SystemExit(f"Missing license text for {package['name']} {package['version']} ({expression!r})")
            destination = stage / 'licenses' / f"{package['name']}-{package['version']}"
            destination.mkdir(parents=True)
            for index, path in enumerate(sorted(license_paths)):
                shutil.copy2(path, destination / f'{index}-{path.name}')
            notices.append({
                key: package.get(key)
                for key in ('name', 'version', 'authors', 'license', 'repository', 'source')
            })

        extra_license_names = []
        for entry in options.extra_license:
            if '=' not in entry:
                raise SystemExit(f'Invalid --extra-license value (expected NAME=PATH): {entry!r}')
            lic_name, lic_path = entry.split('=', 1)
            src_path = Path(lic_path)
            if not src_path.is_file():
                raise SystemExit(f'Extra license file not found: {src_path}')
            dest_dir = stage / 'licenses' / lic_name
            dest_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_path, dest_dir / src_path.name)
            extra_license_names.append(lic_name)

        (stage / 'DEPENDENCIES.json').write_text(json.dumps(notices, indent=2) + '\n')
        extra_note = ''
        if extra_license_names:
            extra_note = (
                'Additional bundled/statically linked native components: '
                + ', '.join(extra_license_names)
                + ' (see licenses/).\n'
            )
        (stage / 'THIRD-PARTY-NOTICES.txt').write_text(
            'See DEPENDENCIES.json for names, authors, licenses and source locations.\n'
            'licenses/ preserves distributed license files and documented supplements.\n'
            'Where no dedicated license text was distributed, the selected standard\n'
            'MIT, Apache-2.0, CC0-1.0 or BSL-1.0 text is supplied and the complete published\n'
            'crate source is retained in license-sources/ to preserve original notices.\n'
            + extra_note
        )
        (stage / 'BUILD.txt').write_text(
            run('rustc', '-vV')
            + run('cargo', '-V')
            + f'Target: {target_triple}\n'
            + f'{options.build_note}\n'
        )

        for app in stage.glob('*.app'):
            resources = app / 'Contents' / 'Resources'
            resources.mkdir(exist_ok=True)
            for filename in (
                'README.md', 'LICENSE', 'DEPENDENCIES.json', 'BUILD.txt',
                'THIRD-PARTY-NOTICES.txt', 'config.example.toml',
            ):
                shutil.copy2(stage / filename, resources / filename)
            for directory in ('licenses', 'license-sources'):
                if (stage / directory).exists():
                    shutil.copytree(stage / directory, resources / directory)
            subprocess.run(['codesign', '--force', '--sign', '-', str(app)], check=True)
            subprocess.run(['codesign', '--verify', '--strict', str(app)], check=True)

        if is_windows:
            archive = dist / f'{name}.zip'
            with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, strict_timestamps=False) as zf:
                for path in sorted(stage.rglob('*')):
                    if path.is_file():
                        zf.write(path, arcname=str(path.relative_to(temporary)))
        else:
            archive = dist / f'{name}.tar.gz'
            with tarfile.open(archive, 'w:gz') as output:
                output.add(stage, arcname=name)

    checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(archive.suffix + '.sha256').write_text(f'{checksum}  {archive.name}\n')
    print(archive)


if __name__ == '__main__':
    main()
