// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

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
 */
contract VirviMilestoneEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public immutable client;
    address public immutable provider;
    address public immutable arbiter; // address(0) for bilateral-only (no third-party arbiter)
    address public immutable token; // address(0) for native POL/ETH
    uint64 public immutable safetyValveAfter; // optional timeout after which client can reclaim if undisputed & unreleased? No — only if provider hasn't disputed and arbiter is address(0)? Keep strict: dispute + arbiter or mutual refund!

    uint256[] public milestoneAmounts;
    bool[] public milestoneReleased;
    uint256 public totalBudget;
    uint256 public totalReleased;
    bool public disputed;
    bool public resolved;

    event EscrowFunded(address indexed from, uint256 amount);
    event MilestoneReleased(uint256 indexed index, address indexed provider, uint256 amount);
    event ProviderRefunded(address indexed client, uint256 amount);
    event DisputeRaised(address indexed by);
    event DisputeResolved(address indexed arbiter, uint256 providerAmount, uint256 clientAmount);

    error ZeroAddress();
    error InvalidMilestones();
    error Unauthorized();
    error AlreadyReleased();
    error InvalidMilestoneIndex();
    error InsufficientEscrowBalance();
    error EscrowDisputed();
    error EscrowNotDisputed();
    error NoArbiterConfigured();
    error AlreadyResolved();
    error InvalidResolutionAmounts();
    error InvalidValue();
    error NativeTransferFailed();

    constructor(
        address _client,
        address _provider,
        address _arbiter,
        address _token,
        uint256[] memory _milestoneAmounts,
        uint64 _safetyValveAfter
    ) payable {
        if (_client == address(0) || _provider == address(0)) revert ZeroAddress();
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
        if (token != address(0) || msg.value == 0) revert InvalidValue();
        emit EscrowFunded(msg.sender, msg.value);
    }

    function milestoneCount() external view returns (uint256) {
        return milestoneAmounts.length;
    }

    function escrowBalance() public view returns (uint256) {
        return token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
    }

    /** @notice Fund the escrow upfront (full or partial milestones). */
    function fund(uint256 amount) external payable nonReentrant {
        if (resolved) revert AlreadyResolved();
        if (token == address(0)) {
            if (msg.value == 0 || msg.value != amount) revert InvalidValue();
            emit EscrowFunded(msg.sender, msg.value);
        } else {
            if (msg.value != 0 || amount == 0) revert InvalidValue();
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            emit EscrowFunded(msg.sender, amount);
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
        if (amount == 0) revert InsufficientEscrowBalance();
        resolved = true;
        _payout(client, amount);
        emit ProviderRefunded(client, amount);
    }

    /** @notice Either client or provider can raise a dispute, freezing releases until `arbiter` resolves. */
    function raiseDispute() external {
        if (msg.sender != client && msg.sender != provider) revert Unauthorized();
        if (arbiter == address(0)) revert NoArbiterConfigured();
        if (resolved) revert AlreadyResolved();
        disputed = true;
        emit DisputeRaised(msg.sender);
    }

    /** @notice Arbiter resolves a dispute, splitting the full remaining balance strictly between `provider` and `client`. */
    function resolveDispute(uint256 providerAmount, uint256 clientAmount) external nonReentrant {
        if (msg.sender != arbiter || arbiter == address(0)) revert Unauthorized();
        if (!disputed) revert EscrowNotDisputed();
        if (resolved) revert AlreadyResolved();

        uint256 bal = escrowBalance();
        if (providerAmount + clientAmount != bal) revert InvalidResolutionAmounts();

        resolved = true;
        disputed = false;
        if (providerAmount > 0) {
            totalReleased += providerAmount;
            _payout(provider, providerAmount);
        }
        if (clientAmount > 0) {
            _payout(client, clientAmount);
        }
        emit DisputeResolved(arbiter, providerAmount, clientAmount);
    }

    function _payout(address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
