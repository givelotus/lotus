#!/usr/bin/env python3
"""Smoke-check built packages without starting mining or opening the UI."""
import hashlib
import os
from pathlib import Path
import plistlib
import platform
import subprocess
import tarfile
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
archives = sorted(
    list((root / 'dist').glob('*.tar.gz')) + list((root / 'dist').glob('*.zip'))
)
if not archives:
    raise SystemExit('No packages found; run scripts/package.py first.')

host_system = platform.system().lower()

for archive in archives:
    expected = archive.with_suffix(archive.suffix + '.sha256').read_text().split()[0]
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == expected, archive
    with tempfile.TemporaryDirectory(prefix='lotus-miner-smoke-') as directory:
        if archive.name.endswith('.zip'):
            if host_system == 'darwin':
                subprocess.run(['ditto', '-x', '-k', str(archive), directory], check=True)
            else:
                with zipfile.ZipFile(archive) as zf:
                    zf.extractall(directory)
                    for member in zf.infolist():
                        mode = (member.external_attr >> 16) & 0o777
                        if mode and not member.is_dir():
                            os.chmod(Path(directory) / member.filename, mode)
        else:
            with tarfile.open(archive) as source:
                source.extractall(directory, filter='data')
        package = next(Path(directory).iterdir())
        for filename in (
            'README.md', 'LICENSE', 'DEPENDENCIES.json', 'BUILD.txt',
            'THIRD-PARTY-NOTICES.txt', 'config.example.toml',
        ):
            assert (package / filename).is_file(), filename
        assert (package / 'licenses').is_dir()

        is_windows = '-windows-' in archive.name
        is_macos = 'apple-darwin' in archive.name
        is_linux = 'unknown-linux-gnu' in archive.name
        exe_suffix = '.exe' if is_windows else ''

        cli_binary = package / 'bin' / f'lotus-miner-cli{exe_suffix}'
        assert cli_binary.is_file(), cli_binary
        binaries = [cli_binary]
        gui_binary = package / 'bin' / f'lotus-miner-gui{exe_suffix}'
        if gui_binary.exists():
            binaries.append(gui_binary)
        for app in package.glob('*.app'):
            contents = app / 'Contents'
            assert (contents / 'Resources' / 'LICENSE').is_file()
            assert (contents / 'Resources' / 'DEPENDENCIES.json').is_file()
            info = plistlib.loads((contents / 'Info.plist').read_bytes())
            assert info.get('CFBundleIdentifier') == 'net.lotus.gpu-miner', info.get('CFBundleIdentifier')
            binaries.append(contents / 'MacOS' / info['CFBundleExecutable'])
            if host_system == 'darwin':
                subprocess.run(['codesign', '--verify', '--strict', '--deep', str(app)], check=True)

        can_exec = (
            (is_macos and host_system == 'darwin')
            or (is_linux and host_system == 'linux')
            or (is_windows and host_system == 'windows')
        )

        for binary in binaries:
            if is_macos and host_system == 'darwin':
                linkage = subprocess.check_output(['otool', '-L', str(binary)], text=True)
                for library in linkage.splitlines()[1:]:
                    assert library.strip().startswith(('/usr/lib/', '/System/Library/')), library
            if is_linux and host_system == 'linux' and binary == cli_binary:
                linkage = subprocess.check_output(['ldd', str(binary)], text=True)
                for forbidden in ('libOpenCL', 'libssl', 'libcrypto'):
                    assert forbidden not in linkage, f'{binary.name} must not dynamically link {forbidden}:\n{linkage}'
            if can_exec:
                # Clap exits before config writes, RPC, OpenCL setup or GUI initialization.
                version_out = subprocess.check_output([str(binary), '--version'], cwd=directory, text=True)
                assert 'Lotus GPU Miner' in version_out or binary.name.startswith('lotus-miner-gui'), version_out
                help_out = subprocess.check_output([str(binary), '--help'], cwd=directory, text=True)
                assert '--mine-to-address' in help_out and '--rpc-url' in help_out
    print(f'Verified {archive.name}')

for dmg in sorted((root / 'dist').glob('*.dmg')):
    expected = dmg.with_suffix(dmg.suffix + '.sha256').read_text().split()[0]
    assert hashlib.sha256(dmg.read_bytes()).hexdigest() == expected, dmg
    if host_system == 'darwin':
        subprocess.run(['codesign', '--verify', '--strict', str(dmg)], check=True)
    print(f'Verified {dmg.name}')
