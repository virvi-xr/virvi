// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.28;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {ERC1155Burnable} from "@openzeppelin/contracts/token/ERC1155/extensions/ERC1155Burnable.sol";
import {AccessControlDefaultAdminRules} from
    "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IERC6454} from "./interfaces/IERC6454.sol";

/// @title VirviBrandedBeat
/// @notice Customer-owned branded attendance token contract (LIV-247).
/// Identical security model to `VirviBeat`, with organizer-chosen collection `name` and `symbol`.
/// - `admin` (the organizer's wallet or Safe) holds `DEFAULT_ADMIN_ROLE` (and `REISSUER_ROLE`).
/// - `minter` (e.g., Virvi's relayer) holds revocable `MINTER_ROLE` only.
/// - The deployer receives no role; Virvi never holds owner/admin keys.
contract VirviBrandedBeat is ERC1155, ERC1155Burnable, AccessControlDefaultAdminRules, IERC6454 {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant REISSUER_ROLE = keccak256("REISSUER_ROLE");

    uint256 public constant MAX_BATCH = 200;
    uint256 public constant RECEIVER_GAS = 120_000;
    uint256 public constant GUARD_RESERVE = 10_000;
    uint48 public constant ADMIN_DELAY = 1 days;

    string public name;
    string public symbol;

    mapping(uint256 id => bool) public exists;
    mapping(uint256 id => bool) public tradeable;
    mapping(uint256 id => bool) public closed;
    mapping(uint256 id => mapping(address account => bool)) public minted;
    mapping(uint256 id => uint256) public mintedCount;
    mapping(uint256 id => mapping(address account => address)) public replacedBy;

    error ZeroAddress();
    error SameAdminAndMinter();
    error BadBaseURI();
    error BadCollectionMetadata();
    error ZeroId();
    error BeatExists(uint256 id);
    error UnknownBeat(uint256 id);
    error BeatClosedError(uint256 id);
    error BatchTooLarge(uint256 n);
    error NotTradeable(uint256 id);
    error OnlyHolderCanBurn();
    error OnlySelf();
    error InsufficientGas();
    error SameFromAndTo();
    error NotMintedTo(uint256 id, address from);
    error AlreadyReplaced(uint256 id, address from);
    error AlreadyMinted(uint256 id, address to);
    error ReplacedCopy(uint256 id, address from);
    error NothingToReplace(uint256 id, address from);

    event BeatCreated(uint256 indexed id, bool tradeable);
    event BeatClosed(uint256 indexed id);
    event MintSkipped(uint256 indexed id, address indexed to);
    event Reissued(uint256 indexed id, address indexed from, address indexed to);
    event BaseURISet(string baseURI);
    event ContractURIUpdated();
    event BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId);

    constructor(
        string memory collectionName,
        string memory collectionSymbol,
        address admin,
        address minter,
        string memory baseURI
    ) ERC1155(baseURI) AccessControlDefaultAdminRules(ADMIN_DELAY, _nonZero(admin)) {
        bytes memory nBytes = bytes(collectionName);
        bytes memory sBytes = bytes(collectionSymbol);
        if (nBytes.length == 0 || nBytes.length > 64 || sBytes.length == 0 || sBytes.length > 16) {
            revert BadCollectionMetadata();
        }
        if (minter == address(0)) revert ZeroAddress();
        if (minter == admin) revert SameAdminAndMinter();
        _checkBase(baseURI);

        name = collectionName;
        symbol = collectionSymbol;
        _grantRole(MINTER_ROLE, minter);
    }

    function createBeat(uint256 id, bool isTradeable) external onlyRole(MINTER_ROLE) {
        if (id == 0) revert ZeroId();
        if (exists[id]) revert BeatExists(id);
        exists[id] = true;
        tradeable[id] = isTradeable;
        emit BeatCreated(id, isTradeable);
        // forge-lint: disable-next-line(reentrancy-events)
        emit URI(uri(id), id);
    }

    function closeBeat(uint256 id) external {
        address sender = _msgSender();
        if (!hasRole(MINTER_ROLE, sender) && !hasRole(DEFAULT_ADMIN_ROLE, sender)) {
            revert AccessControlUnauthorizedAccount(sender, MINTER_ROLE);
        }
        if (!exists[id]) revert UnknownBeat(id);
        if (closed[id]) revert BeatClosedError(id);
        closed[id] = true;
        emit BeatClosed(id);
    }

    function mintTo(uint256 id, address[] calldata to)
        external
        onlyRole(MINTER_ROLE)
        returns (uint256 newlyMinted)
    {
        if (!exists[id]) revert UnknownBeat(id);
        if (closed[id]) revert BeatClosedError(id);
        uint256 n = to.length;
        if (n == 0 || n > MAX_BATCH) revert BatchTooLarge(n);

        for (uint256 i = 0; i < n; ++i) {
            address account = to[i];
            if (account == address(0) || minted[id][account]) continue;
            if (account.code.length == 0) {
                _recordAndMint(id, account);
                ++newlyMinted;
            } else {
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (gasleft() < RECEIVER_GAS * 64 / 63 + GUARD_RESERVE) revert InsufficientGas();
                // forge-lint: disable-next-line(calls-loop)
                try this.mintOneGuarded{gas: RECEIVER_GAS}(id, account) {
                    ++newlyMinted;
                } catch {
                    // forge-lint: disable-next-line(reentrancy-events)
                    emit MintSkipped(id, account);
                }
            }
        }
    }

    function mintOneGuarded(uint256 id, address account) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _recordAndMint(id, account);
    }

    function setBaseURI(string calldata baseURI) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _checkBase(baseURI);
        _setURI(baseURI);
        emit BaseURISet(baseURI);
        emit ContractURIUpdated();
        emit BatchMetadataUpdate(1, type(uint256).max);
    }

    function reissue(address from, address to, uint256[] calldata ids) external onlyRole(REISSUER_ROLE) {
        if (from == address(0) || to == address(0)) revert ZeroAddress();
        if (from == to) revert SameFromAndTo();
        uint256 n = ids.length;
        if (n == 0 || n > MAX_BATCH) revert BatchTooLarge(n);

        uint256[] memory idList = ids;
        uint256[] memory ones = new uint256[](n);
        for (uint256 i = 0; i < n; ++i) {
            uint256 id = idList[i];
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!exists[id]) revert UnknownBeat(id);
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!minted[id][from]) revert NotMintedTo(id, from);
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (replacedBy[id][from] != address(0)) revert AlreadyReplaced(id, from);
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (minted[id][to]) revert AlreadyMinted(id, to);
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (tradeable[id] && balanceOf(from, id) == 0) revert NothingToReplace(id, from);
            replacedBy[id][from] = to;
            minted[id][to] = true;
            ++mintedCount[id];
            ones[i] = 1;
            emit Reissued(id, from, to);
        }
        _mintBatch(to, idList, ones, "");
    }

    function burn(address account, uint256 id, uint256 value) public override {
        if (account != _msgSender()) revert OnlyHolderCanBurn();
        super.burn(account, id, value);
    }

    function burnBatch(address account, uint256[] memory ids, uint256[] memory values) public override {
        if (account != _msgSender()) revert OnlyHolderCanBurn();
        super.burnBatch(account, ids, values);
    }

    function uri(uint256 id) public view override returns (string memory) {
        return string.concat(super.uri(id), Strings.toString(id), ".json");
    }

    function contractURI() external view returns (string memory) {
        return string.concat(super.uri(0), "contract.json");
    }

    function isTransferable(uint256 id, address from, address to) external view returns (bool) {
        return from == address(0) || to == address(0) || (tradeable[id] && replacedBy[id][from] == address(0));
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC1155, AccessControlDefaultAdminRules)
        returns (bool)
    {
        return interfaceId == type(IERC6454).interfaceId || interfaceId == bytes4(0x49064906)
            || super.supportsInterface(interfaceId);
    }

    function _recordAndMint(uint256 id, address account) private {
        minted[id][account] = true;
        ++mintedCount[id];
        _mint(account, id, 1, "");
    }

    function _update(address from, address to, uint256[] memory ids, uint256[] memory values) internal override {
        if (from != address(0) && to != address(0)) {
            for (uint256 i = 0; i < ids.length; ++i) {
                uint256 id = ids[i];
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (replacedBy[id][from] != address(0)) revert ReplacedCopy(id, from);
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (!tradeable[id]) revert NotTradeable(id);
            }
        }
        super._update(from, to, ids, values);
    }

    function _grantRole(bytes32 role, address account) internal override returns (bool granted) {
        granted = super._grantRole(role, account);
        if (granted && role == DEFAULT_ADMIN_ROLE) super._grantRole(REISSUER_ROLE, account);
    }

    function _revokeRole(bytes32 role, address account) internal override returns (bool revoked) {
        revoked = super._revokeRole(role, account);
        if (revoked && role == DEFAULT_ADMIN_ROLE) super._revokeRole(REISSUER_ROLE, account);
    }

    function _checkBase(string memory baseURI) private pure {
        bytes memory b = bytes(baseURI);
        if (b.length == 0 || b[b.length - 1] != "/") revert BadBaseURI();
    }

    function _nonZero(address account) private pure returns (address) {
        if (account == address(0)) revert ZeroAddress();
        return account;
    }
}
