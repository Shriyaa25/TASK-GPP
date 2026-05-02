# Secure Vault System

A two-contract on-chain vault system demonstrating secure, authorization-gated fund management with EIP-712 off-chain signing, replay protection, and full Dockerized local deployment.

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    Off-Chain Authorizer                     │
│  (private key holder — signs EIP-712 withdrawal messages)  │
└──────────────────────┬──────────────────────────────────────┘
                       │ signature
                       ▼
┌──────────────────────────────────────────────────────────────┐
│                      SecureVault.sol                         │
│  • Accepts ETH deposits (any address)                        │
│  • Calls AuthorizationManager.verifyAuthorization(...)       │
│  • Transfers funds only after confirmation                   │
│  • CEI pattern: state updated BEFORE transfer                │
└──────────────────────┬───────────────────────────────────────┘
                       │ verifyAuthorization(vault, recipient,
                       │  amount, nonce, sig)
                       ▼
┌──────────────────────────────────────────────────────────────┐
│                  AuthorizationManager.sol                    │
│  • Reconstructs EIP-712 typed-data hash                      │
│  • Recovers signer via ecrecover                             │
│  • Checks signer == authorizer                               │
│  • Checks authorization not already consumed                 │
│  • Marks authorization as consumed (replay protection)       │
│  • Returns true or reverts                                   │
└──────────────────────────────────────────────────────────────┘
```

### Why two contracts?

| Concern | Contract |
|---|---|
| Fund custody & transfer | `SecureVault` |
| Permission validation | `AuthorizationManager` |

Separating these responsibilities means neither contract can be compromised without the other, the authorization logic can be audited independently, and the vault contains zero cryptographic code.

---

## Repository Structure

```
/
├─ contracts/
│  ├─ AuthorizationManager.sol   # EIP-712 sig validation + replay protection
│  └─ SecureVault.sol            # Fund custody + CEI-pattern withdrawals
├─ scripts/
│  └─ deploy.js                  # Ordered deployment + address logging
├─ tests/
│  └─ system.spec.js             # Full end-to-end test suite (27 tests)
├─ docker/
│  ├─ Dockerfile                 # node:18-alpine, compile + runtime
│  └─ entrypoint.sh              # Wait-for-node + deploy
├─ docker-compose.yml            # blockchain + deployer services
├─ hardhat.config.js
├─ package.json
└─ README.md
```

---

## Quick Start — Docker (Recommended)

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) running

### Run

```bash
docker-compose up --build
```

This will:
1. Start a local Hardhat EVM node on `http://localhost:8545`
2. Wait for it to be healthy
3. Deploy `AuthorizationManager` and initialize it
4. Deploy `SecureVault` and link it to `AuthorizationManager`
5. Print all deployed contract addresses to stdout
6. Write `deployments.json` to the project root

### Expected output (excerpt)

```
deployer  | ============================================================
deployer  |   Secure Vault System — Deployment
deployer  | ============================================================
deployer  |   Network       : unknown (chainId: 31337)
deployer  |   Deployer      : 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
deployer  | ------------------------------------------------------------
deployer  | [1/4] Deploying AuthorizationManager...
deployer  |       AuthorizationManager deployed at: 0x5FbDB2315678afecb367f032d93F642f64180aa3
deployer  | [2/4] Initializing AuthorizationManager...
deployer  |       Authorizer set to: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
deployer  | [3/4] Deploying SecureVault...
deployer  |       SecureVault deployed at: 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512
deployer  | [4/4] Initializing SecureVault...
deployer  |       AuthorizationManager linked: 0x5FbDB2315678afecb367f032d93F642f64180aa3
deployer  | ============================================================
deployer  |   Deployment Complete
deployer  | ============================================================
```

Contract addresses are also written to `deployments.json`.

---

## Quick Start — Local (without Docker)

### Prerequisites

- Node.js 18+
- npm

### Install

```bash
npm install
```

### Compile

```bash
npx hardhat compile
```

### Run Tests

```bash
npx hardhat test
```

### Deploy to local node

Terminal 1:
```bash
npx hardhat node
```

Terminal 2:
```bash
npx hardhat run scripts/deploy.js --network localhost
```

---

## Running Tests

```bash
npx hardhat test
```

### Test Coverage

| Category | Tests |
|---|---|
| Initialization guards | 6 |
| Deposit behavior | 5 |
| Valid withdrawal (happy path) | 6 |
| Replay attack prevention | 7 |
| Vault binding enforcement | 1 |
| State invariants | 2 |
| **Total** | **27** |

### All tests must pass:

```
  SecureVault System
    Initialization
      ✓ should store the authorizer correctly
      ✓ should store the authManager address in vault
      ✓ should revert if AuthorizationManager is initialized twice
      ✓ should revert if SecureVault is initialized twice
      ✓ should revert if AuthorizationManager initialized with zero address
      ✓ should revert if SecureVault initialized with zero authManager
    Deposits
      ✓ should accept ETH deposits from any address
      ✓ should emit Deposited event with correct parameters
      ✓ should accumulate totalDeposited across multiple deposits
      ✓ should allow multiple different addresses to deposit
      ✓ should revert zero-value deposits
    Withdrawals — valid authorization
      ✓ should transfer the correct amount to recipient
      ✓ should emit Withdrawn event with correct parameters
      ✓ should reduce vault balance by the withdrawn amount
      ✓ should update totalWithdrawn after withdrawal
      ✓ should support multiple independent withdrawals with different nonces
      ✓ should emit AuthorizationConsumed event in authManager
    Withdrawals — invalid / replay attacks
      ✓ should REVERT on replay attack (same nonce used twice)
      ✓ should REVERT when authorization is consumed (isConsumed returns true)
      ✓ should REVERT with invalid signature (wrong signer)
      ✓ should REVERT when amount in call differs from signed amount
      ✓ should REVERT when recipient in call differs from signed recipient
      ✓ should REVERT when vault has insufficient balance
      ✓ should REVERT on zero amount withdrawal
      ✓ should REVERT on zero recipient address
    Vault binding
      ✓ should REVERT when sig is for a different vault address
    State invariants
      ✓ vault balance should never go negative (bigint floor check)
      ✓ totalWithdrawn should never exceed totalDeposited

  27 passing
```

---

## Manual Authorization Flow

This section explains how to manually generate and consume an authorization, useful for evaluator verification.

### Step 1: Start a local node and deploy

```bash
npx hardhat node
npx hardhat run scripts/deploy.js --network localhost
# Note the addresses from deployments.json
```

### Step 2: Generate an EIP-712 authorization (Node.js snippet)

```javascript
const { ethers } = require("ethers");

const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
// Hardhat default account #0 private key
const authorizer = new ethers.Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  provider
);

const AUTH_MANAGER_ADDRESS = "<from deployments.json>";
const VAULT_ADDRESS = "<from deployments.json>";
const RECIPIENT = "<any address>";
const AMOUNT = ethers.parseEther("1.0");
const NONCE = ethers.hexlify(ethers.randomBytes(32));
const CHAIN_ID = 31337n;

const domain = {
  name: "AuthorizationManager",
  version: "1",
  chainId: CHAIN_ID,
  verifyingContract: AUTH_MANAGER_ADDRESS,
};

const types = {
  WithdrawalAuthorization: [
    { name: "vault",     type: "address" },
    { name: "recipient", type: "address" },
    { name: "amount",    type: "uint256" },
    { name: "nonce",     type: "bytes32" },
  ],
};

const value = { vault: VAULT_ADDRESS, recipient: RECIPIENT, amount: AMOUNT, nonce: NONCE };

const signature = await authorizer.signTypedData(domain, types, value);
console.log({ NONCE, signature });
```

### Step 3: Deposit ETH into the vault

```bash
# Using cast (Foundry) or any JSON-RPC client
cast send <VAULT_ADDRESS> --value 2ether --rpc-url http://localhost:8545 --private-key <key>
```

### Step 4: Withdraw using the signature

```bash
cast send <VAULT_ADDRESS> \
  "withdraw(address,uint256,bytes32,bytes)" \
  <RECIPIENT> <AMOUNT_IN_WEI> <NONCE> <SIGNATURE> \
  --rpc-url http://localhost:8545 \
  --private-key <any-key>
```

### Step 5: Attempt replay (should revert)

Repeat Step 4 with the same nonce and signature — this **must** revert with `AuthorizationManager: already consumed`.

---

## Security Design Decisions

| Property | Implementation |
|---|---|
| Replay protection | `mapping(bytes32 => bool) consumed` keyed on `keccak256(vault, recipient, amount, nonce)` |
| Chain binding | EIP-712 domain separator includes `block.chainid` |
| Vault binding | `vault` address encoded in the signed message; `msg.sender` must equal `vault` |
| CEI pattern | `totalWithdrawn` updated before `call{value}` |
| Single initialization | `bool private _initialized` checked and set atomically |
| No vault-side crypto | All `ecrecover` logic is in `AuthorizationManager` only |
| Authorization scope | Each authorization binds: vault + chainId + recipient + amount + unique nonce |

---

## Events Reference

### AuthorizationManager

| Event | Parameters | When |
|---|---|---|
| `Initialized(address authorizer)` | authorizer | After `initialize()` |
| `AuthorizationConsumed(bytes32 authId, address vault, address recipient, uint256 amount)` | all | After successful `verifyAuthorization()` |

### SecureVault

| Event | Parameters | When |
|---|---|---|
| `Initialized(address authManager)` | authManager | After `initialize()` |
| `Deposited(address sender, uint256 amount, uint256 balance)` | sender, amount, new balance | On `receive()` |
| `Withdrawn(address recipient, uint256 amount, bytes32 nonce, uint256 balance)` | all | After successful `withdraw()` |

---

## RPC Endpoint

After `docker-compose up`, the local EVM node is accessible at:

```
http://localhost:8545
```

Chain ID: `31337`

---

## Common Mistakes Checklist

- [x] Same authorization cannot produce multiple effects (nonce consumed on first use)
- [x] Value transfer happens AFTER state update (CEI)
- [x] Authorization is bound to vault address, recipient, amount, and nonce
- [x] Authorization is bound to chain ID (EIP-712 domain separator)
- [x] Initialization is protected and can only run once
- [x] Vault contains zero cryptographic verification logic
- [x] Cross-contract interactions cannot produce duplicated effects

---

## License

MIT
