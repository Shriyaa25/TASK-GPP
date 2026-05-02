/**
 * system.spec.js
 *
 * End-to-end test suite for the SecureVault + AuthorizationManager system.
 *
 * Test coverage:
 *  ✓ Initialization
 *    - AuthorizationManager initializes exactly once
 *    - SecureVault initializes exactly once
 *  ✓ Deposits
 *    - Any address can deposit ETH
 *    - Zero-value deposits revert
 *    - Deposit event is emitted
 *    - Vault balance tracks deposits correctly
 *  ✓ Withdrawals (happy path)
 *    - Withdrawal with valid EIP-712 sig succeeds
 *    - Correct amount received by recipient
 *    - Withdrawn event emitted
 *    - totalWithdrawn updated
 *  ✓ Authorization enforcement
 *    - Replay attack: same nonce reused → reverts
 *    - Invalid signature → reverts
 *    - Wrong amount → reverts
 *    - Wrong recipient → reverts
 *    - Insufficient balance → reverts
 *  ✓ Vault binding
 *    - Signature for a different vault address → reverts
 *  ✓ State invariants
 *    - Vault balance never goes below zero
 *    - totalWithdrawn never exceeds totalDeposited (net flow)
 */

const { expect } = require("chai");
const { ethers } = require("hardhat");

// ─────────────────────────────────────────────────────────────────────────────
// Helper: build and sign an EIP-712 WithdrawalAuthorization
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Signs a withdrawal authorization using the EIP-712 typed-data format that
 * matches what AuthorizationManager expects.
 *
 * @param {Object} signer      ethers.js Signer (the authorizer)
 * @param {string} authManagerAddress  Address of the AuthorizationManager
 * @param {string} vaultAddress        Address of the SecureVault
 * @param {string} recipient           Recipient address
 * @param {bigint} amount              Amount in wei
 * @param {string} nonce               bytes32 nonce (hex string)
 * @param {bigint} chainId             Network chain ID
 * @returns {Promise<string>}          Hex-encoded 65-byte signature
 */
async function signWithdrawalAuthorization(
  signer,
  authManagerAddress,
  vaultAddress,
  recipient,
  amount,
  nonce,
  chainId
) {
  const domain = {
    name: "AuthorizationManager",
    version: "1",
    chainId: chainId,
    verifyingContract: authManagerAddress,
  };

  const types = {
    WithdrawalAuthorization: [
      { name: "vault", type: "address" },
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  };

  const value = {
    vault: vaultAddress,
    recipient: recipient,
    amount: amount,
    nonce: nonce,
  };

  return signer.signTypedData(domain, types, value);
}

/**
 * Generates a random bytes32 nonce for each authorization.
 */
function randomNonce() {
  return ethers.hexlify(ethers.randomBytes(32));
}

// ─────────────────────────────────────────────────────────────────────────────
// Test suite
// ─────────────────────────────────────────────────────────────────────────────

describe("SecureVault System", function () {
  let authManager;
  let vault;
  let authorizer; // the privileged off-chain signer
  let depositor;
  let recipient;
  let attacker;
  let chainId;
  let authManagerAddress;
  let vaultAddress;

  before(async function () {
    [authorizer, depositor, recipient, attacker] = await ethers.getSigners();
    const network = await ethers.provider.getNetwork();
    chainId = network.chainId;
  });

  beforeEach(async function () {
    // Deploy fresh contracts before each test
    const AuthorizationManager = await ethers.getContractFactory(
      "AuthorizationManager"
    );
    authManager = await AuthorizationManager.deploy();
    await authManager.waitForDeployment();
    authManagerAddress = await authManager.getAddress();

    const SecureVault = await ethers.getContractFactory("SecureVault");
    vault = await SecureVault.deploy();
    await vault.waitForDeployment();
    vaultAddress = await vault.getAddress();

    // Initialize both contracts
    await authManager.initialize(authorizer.address);
    await vault.initialize(authManagerAddress);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Initialization
  // ───────────────────────────────────────────────────────────────────────────

  describe("Initialization", function () {
    it("should store the authorizer correctly", async function () {
      expect(await authManager.authorizer()).to.equal(authorizer.address);
    });

    it("should store the authManager address in vault", async function () {
      expect(await vault.authManager()).to.equal(authManagerAddress);
    });

    it("should revert if AuthorizationManager is initialized twice", async function () {
      await expect(
        authManager.initialize(authorizer.address)
      ).to.be.revertedWith("AuthorizationManager: already initialized");
    });

    it("should revert if SecureVault is initialized twice", async function () {
      await expect(
        vault.initialize(authManagerAddress)
      ).to.be.revertedWith("SecureVault: already initialized");
    });

    it("should revert if AuthorizationManager initialized with zero address", async function () {
      const AM = await ethers.getContractFactory("AuthorizationManager");
      const fresh = await AM.deploy();
      await fresh.waitForDeployment();
      await expect(
        fresh.initialize(ethers.ZeroAddress)
      ).to.be.revertedWith("AuthorizationManager: zero authorizer");
    });

    it("should revert if SecureVault initialized with zero authManager", async function () {
      const SV = await ethers.getContractFactory("SecureVault");
      const fresh = await SV.deploy();
      await fresh.waitForDeployment();
      await expect(
        fresh.initialize(ethers.ZeroAddress)
      ).to.be.revertedWith("SecureVault: zero authManager");
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Deposits
  // ───────────────────────────────────────────────────────────────────────────

  describe("Deposits", function () {
    it("should accept ETH deposits from any address", async function () {
      const amount = ethers.parseEther("1.0");
      await depositor.sendTransaction({ to: vaultAddress, value: amount });
      expect(await vault.vaultBalance()).to.equal(amount);
    });

    it("should emit Deposited event with correct parameters", async function () {
      const amount = ethers.parseEther("2.5");
      await expect(
        depositor.sendTransaction({ to: vaultAddress, value: amount })
      )
        .to.emit(vault, "Deposited")
        .withArgs(depositor.address, amount, amount);
    });

    it("should accumulate totalDeposited across multiple deposits", async function () {
      const a1 = ethers.parseEther("1.0");
      const a2 = ethers.parseEther("0.5");
      await depositor.sendTransaction({ to: vaultAddress, value: a1 });
      await depositor.sendTransaction({ to: vaultAddress, value: a2 });
      expect(await vault.totalDeposited()).to.equal(a1 + a2);
    });

    it("should allow multiple different addresses to deposit", async function () {
      await depositor.sendTransaction({
        to: vaultAddress,
        value: ethers.parseEther("1.0"),
      });
      await attacker.sendTransaction({
        to: vaultAddress,
        value: ethers.parseEther("0.3"),
      });
      expect(await vault.vaultBalance()).to.equal(ethers.parseEther("1.3"));
    });

    it("should revert zero-value deposits", async function () {
      await expect(
        depositor.sendTransaction({ to: vaultAddress, value: 0 })
      ).to.be.revertedWith("SecureVault: zero deposit");
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Withdrawals — happy path
  // ───────────────────────────────────────────────────────────────────────────

  describe("Withdrawals — valid authorization", function () {
    beforeEach(async function () {
      // Pre-fund the vault
      await depositor.sendTransaction({
        to: vaultAddress,
        value: ethers.parseEther("10.0"),
      });
    });

    it("should transfer the correct amount to recipient", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      const before = await ethers.provider.getBalance(recipient.address);
      await vault.withdraw(recipient.address, amount, nonce, sig);
      const after = await ethers.provider.getBalance(recipient.address);

      expect(after - before).to.equal(amount);
    });

    it("should emit Withdrawn event with correct parameters", async function () {
      const amount = ethers.parseEther("0.5");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      await expect(vault.withdraw(recipient.address, amount, nonce, sig))
        .to.emit(vault, "Withdrawn")
        .withArgs(
          recipient.address,
          amount,
          nonce,
          ethers.parseEther("10.0") - amount
        );
    });

    it("should reduce vault balance by the withdrawn amount", async function () {
      const amount = ethers.parseEther("2.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      await vault.withdraw(recipient.address, amount, nonce, sig);
      expect(await vault.vaultBalance()).to.equal(
        ethers.parseEther("10.0") - amount
      );
    });

    it("should update totalWithdrawn after withdrawal", async function () {
      const amount = ethers.parseEther("1.5");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      await vault.withdraw(recipient.address, amount, nonce, sig);
      expect(await vault.totalWithdrawn()).to.equal(amount);
    });

    it("should support multiple independent withdrawals with different nonces", async function () {
      for (let i = 0; i < 3; i++) {
        const amount = ethers.parseEther("1.0");
        const nonce = randomNonce();
        const sig = await signWithdrawalAuthorization(
          authorizer,
          authManagerAddress,
          vaultAddress,
          recipient.address,
          amount,
          nonce,
          chainId
        );
        await vault.withdraw(recipient.address, amount, nonce, sig);
      }
      expect(await vault.totalWithdrawn()).to.equal(ethers.parseEther("3.0"));
    });

    it("should emit AuthorizationConsumed event in authManager", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      const authId = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["address", "address", "uint256", "bytes32"],
          [vaultAddress, recipient.address, amount, nonce]
        )
      );

      await expect(vault.withdraw(recipient.address, amount, nonce, sig))
        .to.emit(authManager, "AuthorizationConsumed")
        .withArgs(authId, vaultAddress, recipient.address, amount);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Withdrawals — replay / invalid cases
  // ───────────────────────────────────────────────────────────────────────────

  describe("Withdrawals — invalid / replay attacks", function () {
    beforeEach(async function () {
      await depositor.sendTransaction({
        to: vaultAddress,
        value: ethers.parseEther("10.0"),
      });
    });

    it("should REVERT on replay attack (same nonce used twice)", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      // First use succeeds
      await vault.withdraw(recipient.address, amount, nonce, sig);

      // Second use with the SAME nonce must fail
      await expect(
        vault.withdraw(recipient.address, amount, nonce, sig)
      ).to.be.revertedWith("AuthorizationManager: already consumed");
    });

    it("should REVERT when authorization is consumed (isConsumed returns true)", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      await vault.withdraw(recipient.address, amount, nonce, sig);

      expect(
        await authManager.isConsumed(vaultAddress, recipient.address, amount, nonce)
      ).to.be.true;
    });

    it("should REVERT with invalid signature (wrong signer)", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      // attacker signs instead of authorizer
      const sig = await signWithdrawalAuthorization(
        attacker,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      await expect(
        vault.withdraw(recipient.address, amount, nonce, sig)
      ).to.be.revertedWith("AuthorizationManager: invalid signature");
    });

    it("should REVERT when amount in call differs from signed amount", async function () {
      const signedAmount = ethers.parseEther("1.0");
      const callAmount = ethers.parseEther("2.0"); // different!
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        signedAmount,
        nonce,
        chainId
      );

      await expect(
        vault.withdraw(recipient.address, callAmount, nonce, sig)
      ).to.be.revertedWith("AuthorizationManager: invalid signature");
    });

    it("should REVERT when recipient in call differs from signed recipient", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address, // signed for recipient
        amount,
        nonce,
        chainId
      );

      await expect(
        vault.withdraw(attacker.address, amount, nonce, sig) // but calling with attacker
      ).to.be.revertedWith("AuthorizationManager: invalid signature");
    });

    it("should REVERT when vault has insufficient balance", async function () {
      const amount = ethers.parseEther("100.0"); // way more than deposited
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );

      await expect(
        vault.withdraw(recipient.address, amount, nonce, sig)
      ).to.be.revertedWith("SecureVault: insufficient balance");
    });

    it("should REVERT on zero amount withdrawal", async function () {
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        0n,
        nonce,
        chainId
      );

      await expect(
        vault.withdraw(recipient.address, 0n, nonce, sig)
      ).to.be.revertedWith("SecureVault: zero amount");
    });

    it("should REVERT on zero recipient address", async function () {
      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        ethers.ZeroAddress,
        amount,
        nonce,
        chainId
      );

      await expect(
        vault.withdraw(ethers.ZeroAddress, amount, nonce, sig)
      ).to.be.revertedWith("SecureVault: zero recipient");
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Vault binding test
  // ───────────────────────────────────────────────────────────────────────────

  describe("Vault binding", function () {
    it("should REVERT when sig is for a different vault address", async function () {
      // Deploy a second vault
      const SecureVault = await ethers.getContractFactory("SecureVault");
      const vault2 = await SecureVault.deploy();
      await vault2.waitForDeployment();
      await vault2.initialize(authManagerAddress);
      const vault2Address = await vault2.getAddress();

      // Fund vault2
      await depositor.sendTransaction({
        to: vault2Address,
        value: ethers.parseEther("5.0"),
      });

      const amount = ethers.parseEther("1.0");
      const nonce = randomNonce();

      // Sign for vault2
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vault2Address, // bound to vault2
        recipient.address,
        amount,
        nonce,
        chainId
      );

      // But call through vault (address mismatch → sig invalid)
      await depositor.sendTransaction({
        to: vaultAddress,
        value: ethers.parseEther("5.0"),
      });

      // The vault-mismatch guard only fires when msg.sender != vault parameter.
      // Here msg.sender IS vault (correct), but the sig was built for vault2,
      // so ecrecover returns a non-authorizer address → "invalid signature".
      await expect(
        vault.withdraw(recipient.address, amount, nonce, sig)
      ).to.be.revertedWith("AuthorizationManager: invalid signature");
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // State invariants
  // ───────────────────────────────────────────────────────────────────────────

  describe("State invariants", function () {
    it("vault balance should never go negative (bigint floor check)", async function () {
      const deposit = ethers.parseEther("3.0");
      await depositor.sendTransaction({ to: vaultAddress, value: deposit });

      const amount = ethers.parseEther("1.0");
      for (let i = 0; i < 3; i++) {
        const nonce = randomNonce();
        const sig = await signWithdrawalAuthorization(
          authorizer,
          authManagerAddress,
          vaultAddress,
          recipient.address,
          amount,
          nonce,
          chainId
        );
        await vault.withdraw(recipient.address, amount, nonce, sig);
      }

      const balance = await vault.vaultBalance();
      expect(balance).to.be.gte(0n);
      expect(balance).to.equal(0n);
    });

    it("totalWithdrawn should never exceed totalDeposited", async function () {
      const deposit = ethers.parseEther("5.0");
      await depositor.sendTransaction({ to: vaultAddress, value: deposit });

      const amount = ethers.parseEther("2.0");
      const nonce = randomNonce();
      const sig = await signWithdrawalAuthorization(
        authorizer,
        authManagerAddress,
        vaultAddress,
        recipient.address,
        amount,
        nonce,
        chainId
      );
      await vault.withdraw(recipient.address, amount, nonce, sig);

      const totalDeposited = await vault.totalDeposited();
      const totalWithdrawn = await vault.totalWithdrawn();
      expect(totalWithdrawn).to.be.lte(totalDeposited);
    });
  });
});
