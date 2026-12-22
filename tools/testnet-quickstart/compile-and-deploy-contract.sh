#!/usr/bin/env bash
set -euo pipefail

WORKBENCH_PORT="${WORKBENCH_PORT:-32180}"
EXPLORER_PORT="${EXPLORER_PORT:-32181}"
BASE_URL="http://127.0.0.1:${WORKBENCH_PORT}"

if ! OVERVIEW="$(curl -sf "${BASE_URL}/api/overview")"; then
  echo "ERROR: Workbench server is not running at ${BASE_URL}." >&2
  echo "Run ./tools/testnet-quickstart/start-testnet.sh first." >&2
  exit 1
fi

echo "=================================================================="
echo " Lotus contract compilation, funding and spend"
echo "=================================================================="

CONTRACT_PAYLOAD="$(node -e '
  const { presets } = JSON.parse(fs.readFileSync(0, "utf8"));
  const preset = presets?.find(({ id }) => id === "hashlock");
  if (!preset) throw new Error("The workbench did not publish its Hashlock preset.");
  const { contract, source, bindings } = preset;
  process.stdout.write(JSON.stringify({ contract, source, bindings }));
' <<< "${OVERVIEW}")"

echo "[1/3] Compiling Hashlock.lotus via tools/lotus-compiler..."
COMPILED_ROOT="$(curl -sf -X POST "${BASE_URL}/api/compile" \
  -H "Content-Type: application/json" \
  -d "${CONTRACT_PAYLOAD}" | node -e '
    const d = JSON.parse(fs.readFileSync(0, "utf8"));
    if (!d.ok) {
      console.error("Compilation failed:", d);
      process.exit(1);
    }
    const art = d.artifact;
    const branch = art.branches[0];
    console.error("  Contract", art.contractName);
    console.error("  Profile", art.profile);
    console.error("  Branch", branch.name);
    console.error("  ASM", branch.asm.join(" "));
    console.error("  Script hex", branch.scriptHex);
    console.error("  Leaf hash", branch.leafHash);
    console.error("  Root commitment", art.commitments.rootHex);
    process.stdout.write(art.commitments.rootHex);
  ')"

echo ""
echo "[2/3] Funding the compiled output and broadcasting its spend..."
SPEND_TXID="$(curl -sf -X POST "${BASE_URL}/api/send-tx" \
  -H "Content-Type: application/json" \
  -d '{"mode":"v2_contract_hashlock"}' | node -e '
    const d = JSON.parse(fs.readFileSync(0, "utf8"));
    if (!d.ok) {
      console.error("Deploy/spend failed:", d);
      process.exit(1);
    }
    if (d.branchRoot !== process.argv[1]) throw new Error("The funded output did not use the compiled root.");
    console.error("  Funding transaction", d.fundTxid);
    console.error("  Spend transaction", d.spendTxid);
    process.stdout.write(d.spendTxid);
  ' "${COMPILED_ROOT}")"

echo ""
echo "[3/3] Mining up to two blocks to confirm the contract spend..."
confirmed=0
for attempt in 1 2; do
  curl -sf -X POST "${BASE_URL}/api/mine" \
    -H "Content-Type: application/json" \
    -d '{"count":1}' | node -e '
      const d = JSON.parse(fs.readFileSync(0, "utf8"));
      console.log("  Mined block", d.blocks?.[0]);
      console.log("  Chain height", d.height);
    '
  if curl -sf "${BASE_URL}/api/tx/${SPEND_TXID}" | node -e '
    const { tx } = JSON.parse(fs.readFileSync(0, "utf8"));
    if (tx?.txid !== process.argv[1] || !(tx.confirmations > 0)) process.exit(1);
    console.log("  Confirmed in block", tx.blockhash);
  ' "${SPEND_TXID}"; then
    confirmed=1
    break
  fi
done
if [[ "${confirmed}" -ne 1 ]]; then
  echo "Contract spend still pending after two blocks." >&2
  exit 1
fi

echo ""
echo "Contract transaction confirmed!"
echo "  Workbench Tx API : ${BASE_URL}/api/tx/${SPEND_TXID}"
echo "  Explorer transaction http://127.0.0.1:${EXPLORER_PORT}/tx/${SPEND_TXID}"
