// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title VirviProofWelcomeDrop
 * @notice Pre-funded ERC-20 welcome drop for early verified Virvi Proof users (LIV-294).
 *
 * Security guarantees:
 * - Non-upgradeable, zero Virvi fee, immutable `token`, `amountPerClaim`, `maxClaims`, and `owner`.
 * - Anyone may submit a claim transaction (in practice Virvi's Polygon gas tank pays gas),
 *   and tokens are always transferred directly to `wallet`.
 * - Each claim requires a valid EIP-712 signature from `signer` over
 *   `Claim(address wallet, bytes32 accountRef, uint256 deadline)` bound to this contract and chain ID.
 * - Even if `signer` were compromised, it can pay at most `amountPerClaim` per unique wallet and
 *   unique `accountRef`, up to `maxClaims` total — it cannot sweep the contract or alter parameters.
 * - `owner` can pause/unpause, rotate `signer`, withdraw remaining drop tokens, and recover stray tokens.
 */
contract VirviProofWelcomeDrop is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(address wallet,bytes32 accountRef,uint256 deadline)");

    address public immutable token;
    uint256 public immutable amountPerClaim;
    uint256 public immutable maxClaims;
    address public immutable owner;

    address public signer;
    bool public paused;
    uint256 public claimsPaid;

    mapping(address => bool) public walletClaimed;
    mapping(bytes32 => bool) public accountClaimed;

    event Claimed(address indexed wallet, bytes32 indexed accountRef);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event SignerUpdated(address indexed previousSigner, address indexed newSigner);
    event Withdrawn(address indexed to, uint256 amount);
    event StrayTokenRecovered(address indexed strayToken, address indexed to, uint256 amount);

    error ZeroAddress();
    error InvalidAmount();
    error InvalidMaxClaims();
    error InvalidAccountRef();
    error Unauthorized();
    error ContractPaused();
    error ContractNotPaused();
    error SignatureExpired();
    error WalletAlreadyClaimed();
    error AccountAlreadyClaimed();
    error DropExhausted();
    error InvalidSignature();
    error CannotRecoverDropToken();
    error NothingToRecover();
    error NativeTransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(
        address _owner,
        address _token,
        address _signer,
        uint256 _amountPerClaim,
        uint256 _maxClaims
    ) EIP712("VirviProofWelcomeDrop", "1") {
        if (_owner == address(0) || _token == address(0) || _signer == address(0)) {
            revert ZeroAddress();
        }
        if (_amountPerClaim == 0) revert InvalidAmount();
        if (_maxClaims == 0) revert InvalidMaxClaims();

        owner = _owner;
        token = _token;
        signer = _signer;
        amountPerClaim = _amountPerClaim;
        maxClaims = _maxClaims;
    }

    /** @notice Number of claim slots still available out of `maxClaims`. */
    function claimsLeft() external view returns (uint256) {
        return maxClaims - claimsPaid;
    }

    /** @notice EIP-712 domain separator for this contract and chain. */
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /** @notice EIP-712 digest signed by `signer` for a given claim authorization. */
    function claimDigest(address wallet, bytes32 accountRef, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(CLAIM_TYPEHASH, wallet, accountRef, deadline));
        return _hashTypedDataV4(structHash);
    }

    /**
     * @notice Executes an authorized welcome-drop payout to `wallet`.
     * @dev Callable by anyone (e.g. Virvi's gas tank wallet); tokens always transfer to `wallet`.
     */
    function claim(
        address wallet,
        bytes32 accountRef,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant {
        if (paused) revert ContractPaused();
        if (wallet == address(0)) revert ZeroAddress();
        if (accountRef == bytes32(0)) revert InvalidAccountRef();
        // slither-disable-next-line timestamp
        if (block.timestamp > deadline) revert SignatureExpired();
        if (walletClaimed[wallet]) revert WalletAlreadyClaimed();
        if (accountClaimed[accountRef]) revert AccountAlreadyClaimed();
        if (claimsPaid >= maxClaims) revert DropExhausted();

        bytes32 digest = claimDigest(wallet, accountRef, deadline);
        address recovered = ECDSA.recover(digest, signature);
        if (recovered != signer) revert InvalidSignature();

        walletClaimed[wallet] = true;
        accountClaimed[accountRef] = true;
        claimsPaid += 1;

        IERC20(token).safeTransfer(wallet, amountPerClaim);
        emit Claimed(wallet, accountRef);
    }

    /** @notice Owner pauses new claims. */
    function pause() external onlyOwner {
        if (paused) revert ContractPaused();
        paused = true;
        emit Paused(msg.sender);
    }

    /** @notice Owner unpauses claims. */
    function unpause() external onlyOwner {
        if (!paused) revert ContractNotPaused();
        paused = false;
        emit Unpaused(msg.sender);
    }

    /** @notice Owner rotates the server EIP-712 signer address. */
    function setSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert ZeroAddress();
        address prev = signer;
        signer = newSigner;
        emit SignerUpdated(prev, newSigner);
    }

    /** @notice Owner withdraws remaining drop tokens to `to` at any time. */
    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidAmount();
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    /** @notice Owner recovers accidentally sent native POL (`strayToken == address(0)`) or non-drop ERC-20 tokens. */
    function recoverStrayToken(address strayToken, address to)
        external
        onlyOwner
        nonReentrant
        returns (uint256 amount)
    {
        if (to == address(0)) revert ZeroAddress();
        if (strayToken == token) revert CannotRecoverDropToken();

        if (strayToken == address(0)) {
            amount = address(this).balance;
            if (amount < 1) revert NothingToRecover();
            // `to` is explicitly supplied by immutable `owner`
            // slither-disable-next-line arbitrary-send-eth,low-level-calls
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            amount = IERC20(strayToken).balanceOf(address(this));
            if (amount < 1) revert NothingToRecover();
            IERC20(strayToken).safeTransfer(to, amount);
        }
        emit StrayTokenRecovered(strayToken, to, amount);
    }
}
