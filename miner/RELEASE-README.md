# Lotus GPU Miner

Mine Lotus (XPI) with your graphics card. No compiler or Rust install needed—just
your normal NVIDIA, AMD, or Intel GPU driver.

## 1. Unpack

- **Linux:** `tar -xzf lotus-miner-*.tar.gz && cd lotus-miner-*`
- **Windows:** Right-click the `.zip` file, choose **Extract All...**, open the
  extracted folder, then open PowerShell or Command Prompt inside it (`Shift` +
  right-click → *Open PowerShell window here*).

The executable is inside `bin/`: `./bin/lotus-miner-cli` (Linux) or
`.\bin\lotus-miner-cli.exe` (Windows).

## 2. Run a 10-second benchmark

Check that your GPU is detected and measure your hash rate (no wallet or node
needed):

```sh
# Linux
./bin/lotus-miner-cli --protocol v2 --bench 10

# Windows (PowerShell)
.\bin\lotus-miner-cli.exe --protocol v2 --bench 10
```

If you have multiple GPUs, pick one with `--gpu-index 0`, `--gpu-index 1`, etc.
At start-up, the `Chose backend:` line shows whether the miner is using `opencl`
(fastest), `wgpu` (automatic GPU fallback via Vulkan/DirectX 12/Metal), or `cpu`
(slowest). If it chose `wgpu` or `cpu`, install or update your GPU vendor's
OpenCL driver (NVIDIA, AMD, or Intel) to get the faster `opencl` path; you can
force a backend with `--device auto|opencl|wgpu|cpu`.

## 3. Mine to your address through a pool

Replace `YOUR_XPI_ADDRESS` with your Lotus address (`xpi1...`) and use your
pool's URL:

```sh
./bin/lotus-miner-cli --protocol v2 --v2-mode pool \
  --rpc-url https://YOUR-POOL-URL \
  --mine-to-address YOUR_XPI_ADDRESS
```

(On Windows, replace `./bin/lotus-miner-cli` with `.\bin\lotus-miner-cli.exe`
and use `` ` `` instead of `\` for line breaks, or put everything on one line.)

## 4. Mine solo against your own `lotusd` node

Start a synced `lotusd` node with JSON-RPC enabled (default port `10604`), then
point the miner at it using your node's RPC username, RPC password, and your
Lotus payout address:

```sh
./bin/lotus-miner-cli --protocol v2 --v2-mode solo \
  --rpc-url http://127.0.0.1:10604 \
  --rpc-user lotus \
  --rpc-password YOUR_RPC_PASSWORD \
  --mine-to-address YOUR_XPI_ADDRESS
```

You can also save settings in a TOML file (see `config.example.toml`) and pass
`--config path/to/config.toml`. Run `./bin/lotus-miner-cli --help` for all
options, or press `Ctrl+C` at any time to stop mining.
