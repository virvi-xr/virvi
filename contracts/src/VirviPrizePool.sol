// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title VirviPrizePool
 * @notice Verifiable, pre-funded on-chain Event Prize Pool for tournaments, contests, and metaverse events.
 *
 * Security guarantees:
 * - Zero Virvi admin key, zero Virvi fee, zero upgradeability.
 * - Anti-rug lock: neither the organizer nor the funder can withdraw/refund prize funds before `refundAfter`.
 * - Attendees can verify live prize funds directly on Polygonscan / BaseScan before competing.
 * - Organizer distributes prizes directly to winners in one transaction via `awardWinners()`.
 */
contract VirviPrizePool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public immutable organizer;
    address public immutable funder;
    address public immutable token; // address(0) for native POL/ETH
    uint64 public immutable refundAfter;
    bytes32 public immutable eventRef;

    uint256 public totalAwarded;
    bool public refunded;

    event PrizeFunded(address indexed from, uint256 amount);
    event WinnersAwarded(address[] winners, uint256[] amounts, uint256 totalAmount);
    event UnclaimedRefunded(address indexed funder, uint256 amount);

    error ZeroAddress();
    error InvalidRefundTime();
    error Unauthorized();
    error EmptyWinners();
    error LengthMismatch();
    error InsufficientPrizeBalance();
    error RefundLockedUntilDeadline();
    error NothingToRefund();
    error InvalidValue();
    error NativeTransferFailed();

    constructor(
        address _organizer,
        address _funder,
        address _token,
        uint64 _refundAfter,
        bytes32 _eventRef
    ) payable {
        if (_organizer == address(0) || _funder == address(0)) revert ZeroAddress();
        if (_refundAfter <= block.timestamp) revert InvalidRefundTime();

        organizer = _organizer;
        funder = _funder;
        token = _token;
        refundAfter = _refundAfter;
        eventRef = _eventRef;

        if (msg.value > 0) {
            if (_token != address(0)) revert InvalidValue();
            emit PrizeFunded(msg.sender, msg.value);
        }
    }

    receive() external payable {
        if (token != address(0) || msg.value == 0) revert InvalidValue();
        emit PrizeFunded(msg.sender, msg.value);
    }

    /** @notice Live remaining prize balance currently locked in this vault. */
    function prizeBalance() public view returns (uint256) {
        return token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
    }

    /** @notice Deposit prize tokens into the pool (anyone — host or co-sponsors — can top up). */
    function fund(uint256 amount) external payable nonReentrant {
        if (token == address(0)) {
            if (msg.value == 0 || msg.value != amount) revert InvalidValue();
            emit PrizeFunded(msg.sender, msg.value);
        } else {
            if (msg.value != 0 || amount == 0) revert InvalidValue();
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            emit PrizeFunded(msg.sender, amount);
        }
    }

    /** @notice Organizer-only payout: transfers prizes straight to winners in a single transaction. */
    function awardWinners(
        address[] calldata winners,
        uint256[] calldata amounts
    ) external nonReentrant {
        if (msg.sender != organizer) revert Unauthorized();
        uint256 len = winners.length;
        if (len == 0) revert EmptyWinners();
        if (len != amounts.length) revert LengthMismatch();

        uint256 sum = 0;
        for (uint256 i = 0; i < len; i++) {
            if (winners[i] == address(0)) revert ZeroAddress();
            sum += amounts[i];
        }
        if (sum == 0 || sum > prizeBalance()) revert InsufficientPrizeBalance();

        totalAwarded += sum;
        for (uint256 i = 0; i < len; i++) {
            if (amounts[i] > 0) {
                _payout(winners[i], amounts[i]);
            }
        }
        emit WinnersAwarded(winners, amounts, sum);
    }

    /** @notice Safety valve: only AFTER `refundAfter`, `funder` can reclaim unallocated prize funds. */
    function refundUnclaimed() external nonReentrant returns (uint256 amount) {
        if (msg.sender != funder) revert Unauthorized();
        if (block.timestamp < refundAfter) revert RefundLockedUntilDeadline();
        amount = prizeBalance();
        if (amount == 0) revert NothingToRefund();
        refunded = true;
        _payout(funder, amount);
        emit UnclaimedRefunded(funder, amount);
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
