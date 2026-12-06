// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title VirviMilestoneEscrow
 * @notice Non-custodial milestone commission escrow for metaverse builds, wearables, emotes, and events.
 *
 * Security guarantees:
 * - Zero Virvi admin key, zero Virvi fee, zero upgradeability.
 * - Client locks funds upfront; releases milestone-by-milestone to `provider` via `releaseMilestone(idx)`.
 * - Provider can voluntarily refund remaining funds to `client` anytime via `refundRemaining()`.
 * - If disputed, ONLY the immutable named `arbiter` can split remaining funds strictly between `provider`
 *   and `client` — funds can NEVER be redirected to the arbiter or any third party.
 * - Dust-griefing immune: `resolveDispute()` requires `providerAmount + clientAmount <= escrowBalance()`
 *   and automatically routes any front-run dust remainder to `client` (or `provider` if clientAmount == 0).
 * - Push-failure safe: if either party cannot receive native/ERC-20 transfers during `resolveDispute()`,
 *   their share is parked in `claimable[party]` for withdrawal via `claimPending(to)`.
 * - Optional timeout safety valve: if `safetyValveAfter > 0` and undisputed past `safetyValveAfter`,
 *   `client` can reclaim remaining unreleased funds via `reclaimAfterTimeout()` (provider can raise a dispute
 *   prior to the deadline whenever an arbiter is configured).
 */
contract VirviMilestoneEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant PUSH_GAS_CAP = 50_000;

    address public immutable client;
    address public immutable provider;
    address public immutable arbiter; // address(0) for bilateral-only (no third-party arbiter)
    address public immutable token; // address(0) for native POL/ETH
    uint256 public immutable totalBudget;
    uint64 public immutable safetyValveAfter; // 0 = disabled; otherwise timeout after which client can reclaim if undisputed

    uint256[] public milestoneAmounts;
    bool[] public milestoneReleased;
    uint256 public totalReleased;
    uint256 public totalClaimable;
    mapping(address => uint256) public claimable;
    bool public disputed;
    bool public resolved;

    event EscrowFunded(address indexed from, uint256 amount);
    event MilestoneReleased(uint256 indexed index, address indexed provider, uint256 amount);
    event ProviderRefunded(address indexed client, uint256 amount);
    event TimeoutReclaimed(address indexed client, uint256 amount);
    event DisputeRaised(address indexed by);
    event DisputeResolved(address indexed arbiter, uint256 providerAmount, uint256 clientAmount);
    event PayoutDeferred(address indexed party, uint256 amount);
    event PendingClaimed(address indexed party, address indexed to, uint256 amount);
    event StrayRescued(address indexed strayToken, address indexed client, uint256 amount);

    error ZeroAddress();
    error InvalidParticipants();
    error InvalidMilestones();
    error Unauthorized();
    error AlreadyReleased();
    error InvalidMilestoneIndex();
    error InsufficientEscrowBalance();
    error EscrowDisputed();
    error EscrowNotDisputed();
    error NoArbiterConfigured();
    error AlreadyResolved();
    error NotResolved();
    error TimeoutNotConfigured();
    error TimeoutNotReached();
    error InvalidResolutionAmounts();
    error InvalidValue();
    error NothingToClaim();
    error NativeTransferFailed();
    error OnlySelf();

    constructor(
        address _client,
        address _provider,
        address _arbiter,
        address _token,
        uint256[] memory _milestoneAmounts,
        uint64 _safetyValveAfter
    ) payable {
        if (_client == address(0) || _provider == address(0)) revert ZeroAddress();
        if (_client == _provider || _arbiter == _client || _arbiter == _provider) revert InvalidParticipants();
        if (_milestoneAmounts.length == 0 || _milestoneAmounts.length > 20) revert InvalidMilestones();

        client = _client;
        provider = _provider;
        arbiter = _arbiter;
        token = _token;
        safetyValveAfter = _safetyValveAfter;

        uint256 sum = 0;
        for (uint256 i = 0; i < _milestoneAmounts.length; i++) {
            if (_milestoneAmounts[i] == 0) revert InvalidMilestones();
            milestoneAmounts.push(_milestoneAmounts[i]);
            milestoneReleased.push(false);
            sum += _milestoneAmounts[i];
        }
        totalBudget = sum;

        if (msg.value > 0) {
            if (_token != address(0)) revert InvalidValue();
            emit EscrowFunded(msg.sender, msg.value);
        }
    }

    receive() external payable {
        if (token != address(0) || msg.value == 0 || resolved || disputed) revert InvalidValue();
        emit EscrowFunded(msg.sender, msg.value);
    }

    function milestoneCount() external view returns (uint256) {
        return milestoneAmounts.length;
    }

    /** @notice Available escrow balance excluding deferred pull claims already assigned to parties. */
    function escrowBalance() public view returns (uint256) {
        if (resolved) return 0;
        uint256 raw = token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
        return raw > totalClaimable ? raw - totalClaimable : 0;
    }

    /** @notice Fund the escrow upfront (full or partial milestones). */
    function fund(uint256 amount) external payable nonReentrant {
        if (resolved) revert AlreadyResolved();
        if (disputed) revert EscrowDisputed();
        if (token == address(0)) {
            if (msg.value == 0 || msg.value != amount) revert InvalidValue();
            emit EscrowFunded(msg.sender, msg.value);
        } else {
            if (msg.value != 0 || amount == 0) revert InvalidValue();
            uint256 beforeBal = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
            if (received < 1) revert InvalidValue();
            emit EscrowFunded(msg.sender, received);
        }
    }

    /** @notice Client releases milestone `index` directly to `provider`. */
    function releaseMilestone(uint256 index) external nonReentrant {
        if (msg.sender != client) revert Unauthorized();
        if (disputed) revert EscrowDisputed();
        if (resolved) revert AlreadyResolved();
        if (index >= milestoneAmounts.length) revert InvalidMilestoneIndex();
        if (milestoneReleased[index]) revert AlreadyReleased();

        uint256 amt = milestoneAmounts[index];
        if (amt > escrowBalance()) revert InsufficientEscrowBalance();

        milestoneReleased[index] = true;
        totalReleased += amt;
        _payout(provider, amt);
        emit MilestoneReleased(index, provider, amt);
    }

    /** @notice Provider voluntarily refunds remaining escrow balance back to `client` (e.g. mutual cancellation). */
    function refundRemaining() external nonReentrant returns (uint256 amount) {
        if (msg.sender != provider) revert Unauthorized();
        if (resolved) revert AlreadyResolved();
        amount = escrowBalance();
        if (amount < 1) revert InsufficientEscrowBalance();
        resolved = true;
        disputed = false;
        _payout(client, amount);
        emit ProviderRefunded(client, amount);
    }

    /** @notice Client safety valve: reclaims remaining balance after `safetyValveAfter` if undisputed and unresolved. */
    function reclaimAfterTimeout() external nonReentrant returns (uint256 amount) {
        if (msg.sender != client) revert Unauthorized();
        if (resolved) revert AlreadyResolved();
        if (disputed) revert EscrowDisputed();
        if (safetyValveAfter == 0) revert TimeoutNotConfigured();
        if (block.timestamp < safetyValveAfter) revert TimeoutNotReached();
        amount = escrowBalance();
        if (amount < 1) revert InsufficientEscrowBalance();
        resolved = true;
        _payout(client, amount);
        emit TimeoutReclaimed(client, amount);
    }

    /** @notice Either client or provider can raise a dispute, freezing releases until `arbiter` resolves. */
    function raiseDispute() external {
        if (msg.sender != client && msg.sender != provider) revert Unauthorized();
        if (arbiter == address(0)) revert NoArbiterConfigured();
        if (resolved) revert AlreadyResolved();
        if (disputed) revert EscrowDisputed();
        disputed = true;
        emit DisputeRaised(msg.sender);
    }

    /**
     * @notice Arbiter resolves a dispute, splitting the remaining balance strictly between `provider` and `client`.
     *         Dust-griefing immune: if dust arrived before resolution, `providerAmount + clientAmount <= bal` succeeds
     *         and any tiny excess routes to `client` (or `provider` if `clientAmount == 0`).
     *         Push-failure safe: if a party rejects payout, their share is parked in `claimable[party]`.
     */
    // Guarded by `nonReentrant`; `resolved = true` is set before external calls and `escrowBalance()` short-circuits to 0 when resolved.
    // slither-disable-next-line reentrancy-no-eth
    function resolveDispute(uint256 providerAmount, uint256 clientAmount) external nonReentrant {
        if (msg.sender != arbiter || arbiter == address(0)) revert Unauthorized();
        if (!disputed) revert EscrowNotDisputed();
        if (resolved) revert AlreadyResolved();

        uint256 bal = escrowBalance();
        if (providerAmount > bal || clientAmount > bal - providerAmount) revert InvalidResolutionAmounts();
        uint256 sum = providerAmount + clientAmount;
        if (bal > 0 && sum == 0) revert InvalidResolutionAmounts();

        uint256 dust = bal - sum;
        uint256 finalProvider = providerAmount;
        uint256 finalClient = clientAmount;
        if (dust > 0) {
            if (clientAmount > 0 || providerAmount == 0) {
                finalClient += dust;
            } else {
                finalProvider += dust;
            }
        }

        resolved = true;
        disputed = false;
        if (finalProvider > 0) {
            totalReleased += finalProvider;
            if (!_tryPayout(provider, finalProvider)) {
                claimable[provider] += finalProvider;
                totalClaimable += finalProvider;
                emit PayoutDeferred(provider, finalProvider);
            }
        }
        if (finalClient > 0) {
            if (!_tryPayout(client, finalClient)) {
                claimable[client] += finalClient;
                totalClaimable += finalClient;
                emit PayoutDeferred(client, finalClient);
            }
        }
        emit DisputeResolved(arbiter, finalProvider, finalClient);
    }

    /** @notice Pulls deferred dispute payout to `to` (callable only by the owed party). */
    function claimPending(address to) external nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        amount = claimable[msg.sender];
        if (amount == 0) revert NothingToClaim();
        claimable[msg.sender] = 0;
        totalClaimable -= amount;
        _payout(to, amount);
        emit PendingClaimed(msg.sender, to, amount);
    }

    /** @notice Client-only recovery of stray tokens or post-resolution accidental transfers above reserved claims. */
    function rescuePostResolution(address strayToken) external nonReentrant returns (uint256 amount) {
        if (msg.sender != client) revert Unauthorized();
        if (!resolved && !_allMilestonesReleased()) revert NotResolved();
        if (strayToken == address(0)) {
            uint256 bal = address(this).balance;
            uint256 reserved = token == address(0) ? totalClaimable : 0;
            if (bal <= reserved) revert NothingToClaim();
            amount = bal - reserved;
            (bool ok,) = payable(client).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            uint256 bal = IERC20(strayToken).balanceOf(address(this));
            uint256 reserved = strayToken == token ? totalClaimable : 0;
            if (bal <= reserved) revert NothingToClaim();
            amount = bal - reserved;
            IERC20(strayToken).safeTransfer(client, amount);
        }
        emit StrayRescued(strayToken, client, amount);
    }

    function _guardedSafeTransfer(address to, uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        IERC20(token).safeTransfer(to, amount);
    }

    function _allMilestonesReleased() internal view returns (bool) {
        for (uint256 i = 0; i < milestoneReleased.length; i++) {
            if (!milestoneReleased[i]) return false;
        }
        return true;
    }

    function _tryPayout(address to, uint256 amount) internal returns (bool ok) {
        if (token == address(0)) {
            // Inline assembly call copies 0 returndata bytes (return-bomb immune); called only for immutable provider/client
            assembly {
                ok := call(PUSH_GAS_CAP, to, amount, 0, 0, 0, 0)
            }
            return ok;
        }
        try this._guardedSafeTransfer(to, amount) {
            return true;
        } catch {
            return false;
        }
    }

    function _payout(address to, uint256 amount) internal {
        if (token == address(0)) {
            // `to` is immutable provider/client, or msg.sender's own destination pulling zeroed `claimable[msg.sender]`
            // slither-disable-next-line arbitrary-send-eth
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
