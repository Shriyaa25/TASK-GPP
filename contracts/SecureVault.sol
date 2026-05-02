// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAuthorizationManager
 * @notice Interface used by SecureVault to call the AuthorizationManager.
 */
interface IAuthorizationManager {
    function verifyAuthorization(
        address vault,
        address recipient,
        uint256 amount,
        bytes32 nonce,
        bytes calldata signature
    ) external returns (bool);
}

/**
 * @title SecureVault
 * @notice Pooled fund vault that releases ETH only after the AuthorizationManager
 *         confirms a valid, unused withdrawal authorization.
 *
 * Security properties:
 *  - CEI pattern: all state updates happen before the external value transfer.
 *  - Single-initialization: `initialize` reverts on a second call.
 *  - Balance invariant: the contract's ETH balance can never go below zero;
 *    withdrawals that would exceed the current balance revert.
 *  - No cryptographic logic: all signature verification is delegated to the
 *    AuthorizationManager; the vault only acts on a boolean confirmation.
 *  - No reentrancy window after state update: `totalWithdrawn` is incremented
 *    before `call{value}` so even if the recipient is a malicious contract,
 *    re-entering `withdraw` with the same nonce will hit the "already consumed"
 *    check inside AuthorizationManager.
 */
contract SecureVault {
    // ─────────────────────────────────────────────────────────────────────────
    // State
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Reference to the authorization manager contract.
    IAuthorizationManager public authManager;

    /// @notice Whether `initialize` has already been called.
    bool private _initialized;

    /// @notice Cumulative amount deposited into this vault (informational).
    uint256 public totalDeposited;

    /// @notice Cumulative amount successfully withdrawn from this vault (informational).
    uint256 public totalWithdrawn;

    // ─────────────────────────────────────────────────────────────────────────
    // Events
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Emitted once when the contract is initialized.
    event Initialized(address indexed authManager);

    /**
     * @notice Emitted whenever native currency is deposited.
     * @param sender  The address that sent the funds.
     * @param amount  Amount of native currency deposited.
     * @param balance New total balance of the vault after this deposit.
     */
    event Deposited(address indexed sender, uint256 amount, uint256 balance);

    /**
     * @notice Emitted after a successful withdrawal.
     * @param recipient Address that received the funds.
     * @param amount    Amount of native currency transferred.
     * @param nonce     The nonce that was used in the authorization.
     * @param balance   Remaining balance of the vault after this withdrawal.
     */
    event Withdrawn(
        address indexed recipient,
        uint256 amount,
        bytes32 indexed nonce,
        uint256 balance
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Initialization
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice One-time initialization.  Must be called immediately after
     *         deployment and before the vault accepts deposits or withdrawals.
     * @param _authManager Address of the deployed AuthorizationManager.
     */
    function initialize(address _authManager) external {
        require(!_initialized, "SecureVault: already initialized");
        require(_authManager != address(0), "SecureVault: zero authManager");

        _initialized = true;
        authManager = IAuthorizationManager(_authManager);

        emit Initialized(_authManager);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Deposit
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Accepts native currency deposits from any address.
     *
     * Any ETH sent to this contract via a plain transfer or call with no
     * calldata is handled here.
     */
    receive() external payable {
        require(_initialized, "SecureVault: not initialized");
        require(msg.value > 0, "SecureVault: zero deposit");

        totalDeposited += msg.value;

        emit Deposited(msg.sender, msg.value, address(this).balance);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Withdrawal
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Withdraws `amount` of native currency to `recipient` if the
     *         provided authorization is valid and unused.
     *
     * Execution order (CEI):
     *  1. Pre-condition checks (balance, init).
     *  2. Call AuthorizationManager — this atomically marks the auth consumed.
     *  3. Update `totalWithdrawn` accounting.
     *  4. Transfer ETH to recipient.
     *  5. Emit event.
     *
     * @param recipient Target address to receive the funds.
     * @param amount    Exact amount of native currency to transfer.
     * @param nonce     Unique nonce embedded in the off-chain authorization.
     * @param signature EIP-712 signature produced by the authorized signer.
     */
    function withdraw(
        address payable recipient,
        uint256 amount,
        bytes32 nonce,
        bytes calldata signature
    ) external {
        require(_initialized, "SecureVault: not initialized");
        require(recipient != address(0), "SecureVault: zero recipient");
        require(amount > 0, "SecureVault: zero amount");
        require(address(this).balance >= amount, "SecureVault: insufficient balance");

        // ── 1. Verify authorization (marks it consumed inside authManager) ──
        bool authorized = authManager.verifyAuthorization(
            address(this),
            recipient,
            amount,
            nonce,
            signature
        );
        require(authorized, "SecureVault: authorization failed");

        // ── 2. Update internal accounting BEFORE value transfer (CEI) ──
        totalWithdrawn += amount;

        // ── 3. Transfer ETH ──
        (bool success, ) = recipient.call{value: amount}("");
        require(success, "SecureVault: transfer failed");

        emit Withdrawn(recipient, amount, nonce, address(this).balance);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // View helpers
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Returns the current ETH balance held by this vault.
     */
    function vaultBalance() external view returns (uint256) {
        return address(this).balance;
    }
}
