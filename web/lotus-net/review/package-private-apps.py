#!/usr/bin/env python3
"""Package the built private app shells with deterministic timestamps and paths."""
import argparse
import gzip
import hashlib
from pathlib import Path
import shutil
import tarfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', type=Path)
out = parser.parse_args().output.resolve()
out.mkdir(parents=True, exist_ok=True)
root = Path(__file__).resolve().parents[3]
wallet = root / 'wallets/vase-web'
explorer = root / 'explorer'


def package(name, files):
    with (out / name).open('wb') as output:
        with gzip.GzipFile(fileobj=output, filename='', mode='wb', mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode='w', format=tarfile.USTAR_FORMAT) as bundle:
                for member, source in sorted(files):
                    info = tarfile.TarInfo(str(member))
                    info.size = source.stat().st_size
                    info.mode = 0o644
                    with source.open('rb') as content:
                        bundle.addfile(info, content)


shell = wallet / 'dist-live'
(shell / 'sw.js').stat()
package('vase-private-live-shell.tar.gz', [
    (path.relative_to(shell), path) for path in shell.rglob('*') if path.is_file()])
registry = Path('docs/lotus/network-profiles/v1.json')
# Match the server's runtime import and static asset closure; the archive
# must boot independently of the source checkout.
runtime = [explorer / file for file in [
    'package.json', 'server.mjs', 'oracle-api.mjs', 'oracle-source.mjs', 'native-read-gate.mjs', 'economic-data.mjs', 'durable-history.mjs',
    'chronik-proto.mjs', 'node-hash.mjs', 'watch-feed.mjs', 'watch-wire.generated.mjs',
    'stats/source-baseline.json',
    'style.css', 'index.html', 'favicon.png', 'icon-512.png',
    'manifest.webmanifest', 'dist/app.js', 'dist/analytics.js', 'dist/client.js', 'dist/oracle.js', 'dist/exact-decimal.js',
    'dist/history.js', 'dist/records.js', 'dist/miner-message.js',
    'dist/mining-cost.js', 'dist/watches.js', 'dist/address-codec.js',
    'dist/address-watches.js',
    'dist/watch-events.js',
]]
package('lotus-private-explorer.tar.gz',
        [(path.relative_to(root), path) for path in runtime] + [(registry, root / registry)])
shutil.copyfile(wallet / 'artifacts/vase-chromium.zip', out / 'vase-chromium.zip')
names = ['lotus-private-explorer.tar.gz', 'vase-chromium.zip', 'vase-private-live-shell.tar.gz']
(out / 'SHA256SUMS').write_text(''.join(
    f'{hashlib.sha256((out / name).read_bytes()).hexdigest()}  {name}\n' for name in names))
