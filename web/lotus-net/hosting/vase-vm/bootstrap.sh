#!/bin/bash
set -euo pipefail
cd "$1"
sha256sum -c SHA256SUMS
sudo install -d -m 0755 /opt/lotus-v2-vase-preview
sudo install -m 0755 lotusd lotus-cli /opt/lotus-v2-vase-preview/
sudo cp -R lib /opt/lotus-v2-vase-preview/
if ! id lotus-vase >/dev/null 2>&1; then sudo useradd --system --home /var/lib/lotus-vase --shell /usr/sbin/nologin lotus-vase; fi
sudo install -d -o lotus-vase -g lotus-vase -m 0700 /var/lib/lotus-vase
sudo tee /etc/systemd/system/lotus-vase-preview.service >/dev/null <<'SERVICE'
[Unit]
Description=Lotus V2 disposable wallet test network
After=network.target

[Service]
Type=simple
User=lotus-vase
Group=lotus-vase
ExecStart=/opt/lotus-v2-vase-preview/lib/ld-linux-aarch64.so.1 --library-path /opt/lotus-v2-vase-preview/lib /opt/lotus-v2-vase-preview/lotusd -regtest -datadir=/var/lib/lotus-vase -server=1 -networkactive=0 -listen=0 -connect=0 -dnsseed=0 -discover=0 -dbcache=64 -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 -rpcport=19443 -chronik=1 -chronikbind=127.0.0.1:19444 -chronikpubliconrpcport=0
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/lotus-vase
Restart=on-failure

[Install]
WantedBy=multi-user.target
SERVICE
sudo systemctl daemon-reload
sudo systemctl enable --now lotus-vase-preview
