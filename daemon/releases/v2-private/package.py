#!/usr/bin/env python3
"""Package two measured executables and their copyright notice deterministically."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("manifest", type=Path, help="JSON build record with source.commit and sha256")
parser.add_argument("binaries", type=Path)
parser.add_argument("license", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
manifest = json.loads(args.manifest.read_bytes())
prefix = f'lotusd-{manifest["source"]["commit"][:12]}-{manifest["platform"].replace("/", "-")}'
payloads = {"COPYING": args.license.read_bytes()}
for name in ("lotusd", "lotus-cli"):
    data = (args.binaries / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != manifest["sha256"][name]:
        parser.error(f"Unexpected SHA-256 for {name}")
    payloads[name] = data
payloads["SHA256SUMS"] = "".join(
    f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in sorted(payloads.items())
).encode("ascii")
# Open exclusively so a second validation cannot replace the first artifact.
with args.output.open("xb") as output:
    with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as compressed:
        with tarfile.open(mode="w|", fileobj=compressed, format=tarfile.USTAR_FORMAT) as archive:
            for name, data in sorted(payloads.items()):
                info = tarfile.TarInfo(f"{prefix}/{name}")
                info.size = len(data)
                info.mode = 0o755 if name in ("lotusd", "lotus-cli") else 0o644
                archive.addfile(info, io.BytesIO(data))
