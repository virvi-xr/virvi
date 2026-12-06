// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title VirviPrizePool
 * @notice Verifiable, pre-funded on-chain Event Prize Pool for tournaments, contests, and metaverse events.
 *
 * Security guarantees:
 * - Zero Virvi admin key, zero Virvi fee, zero upgradeability.
 * - Funder refund lock: `funder` cannot reclaim unallocated prize funds via `refundUnclaimed()` before `refundAfter`.
 *   Note: `organizer` holds winner-selection authority via `awardWinners()`. For trust-minimized competitions,
 *   set `organizer` to a Safe multisig or neutral judge separate from `funder`.
 * - Attendees can verify live prize funds directly on Polygonscan / BaseScan before competing.
 * - Batch-DoS safe: if any individual winner rejects native POL/ETH (or an ERC-20 transfer reverts),
 *   their share is parked in `pendingPrizes[winner]` so every other winner still gets paid, and that winner
 *   can pull their prize to any address via `claimPrize(to)`.
 */
contract VirviPrizePool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant PUSH_GAS_CAP = 50_000;
    uint256 public constant MAX_WINNERS_BATCH = 100;

    address public immutable organizer;
    address public immutable funder;
    address public immutable token; // address(0) for native POL/ETH
    uint64 public immutable refundAfter;
    bytes32 public immutable eventRef;

    uint256 public totalAwarded;
    uint256 public totalPendingPrizes;
    mapping(address => uint256) public pendingPrizes;
    bool public refunded;

    event PrizeFunded(address indexed from, uint256 amount);
    event WinnersAwarded(address[] winners, uint256[] amounts, uint256 totalAmount);
    event PrizeDeferred(address indexed winner, uint256 amount);
    event PrizeClaimed(address indexed winner, address indexed to, uint256 amount);
    event UnclaimedRefunded(address indexed funder, uint256 amount);
    event StrayTokenRescued(address indexed strayToken, address indexed funder, uint256 amount);

    error ZeroAddress();
    error InvalidRefundTime();
    error Unauthorized();
    error EmptyWinners();
    error TooManyWinners();
    error LengthMismatch();
    error InsufficientPrizeBalance();
    error RefundLockedUntilDeadline();
    error AlreadyRefunded();
    error NothingToRefund();
    error NothingToClaim();
    error InvalidValue();
    error NativeTransferFailed();
    error CannotRescuePrizeToken();
    error OnlySelf();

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
        if (token != address(0) || msg.value == 0 || refunded) revert InvalidValue();
        emit PrizeFunded(msg.sender, msg.value);
    }

    /** @notice Live remaining unallocated prize balance (excludes deferred claims already awarded to winners). */
    function prizeBalance() public view returns (uint256) {
        uint256 raw = token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
        return raw > totalPendingPrizes ? raw - totalPendingPrizes : 0;
    }

    /** @notice Deposit prize tokens into the pool (anyone — host or co-sponsors — can top up before refund). */
    function fund(uint256 amount) external payable nonReentrant {
        if (refunded) revert AlreadyRefunded();
        if (token == address(0)) {
            if (msg.value == 0 || msg.value != amount) revert InvalidValue();
            emit PrizeFunded(msg.sender, msg.value);
        } else {
            if (msg.value != 0 || amount == 0) revert InvalidValue();
            uint256 beforeBal = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
            if (received < 1) revert InvalidValue();
            emit PrizeFunded(msg.sender, received);
        }
    }

    /** @notice Organizer-only payout: transfers prizes to winners; any reverting receiver is parked for pull claim. */
    function awardWinners(
        address[] calldata winners,
        uint256[] calldata amounts
    ) external nonReentrant {
        if (msg.sender != organizer) revert Unauthorized();
        if (refunded) revert AlreadyRefunded();
        uint256 len = winners.length;
        if (len == 0) revert EmptyWinners();
        if (len > MAX_WINNERS_BATCH) revert TooManyWinners();
        if (len != amounts.length) revert LengthMismatch();

        uint256 sum = 0;
        for (uint256 i = 0; i < len; i++) {
            if (winners[i] == address(0)) revert ZeroAddress();
            sum += amounts[i];
        }
        if (sum == 0 || sum > prizeBalance()) revert InsufficientPrizeBalance();

        totalAwarded += sum;
        for (uint256 i = 0; i < len; i++) {
            uint256 amt = amounts[i];
            if (amt > 0) {
                if (!_tryPayout(winners[i], amt)) {
                    pendingPrizes[winners[i]] += amt;
                    totalPendingPrizes += amt;
                    emit PrizeDeferred(winners[i], amt);
                }
            }
        }
        emit WinnersAwarded(winners, amounts, sum);
    }

    /** @notice Winner pulls a deferred prize to `to` if direct push failed during `awardWinners()`. */
    function claimPrize(address to) external nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        amount = pendingPrizes[msg.sender];
        if (amount == 0) revert NothingToClaim();
        pendingPrizes[msg.sender] = 0;
        totalPendingPrizes -= amount;
        _payout(to, amount);
        emit PrizeClaimed(msg.sender, to, amount);
    }

    /** @notice Safety valve: only AFTER `refundAfter`, `funder` can reclaim unallocated prize funds. */
    function refundUnclaimed() external nonReentrant returns (uint256 amount) {
        if (msg.sender != funder) revert Unauthorized();
        if (refunded) revert AlreadyRefunded();
        if (block.timestamp < refundAfter) revert RefundLockedUntilDeadline();
        amount = prizeBalance();
        if (amount < 1) revert NothingToRefund();
        refunded = true;
        _payout(funder, amount);
        emit UnclaimedRefunded(funder, amount);
    }

    /** @notice Funder-only rescue for accidentally sent tokens that are NOT the prize token. */
    function rescueStrayToken(address strayToken) external nonReentrant returns (uint256 amount) {
        if (msg.sender != funder) revert Unauthorized();
        if (strayToken == token) revert CannotRescuePrizeToken();
        if (strayToken == address(0)) {
            amount = address(this).balance;
            if (amount < 1) revert NothingToRefund();
            (bool ok,) = payable(funder).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            amount = IERC20(strayToken).balanceOf(address(this));
            if (amount < 1) revert NothingToRefund();
            IERC20(strayToken).safeTransfer(funder, amount);
        }
        emit StrayTokenRescued(strayToken, funder, amount);
    }

    function _guardedSafeTransfer(address to, uint256 amount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        IERC20(token).safeTransfer(to, amount);
    }

    function _tryPayout(address to, uint256 amount) internal returns (bool ok) {
        if (token == address(0)) {
            // Inline assembly call copies 0 returndata bytes (return-bomb immune); called only by `organizer` in awardWinners
            // slither-disable-next-line arbitrary-send-eth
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
            // `to` is immutable `funder`, or msg.sender's own destination pulling zeroed `pendingPrizes[msg.sender]`
            // slither-disable-next-line arbitrary-send-eth
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
