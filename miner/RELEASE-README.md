# Lotus GPU Miner

Mine Lotus (XPI) with your graphics card. No compiler or Rust install needed—just
your normal NVIDIA, AMD, or Intel GPU driver.

## 1. Unpack

- **Linux:** `tar -xzf lotus-miner-*.tar.gz && cd lotus-miner-*`
- **Windows:** Right-click the `.zip` file, choose **Extract All...**, open the
  extracted folder, then open PowerShell or Command Prompt inside it (`Shift` +
  right-click → *Open PowerShell window here*).

The CLI is inside `bin/`: `./bin/lotus-miner-cli` (Linux) or
`.\bin\lotus-miner-cli.exe` (Windows). If your package includes the desktop app,
you can also launch `lotus-miner-gui` (or the `.app` bundle on macOS)—it uses
the same defaults (`Mainnet` → `https://mainnet.lotus.net`, or switch to
`Testnet` → `https://testnet.lotus.net` with one click).

## 2. Run a 10-second benchmark

Check that your GPU is detected and measure your hash rate (no wallet or node
needed):

```sh
# Linux
./bin/lotus-miner-cli --bench 10

# Windows (PowerShell)
.\bin\lotus-miner-cli.exe --bench 10
```

If you have multiple GPUs, pick one with `--gpu-index 0`, `--gpu-index 1`, etc.
At start-up, the `Chose backend:` line shows whether the miner is using `opencl`
(fastest), `wgpu` (automatic GPU fallback via Vulkan/DirectX 12/Metal), or `cpu`
(slowest). If it chose `wgpu` or `cpu`, install or update your GPU vendor's
OpenCL driver (NVIDIA, AMD, or Intel) to get the faster `opencl` path; you can
force a backend with `--device auto|opencl|wgpu|cpu`.

## 3. Mine to the public pool (Mainnet / Testnet)

By default, the miner connects to the mainnet pool (`https://mainnet.lotus.net`).
Add `--network testnet` (or click **Testnet** in `lotus-miner-gui`) to mine on
`https://testnet.lotus.net`. Replace `YOUR_XPI_ADDRESS` with your Lotus address
(`xpi1p...` on mainnet, `txpi1p...` on testnet). If you ran an earlier release,
your saved configuration keeps the network it already names:

```sh
# Mainnet (default)
./bin/lotus-miner-cli --mine-to-address YOUR_XPI_ADDRESS

# Testnet
./bin/lotus-miner-cli --network testnet --mine-to-address YOUR_TESTNET_ADDRESS
```

Add `--worker-id rig1` to label this machine (defaults to `miner`), and
`--message "your text"` (at most 1,024 bytes; a longer one is shortened) to
write a message into a block you find.
(On Windows, replace `./bin/lotus-miner-cli` with `.\bin\lotus-miner-cli.exe`.)

## 4. Mine to your own `lotusd` node or another pool

Every `lotusd` node serves the built-in HTTP pool API (no RPC username or
password required). Point `--pool-url` at any pool or node by URL, DNS name, or
IP address:

```sh
# Local lotusd node
./bin/lotus-miner-cli --pool-url http://127.0.0.1:11604 --mine-to-address YOUR_XPI_ADDRESS

# Another machine on your LAN by IP:port
./bin/lotus-miner-cli --pool-url 192.168.1.50:11604 --mine-to-address YOUR_XPI_ADDRESS

# Remote pool or node by DNS name
./bin/lotus-miner-cli --pool-url my-node.example.com --mine-to-address YOUR_XPI_ADDRESS
```

You can also save settings in a TOML file (see `config.example.toml`) and pass
`--config path/to/config.toml`. Run `./bin/lotus-miner-cli --help` for all
options, or press `Ctrl+C` at any time to stop mining.
