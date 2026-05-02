/**
 * deploy.js
 *
 * Deployment script for the SecureVault system.
 *
 * Execution order:
 *  1. Deploy AuthorizationManager
 *  2. Initialize AuthorizationManager with deployer as authorizer
 *  3. Deploy SecureVault
 *  4. Initialize SecureVault with the AuthorizationManager address
 *  5. Write deployment info to deployments.json and stdout
 *
 * Usage:
 *   npx hardhat run scripts/deploy.js --network localhost
 */

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();

  console.log("=".repeat(60));
  console.log("  Secure Vault System — Deployment");
  console.log("=".repeat(60));
  console.log(`  Network       : ${network.name} (chainId: ${network.chainId})`);
  console.log(`  Deployer      : ${deployer.address}`);
  console.log(
    `  Balance       : ${ethers.formatEther(
      await ethers.provider.getBalance(deployer.address)
    )} ETH`
  );
  console.log("-".repeat(60));

  // ── Step 1: Deploy AuthorizationManager ──────────────────────────────────
  console.log("\n[1/4] Deploying AuthorizationManager...");
  const AuthorizationManager = await ethers.getContractFactory(
    "AuthorizationManager"
  );
  const authManager = await AuthorizationManager.deploy();
  await authManager.waitForDeployment();
  const authManagerAddress = await authManager.getAddress();
  console.log(`      AuthorizationManager deployed at: ${authManagerAddress}`);

  // ── Step 2: Initialize AuthorizationManager ───────────────────────────────
  console.log("\n[2/4] Initializing AuthorizationManager...");
  // The deployer's address is used as the authorizer (off-chain signer).
  // In production this would be a dedicated signing key.
  const initAuthTx = await authManager.initialize(deployer.address);
  await initAuthTx.wait();
  console.log(`      Authorizer set to: ${deployer.address}`);

  // ── Step 3: Deploy SecureVault ─────────────────────────────────────────────
  console.log("\n[3/4] Deploying SecureVault...");
  const SecureVault = await ethers.getContractFactory("SecureVault");
  const vault = await SecureVault.deploy();
  await vault.waitForDeployment();
  const vaultAddress = await vault.getAddress();
  console.log(`      SecureVault deployed at: ${vaultAddress}`);

  // ── Step 4: Initialize SecureVault ────────────────────────────────────────
  console.log("\n[4/4] Initializing SecureVault...");
  const initVaultTx = await vault.initialize(authManagerAddress);
  await initVaultTx.wait();
  console.log(`      AuthorizationManager linked: ${authManagerAddress}`);

  // ── Output summary ─────────────────────────────────────────────────────────
  const deploymentInfo = {
    network: network.name,
    chainId: network.chainId.toString(),
    deployer: deployer.address,
    authorizer: deployer.address,
    contracts: {
      AuthorizationManager: authManagerAddress,
      SecureVault: vaultAddress,
    },
    timestamp: new Date().toISOString(),
  };

  console.log("\n" + "=".repeat(60));
  console.log("  Deployment Complete");
  console.log("=".repeat(60));
  console.log(JSON.stringify(deploymentInfo, null, 2));
  console.log("=".repeat(60));

  // Write to file so docker-compose output is easily parseable
  const outputPath = path.join(__dirname, "..", "deployments.json");
  fs.writeFileSync(outputPath, JSON.stringify(deploymentInfo, null, 2));
  console.log(`\n  Deployment info written to: deployments.json`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("\nDeployment failed:", err);
    process.exit(1);
  });
