#!/bin/sh
set -e

echo "============================================================"
echo "  Secure Vault System — Deployer Container"
echo "============================================================"

# ── Wait for the blockchain node to be ready ────────────────────────────────
BLOCKCHAIN_URL="${BLOCKCHAIN_URL:-http://blockchain:8545}"
MAX_RETRIES=30
COUNT=0

echo "[deployer] Waiting for blockchain node at ${BLOCKCHAIN_URL}..."
until wget -qO- \
  --post-data='{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' \
  --header='Content-Type: application/json' \
  "${BLOCKCHAIN_URL}" 2>/dev/null | grep -q "result"; do
  COUNT=$((COUNT + 1))
  if [ "$COUNT" -ge "$MAX_RETRIES" ]; then
    echo "[deployer] ERROR: Blockchain node did not become ready in time."
    exit 1
  fi
  echo "[deployer] Attempt ${COUNT}/${MAX_RETRIES} — node not ready, retrying in 2s..."
  sleep 2
done

echo "[deployer] Blockchain node is ready."
echo ""

# ── Run the deployment script ────────────────────────────────────────────────
echo "[deployer] Deploying contracts..."
npx hardhat run scripts/deploy.js --network localhost

echo ""
echo "[deployer] Deployment complete. Contract addresses:"
cat deployments.json

echo ""
echo "============================================================"
echo "  Deployment finished. RPC available at: ${BLOCKCHAIN_URL}"
echo "============================================================"
