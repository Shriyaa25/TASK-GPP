// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title AuthorizationManager
 * @notice Validates and tracks withdrawal permissions for the SecureVault system.
 *
 * Authorization flow:
 *  1. An off-chain authorized signer constructs and signs an EIP-712 typed-data
 *     message containing the vault address, chain ID, recipient, amount, and a
 *     unique nonce.
 *  2. The SecureVault calls `verifyAuthorization` before releasing funds.
 *  3. This contract recovers the signer from the provided signature, checks it
 *     matches the stored `authorizer`, and atomically marks the authorization as
 *     consumed so it can never be replayed.
 *
 * Security properties:
 *  - Single-initialization: `initialize` reverts on a second call.
 *  - Replay protection: each (vault, recipient, amount, nonce) tuple can be
 *    authorized exactly once.
 *  - Chain binding: the EIP-712 domain separator includes `block.chainid`, so
 *    signatures are invalid on other networks.
 *  - Vault binding: the vault address is encoded in the message, so a signature
 *    issued for Vault A cannot be used against Vault B.
 */
contract AuthorizationManager {
    // ─────────────────────────────────────────────────────────────────────────
    // State
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Address whose signatures are accepted as valid authorizations.
    address public authorizer;

    /// @notice Whether `initialize` has already been called.
    bool private _initialized;

    /// @notice Tracks whether an authorization identifier has been consumed.
    mapping(bytes32 => bool) public consumed;

    // ─────────────────────────────────────────────────────────────────────────
    // EIP-712 constants
    // ─────────────────────────────────────────────────────────────────────────

    bytes32 private constant DOMAIN_TYPE_HASH =
        keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
        );

    bytes32 private constant WITHDRAWAL_TYPE_HASH =
        keccak256(
            "WithdrawalAuthorization(address vault,address recipient,uint256 amount,bytes32 nonce)"
        );

    // ─────────────────────────────────────────────────────────────────────────
    // Events
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Emitted once when the contract is initialized.
    event Initialized(address indexed authorizer);

    /**
     * @notice Emitted when an authorization is successfully consumed.
     * @param authId  Unique identifier of the consumed authorization.
     * @param vault   Vault contract the authorization was bound to.
     * @param recipient Address that will receive the funds.
     * @param amount  Amount of native currency authorized for withdrawal.
     */
    event AuthorizationConsumed(
        bytes32 indexed authId,
        address indexed vault,
        address indexed recipient,
        uint256 amount
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Initialization
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice One-time initialization.  Must be called before any authorization
     *         can be verified.
     * @param _authorizer The off-chain signer whose signatures will be accepted.
     */
    function initialize(address _authorizer) external {
        require(!_initialized, "AuthorizationManager: already initialized");
        require(_authorizer != address(0), "AuthorizationManager: zero authorizer");

        _initialized = true;
        authorizer = _authorizer;

        emit Initialized(_authorizer);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Core verification
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Verifies a withdrawal authorization and marks it as consumed.
     *
     * This function MUST be called only by the vault that is encoded in the
     * signature.  The vault address used to build the EIP-712 message is
     * `msg.sender`; if a different vault (or any other contract) calls this
     * function, the recovered signer will not match `authorizer` and the call
     * will revert.
     *
     * @param vault     The vault contract address encoded in the authorization.
     *                  Must equal `msg.sender` for the signature to be valid.
     * @param recipient Target address for the withdrawal.
     * @param amount    Exact amount of native currency to be withdrawn.
     * @param nonce     Unique value ensuring this authorization can only be used
     *                  once (e.g. a random bytes32 generated off-chain).
     * @param signature The ECDSA signature over the EIP-712 message.
     * @return          `true` if the authorization is valid and has been consumed.
     *                  The call reverts rather than returning `false` on failure.
     */
    function verifyAuthorization(
        address vault,
        address recipient,
        uint256 amount,
        bytes32 nonce,
        bytes calldata signature
    ) external returns (bool) {
        require(_initialized, "AuthorizationManager: not initialized");
        require(vault == msg.sender, "AuthorizationManager: vault mismatch");
        require(recipient != address(0), "AuthorizationManager: zero recipient");
        require(amount > 0, "AuthorizationManager: zero amount");

        // Build the EIP-712 typed-data hash
        bytes32 domainSep = _buildDomainSeparator();
        bytes32 structHash = keccak256(
            abi.encode(WITHDRAWAL_TYPE_HASH, vault, recipient, amount, nonce)
        );
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", domainSep, structHash)
        );

        // Derive the unique authorization identifier
        bytes32 authId = keccak256(abi.encode(vault, recipient, amount, nonce));

        // Replay protection check
        require(!consumed[authId], "AuthorizationManager: already consumed");

        // Recover and validate signer
        address signer = _recover(digest, signature);
        require(signer == authorizer, "AuthorizationManager: invalid signature");

        // Mark as consumed BEFORE any external effects
        consumed[authId] = true;

        emit AuthorizationConsumed(authId, vault, recipient, amount);

        return true;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // View helpers
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Returns whether an authorization has already been consumed.
     * @param vault     Vault address used when the authorization was created.
     * @param recipient Recipient address used when the authorization was created.
     * @param amount    Amount used when the authorization was created.
     * @param nonce     Nonce used when the authorization was created.
     */
    function isConsumed(
        address vault,
        address recipient,
        uint256 amount,
        bytes32 nonce
    ) external view returns (bool) {
        bytes32 authId = keccak256(abi.encode(vault, recipient, amount, nonce));
        return consumed[authId];
    }

    /**
     * @notice Returns the EIP-712 domain separator for this deployment.
     *         Useful for off-chain signing utilities.
     */
    function domainSeparator() external view returns (bytes32) {
        return _buildDomainSeparator();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Internal helpers
    // ─────────────────────────────────────────────────────────────────────────

    function _buildDomainSeparator() internal view returns (bytes32) {
        return
            keccak256(
                abi.encode(
                    DOMAIN_TYPE_HASH,
                    keccak256(bytes("AuthorizationManager")),
                    keccak256(bytes("1")),
                    block.chainid,
                    address(this)
                )
            );
    }

    /**
     * @dev Recovers the signer from an EIP-712 digest and a compact/standard
     *      65-byte ECDSA signature.
     */
    function _recover(
        bytes32 digest,
        bytes calldata sig
    ) internal pure returns (address) {
        require(sig.length == 65, "AuthorizationManager: invalid signature length");

        bytes32 r;
        bytes32 s;
        uint8 v;

        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }

        // Normalize v to 27/28
        if (v < 27) {
            v += 27;
        }

        require(v == 27 || v == 28, "AuthorizationManager: invalid v");

        address recovered = ecrecover(digest, v, r, s);
        require(recovered != address(0), "AuthorizationManager: ecrecover failed");

        return recovered;
    }
}
