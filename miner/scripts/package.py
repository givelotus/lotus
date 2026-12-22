#!/usr/bin/env python3
"""Build a standalone CLI/desktop archive with dependency notices and checksums."""
import argparse
import base64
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
MACOS_BUNDLE_ID = 'net.lotus.gpu-miner'


def run(*args):
    return subprocess.check_output(args, text=True)


def parse_args(argv=None):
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
    parser.add_argument(
        '--sign-identity',
        default=None,
        help=(
            'macOS Developer ID Application signing identity '
            '(defaults to APPLE_DEVELOPER_ID_APPLICATION env var; '
            'falls back to ad-hoc signing when unset)'
        ),
    )
    parser.add_argument(
        '--notarize',
        action='store_true',
        default=None,
        help=(
            'Notarize and staple signed macOS artifacts via xcrun notarytool '
            '(also enabled when APPLE_NOTARIZE=1)'
        ),
    )
    return parser.parse_args(argv)


def resolve_sign_identity(options, environ=None):
    env = os.environ if environ is None else environ
    identity = options.sign_identity
    if identity is None:
        identity = env.get('APPLE_DEVELOPER_ID_APPLICATION', '').strip()
    else:
        identity = identity.strip()
    return identity or None


def resolve_notarize(options, environ=None):
    env = os.environ if environ is None else environ
    if options.notarize is True:
        return True
    return env.get('APPLE_NOTARIZE', '').strip() == '1'


def write_sha256(path: Path) -> Path:
    checksum = hashlib.sha256(path.read_bytes()).hexdigest()
    sidecar = path.with_suffix(path.suffix + '.sha256')
    sidecar.write_text(f'{checksum}  {path.name}\n')
    return sidecar


def sign_macos_path(path: Path, identity: str | None) -> None:
    if identity:
        subprocess.run(
            [
                'codesign',
                '--force',
                '--options',
                'runtime',
                '--timestamp',
                '--sign',
                identity,
                str(path),
            ],
            check=True,
        )
        subprocess.run(
            ['codesign', '--verify', '--strict', '--deep', str(path)],
            check=True,
        )
    else:
        subprocess.run(['codesign', '--force', '--sign', '-', str(path)], check=True)
        subprocess.run(['codesign', '--verify', '--strict', str(path)], check=True)


def sign_macos_app(app: Path, identity: str | None) -> None:
    """Sign a macOS .app bundle inner-first when a real identity is provided."""
    if identity:
        macos_dir = app / 'Contents' / 'MacOS'
        if macos_dir.is_dir():
            for inner in sorted(macos_dir.iterdir()):
                if inner.is_file():
                    sign_macos_path(inner, identity)
    sign_macos_path(app, identity)


def prepare_notary_credentials(temp_dir: Path, environ=None) -> tuple[str, str, Path]:
    """Validate App Store Connect API key env vars and materialize a 0600 .p8 file."""
    env = os.environ if environ is None else environ
    key_id = env.get('APPLE_API_KEY_ID', '').strip()
    issuer_id = env.get('APPLE_API_ISSUER_ID', '').strip()
    key_b64 = env.get('APPLE_API_KEY_P8_BASE64', '').strip()
    key_path_env = env.get('APPLE_API_KEY_PATH', '').strip()

    missing = []
    if not key_id:
        missing.append('APPLE_API_KEY_ID')
    if not issuer_id:
        missing.append('APPLE_API_ISSUER_ID')
    if not key_b64 and not key_path_env:
        missing.append('APPLE_API_KEY_P8_BASE64 (or APPLE_API_KEY_PATH)')
    if missing:
        raise SystemExit(
            'macOS notarization requested (APPLE_NOTARIZE=1 / --notarize) '
            'but required environment variables are missing: ' + ', '.join(missing)
        )

    if key_b64:
        key_file = temp_dir / f'AuthKey_{key_id}.p8'
        raw = base64.b64decode(key_b64)
        fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, raw)
        finally:
            os.close(fd)
        return key_id, issuer_id, key_file

    key_file = Path(key_path_env)
    if not key_file.is_file():
        raise SystemExit(f'APPLE_API_KEY_PATH not found: {key_file}')
    return key_id, issuer_id, key_file


def notarize_and_staple_macos(target: Path, temp_dir: Path, key_id: str, issuer_id: str, key_file: Path) -> None:
    """Submit a signed .app or .dmg to Apple notarization and staple the ticket."""
    if target.suffix == '.app':
        submit_path = temp_dir / f'{target.stem}-notary.zip'
        subprocess.run(
            ['ditto', '-c', '-k', '--keepParent', str(target), str(submit_path)],
            check=True,
        )
    else:
        submit_path = target

    subprocess.run(
        [
            'xcrun',
            'notarytool',
            'submit',
            str(submit_path),
            '--key',
            str(key_file),
            '--key-id',
            key_id,
            '--issuer',
            issuer_id,
            '--wait',
        ],
        check=True,
    )
    if target.suffix in ('.app', '.dmg', '.pkg'):
        subprocess.run(['xcrun', 'stapler', 'staple', str(target)], check=True)


def create_macos_zip(stage: Path, archive: Path) -> None:
    if shutil.which('ditto'):
        subprocess.run(
            ['ditto', '-c', '-k', '--keepParent', str(stage), str(archive)],
            check=True,
        )
    else:
        with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, strict_timestamps=False) as zf:
            for path in sorted(stage.rglob('*')):
                if path.is_file():
                    zf.write(path, arcname=str(path.relative_to(stage.parent)))


def create_macos_dmg(stage: Path, dmg_path: Path, identity: str | None) -> None:
    subprocess.run(
        [
            'hdiutil',
            'create',
            '-volname',
            'Lotus GPU Miner',
            '-srcfolder',
            str(stage),
            '-ov',
            '-format',
            'UDZO',
            str(dmg_path),
        ],
        check=True,
    )
    if identity:
        subprocess.run(
            ['codesign', '--force', '--timestamp', '--sign', identity, str(dmg_path)],
            check=True,
        )
        subprocess.run(['codesign', '--verify', '--strict', str(dmg_path)], check=True)


def main(argv=None):
    os.chdir(ROOT)
    options = parse_args(argv)
    sign_identity = resolve_sign_identity(options)
    notarize = resolve_notarize(options)
    if notarize and not sign_identity:
        raise SystemExit(
            'macOS notarization requires a Developer ID Application signing identity '
            '(--sign-identity or APPLE_DEVELOPER_ID_APPLICATION).'
        )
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
                    'CFBundleIdentifier': MACOS_BUNDLE_ID,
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

        notary_creds = None
        if is_macos and notarize:
            notary_creds = prepare_notary_credentials(Path(temporary))

        if is_macos and sign_identity:
            cli_staged = stage / 'bin' / 'lotus-miner-cli'
            sign_macos_path(cli_staged, sign_identity)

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
            sign_macos_app(app, sign_identity)
            if notary_creds is not None:
                notarize_and_staple_macos(app, Path(temporary), *notary_creds)

        produced = []
        if is_windows:
            archive = dist / f'{name}.zip'
            with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, strict_timestamps=False) as zf:
                for path in sorted(stage.rglob('*')):
                    if path.is_file():
                        zf.write(path, arcname=str(path.relative_to(temporary)))
            produced.append(archive)
        else:
            archive = dist / f'{name}.tar.gz'
            with tarfile.open(archive, 'w:gz') as output:
                output.add(stage, arcname=name)
            produced.append(archive)

            if is_macos and sign_identity:
                mac_zip = dist / f'{name}.zip'
                create_macos_zip(stage, mac_zip)
                if notary_creds is not None:
                    # Also submit the staged zip so standalone bin/lotus-miner-cli is notarized.
                    notarize_and_staple_macos(mac_zip, Path(temporary), *notary_creds)
                produced.append(mac_zip)

                if not options.cli_only and shutil.which('hdiutil'):
                    mac_dmg = dist / f'{name}.dmg'
                    create_macos_dmg(stage, mac_dmg, sign_identity)
                    if notary_creds is not None:
                        notarize_and_staple_macos(mac_dmg, Path(temporary), *notary_creds)
                    produced.append(mac_dmg)

    for artifact in produced:
        write_sha256(artifact)
        print(artifact)


if __name__ == '__main__':
    main()
