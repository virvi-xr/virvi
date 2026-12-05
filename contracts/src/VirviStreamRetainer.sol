// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title VirviStreamRetainer
 * @notice Non-custodial linear vesting & cancelable streaming retainer vault for metaverse studios,
 *         scene maintainers, resident DJs, and creator teams.
 *
 * Security guarantees:
 * - Zero Virvi admin key, zero Virvi fee, zero upgradeability.
 * - Supports both ERC-20 tokens (MANA, USDC, WETH) and native currency (token == address(0)).
 * - When `cancelable == false`, behaves as an immutable linear vesting vault (nobody can cancel).
 * - When `cancelable == true`, `payer` can cancel at any time: all accrued funds up to `block.timestamp`
 *   are paid immediately to `beneficiary`, and only the unvested remainder returns to `payer`.
 */
contract VirviStreamRetainer is ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public immutable payer;
    address public immutable beneficiary;
    address public immutable token; // address(0) for native POL/ETH
    uint64 public immutable startTime;
    uint64 public immutable cliffTime;
    uint64 public immutable endTime;
    bool public immutable cancelable;

    uint256 public totalDeposited;
    uint256 public totalWithdrawn;
    bool public canceled;
    uint64 public canceledAt;

    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed beneficiary, uint256 amount);
    event Canceled(address indexed payer, uint256 paidToBeneficiary, uint256 refundedToPayer, uint64 timestamp);

    error ZeroAddress();
    error InvalidSchedule();
    error Unauthorized();
    error AlreadyCanceled();
    error NotCancelable();
    error NothingToWithdraw();
    error InvalidValue();
    error NativeTransferFailed();

    constructor(
        address _payer,
        address _beneficiary,
        address _token,
        uint64 _startTime,
        uint64 _cliffTime,
        uint64 _endTime,
        bool _cancelable
    ) payable {
        if (_payer == address(0) || _beneficiary == address(0)) revert ZeroAddress();
        if (_endTime <= _startTime || _cliffTime < _startTime || _cliffTime > _endTime) revert InvalidSchedule();

        payer = _payer;
        beneficiary = _beneficiary;
        token = _token;
        startTime = _startTime;
        cliffTime = _cliffTime;
        endTime = _endTime;
        cancelable = _cancelable;

        if (msg.value > 0) {
            if (_token != address(0)) revert InvalidValue();
            totalDeposited = msg.value;
            emit Funded(msg.sender, msg.value);
        }
    }

    receive() external payable {
        if (token != address(0) || canceled || msg.value == 0) revert InvalidValue();
        totalDeposited += msg.value;
        emit Funded(msg.sender, msg.value);
    }

    /** @notice Fund or top up the stream/vesting vault. Anyone can top up an active stream. */
    function fund(uint256 amount) external payable nonReentrant {
        if (canceled) revert AlreadyCanceled();
        if (token == address(0)) {
            if (msg.value == 0 || msg.value != amount) revert InvalidValue();
            totalDeposited += msg.value;
            emit Funded(msg.sender, msg.value);
        } else {
            if (msg.value != 0 || amount == 0) revert InvalidValue();
            uint256 beforeBal = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
            totalDeposited += received;
            emit Funded(msg.sender, received);
        }
    }

    /** @notice Syncs any tokens sent directly via ERC-20 transfer() to this contract address. */
    function syncDirectDeposits() public {
        if (canceled) return;
        uint256 liveBal = token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
        uint256 accountedBal = totalDeposited - totalWithdrawn;
        if (liveBal > accountedBal) {
            uint256 extra = liveBal - accountedBal;
            totalDeposited += extra;
            emit Funded(address(this), extra);
        }
    }

    /** @notice Total cumulative amount vested for `beneficiary` at `timestamp`. */
    function vestedAt(uint64 timestamp) public view returns (uint256) {
        if (canceled) return totalWithdrawn;
        uint256 effectiveTotal = totalDeposited;
        uint256 liveBal = token == address(0) ? address(this).balance : IERC20(token).balanceOf(address(this));
        uint256 accountedBal = totalDeposited - totalWithdrawn;
        if (liveBal > accountedBal) {
            effectiveTotal += (liveBal - accountedBal);
        }
        if (timestamp < cliffTime) return 0;
        if (timestamp >= endTime) return effectiveTotal;
        return (effectiveTotal * uint256(timestamp - startTime)) / uint256(endTime - startTime);
    }

    /** @notice Amount currently withdrawable by `beneficiary`. */
    function withdrawableAmount() public view returns (uint256) {
        if (canceled) return 0;
        uint256 vested = vestedAt(uint64(block.timestamp));
        return vested > totalWithdrawn ? vested - totalWithdrawn : 0;
    }

    /** @notice Permissionless release: anyone (beneficiary or Virvi Auto-Distribute) can push vested funds to `beneficiary`. */
    function withdraw() external nonReentrant returns (uint256 amount) {
        if (canceled) revert AlreadyCanceled();
        syncDirectDeposits();
        amount = withdrawableAmount();
        if (amount == 0) revert NothingToWithdraw();
        totalWithdrawn += amount;
        _payout(beneficiary, amount);
        emit Withdrawn(beneficiary, amount);
    }

    /** @notice Payer-only cancellation for cancelable retainers. Settles accrued balance to beneficiary and refunds unvested remainder. */
    function cancel() external nonReentrant {
        if (!cancelable) revert NotCancelable();
        if (msg.sender != payer) revert Unauthorized();
        if (canceled) revert AlreadyCanceled();

        syncDirectDeposits();
        uint256 owedToBeneficiary = withdrawableAmount();
        uint256 contractBalance = totalDeposited - totalWithdrawn;
        uint256 refundToPayer = contractBalance > owedToBeneficiary ? contractBalance - owedToBeneficiary : 0;

        canceled = true;
        canceledAt = uint64(block.timestamp);
        totalWithdrawn += owedToBeneficiary;

        if (owedToBeneficiary > 0) {
            _payout(beneficiary, owedToBeneficiary);
        }
        if (refundToPayer > 0) {
            _payout(payer, refundToPayer);
        }

        emit Canceled(payer, owedToBeneficiary, refundToPayer, canceledAt);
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
