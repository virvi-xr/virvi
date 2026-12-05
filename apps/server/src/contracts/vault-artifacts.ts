// Auto-generated from contracts/out/*.sol/*.json (Solc 0.8.28) — DO NOT EDIT BY HAND
export const VAULT_ARTIFACTS = {
  "VirviStreamRetainer": {
    "abi": [
      {
        "type": "constructor",
        "inputs": [
          {
            "name": "_payer",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_beneficiary",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_token",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_startTime",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "_cliffTime",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "_endTime",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "_cancelable",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "payable"
      },
      {
        "type": "receive",
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "beneficiary",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "cancel",
        "inputs": [],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "cancelable",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "canceled",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "canceledAt",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "cliffTime",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "endTime",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "fund",
        "inputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [],
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "payer",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "startTime",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "syncDirectDeposits",
        "inputs": [],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "token",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "totalDeposited",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "totalWithdrawn",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "vestedAt",
        "inputs": [
          {
            "name": "timestamp",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "withdraw",
        "inputs": [],
        "outputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "withdrawableAmount",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "event",
        "name": "Canceled",
        "inputs": [
          {
            "name": "payer",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "paidToBeneficiary",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "refundedToPayer",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "timestamp",
            "type": "uint64",
            "indexed": false,
            "internalType": "uint64"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "Funded",
        "inputs": [
          {
            "name": "from",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "Withdrawn",
        "inputs": [
          {
            "name": "beneficiary",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "error",
        "name": "AlreadyCanceled",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidSchedule",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidValue",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NativeTransferFailed",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NotCancelable",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NothingToWithdraw",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ReentrancyGuardReentrantCall",
        "inputs": []
      },
      {
        "type": "error",
        "name": "SafeERC20FailedOperation",
        "inputs": [
          {
            "name": "token",
            "type": "address",
            "internalType": "address"
          }
        ]
      },
      {
        "type": "error",
        "name": "Unauthorized",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ZeroAddress",
        "inputs": []
      }
    ],
    "bytecode": "0x610160604052604051611423380380611423833981016040819052610023916101b0565b60015f556001600160a01b038716158061004457506001600160a01b038616155b156100625760405163d92e233d60e01b815260040160405180910390fd5b836001600160401b0316826001600160401b03161115806100945750836001600160401b0316836001600160401b0316105b806100b05750816001600160401b0316836001600160401b0316115b156100ce57604051631b742d9d60e31b815260040160405180910390fd5b6001600160a01b0380881660805286811660a052851660c0526001600160401b0380851660e05283811661010052821661012052801515610140523415610173576001600160a01b0385161561013757604051632a9ffab760e21b815260040160405180910390fd5b34600181905560405190815233907f5af8184bef8e4b45eb9f6ed7734d04da38ced226495548f46e0c8ff8d7d9a5249060200160405180910390a25b50505050505050610239565b80516001600160a01b0381168114610195575f5ffd5b919050565b80516001600160401b0381168114610195575f5ffd5b5f5f5f5f5f5f5f60e0888a0312156101c6575f5ffd5b6101cf8861017f565b96506101dd6020890161017f565b95506101eb6040890161017f565b94506101f96060890161019a565b93506102076080890161019a565b925061021560a0890161019a565b915060c08801518015158114610229575f5ffd5b8091505092959891949750929550565b60805160a05160c05160e0516101005161012051610140516110f861032b5f395f81816103a2015261082601525f818161024d01528181610b8a0152610bf201525f81816101b10152610b4401525f818161031301528181610bd10152610c2501525f8181610104015281816103fa015281816105c201528181610697015281816107170152818161076001528181610a5401528181610a9601528181610c8101528181610cc301528181610dcd0152610e7b01525f8181610280015281816104c0015281816104e7015261095901525f81816102020152818161086d0152818161098901526109d501526110f85ff3fe6080604052600436106100fd575f3560e01c8063951303f511610092578063eee5656411610062578063eee5656414610391578063f39a645f146103c4578063fc0c546a146103e9578063fd2cf0411461041c578063ff50abdc14610430575f5ffd5b8063951303f514610335578063ca1d209d14610349578063ea8a1af01461035e578063eb71157f14610372575f5ffd5b80633ccfd60b116100cd5780633ccfd60b146102a25780633f9942ff146102c45780634b319713146102ed57806378e9792514610302575f5ffd5b80630f1a6444146101a0578063123119cd146101f15780633197cbb61461023c57806338af3eed1461026f575f5ffd5b3661019c577f00000000000000000000000000000000000000000000000000000000000000006001600160a01b031615158061013b575060035460ff165b80610144575034155b1561016257604051632a9ffab760e21b815260040160405180910390fd5b3460015f8282546101739190610fc4565b909155505060405134815233905f5160206110a35f395f51905f529060200160405180910390a2005b5f5ffd5b3480156101ab575f5ffd5b506101d37f000000000000000000000000000000000000000000000000000000000000000081565b60405167ffffffffffffffff90911681526020015b60405180910390f35b3480156101fc575f5ffd5b506102247f000000000000000000000000000000000000000000000000000000000000000081565b6040516001600160a01b0390911681526020016101e8565b348015610247575f5ffd5b506101d37f000000000000000000000000000000000000000000000000000000000000000081565b34801561027a575f5ffd5b506102247f000000000000000000000000000000000000000000000000000000000000000081565b3480156102ad575f5ffd5b506102b6610445565b6040519081526020016101e8565b3480156102cf575f5ffd5b506003546102dd9060ff1681565b60405190151581526020016101e8565b3480156102f8575f5ffd5b506102b660025481565b34801561030d575f5ffd5b506101d37f000000000000000000000000000000000000000000000000000000000000000081565b348015610340575f5ffd5b506102b6610554565b61035c610357366004610fdd565b610594565b005b348015610369575f5ffd5b5061035c61081c565b34801561037d575f5ffd5b506102b661038c366004610ff4565b610a39565b34801561039c575f5ffd5b506102dd7f000000000000000000000000000000000000000000000000000000000000000081565b3480156103cf575f5ffd5b506003546101d390610100900467ffffffffffffffff1681565b3480156103f4575f5ffd5b506102247f000000000000000000000000000000000000000000000000000000000000000081565b348015610427575f5ffd5b5061035c610c71565b34801561043b575f5ffd5b506102b660015481565b5f61044e610da3565b60035460ff161561047257604051632583715b60e11b815260040160405180910390fd5b61047a610c71565b610482610554565b9050805f036104a457604051630686827b60e51b815260040160405180910390fd5b8060025f8282546104b59190610fc4565b909155506104e590507f000000000000000000000000000000000000000000000000000000000000000082610dcb565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f7084f5476618d8e60b11ef0d7d3f06914655adb8793e28ff7f018d4c76d505d58260405161054091815260200190565b60405180910390a261055160015f55565b90565b6003545f9060ff161561056657505f90565b5f61057042610a39565b90506002548111610581575f61058e565b60025461058e9082611022565b91505090565b61059c610da3565b60035460ff16156105c057604051632583715b60e11b815260040160405180910390fd5b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610656573415806105fb5750803414155b1561061957604051632a9ffab760e21b815260040160405180910390fd5b3460015f82825461062a9190610fc4565b909155505060405134815233905f5160206110a35f395f51905f529060200160405180910390a2610810565b34151580610662575080155b1561068057604051632a9ffab760e21b815260040160405180910390fd5b6040516370a0823160e01b81523060048201525f907f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa1580156106e4573d5f5f3e3d5ffd5b505050506040513d601f19601f820116820180604052508101906107089190611035565b905061073f6001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016333085610ea2565b6040516370a0823160e01b81523060048201525f9082906001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016906370a0823190602401602060405180830381865afa1580156107a5573d5f5f3e3d5ffd5b505050506040513d601f19601f820116820180604052508101906107c99190611035565b6107d39190611022565b90508060015f8282546107e69190610fc4565b909155505060405181815233905f5160206110a35f395f51905f529060200160405180910390a250505b61081960015f55565b50565b610824610da3565b7f00000000000000000000000000000000000000000000000000000000000000006108625760405163ca48dc8360e01b815260040160405180910390fd5b336001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016146108aa576040516282b42960e81b815260040160405180910390fd5b60035460ff16156108ce57604051632583715b60e11b815260040160405180910390fd5b6108d6610c71565b5f6108df610554565b90505f6002546001546108f29190611022565b90505f828211610902575f61090c565b61090c8383611022565b6003805467ffffffffffffffff42166101000268ffffffffffffffffff199091161760011790556002805491925084915f90610949908490610fc4565b9091555050821561097e5761097e7f000000000000000000000000000000000000000000000000000000000000000084610dcb565b80156109ae576109ae7f000000000000000000000000000000000000000000000000000000000000000082610dcb565b600354604080518581526020810184905261010090920467ffffffffffffffff16908201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316907fa06af837925b37c2af98df1fcc4fd4416b1a73743b4bad796404337a961721639060600160405180910390a2505050610a3760015f55565b565b6003545f9060ff1615610a4e57505060025490565b6001545f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b031615610b0c576040516370a0823160e01b81523060048201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa158015610ae3573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610b079190611035565b610b0e565b475b90505f600254600154610b219190611022565b905080821115610b4257610b358183611022565b610b3f9084610fc4565b92505b7f000000000000000000000000000000000000000000000000000000000000000067ffffffffffffffff168567ffffffffffffffff161015610b8857505f949350505050565b7f000000000000000000000000000000000000000000000000000000000000000067ffffffffffffffff168567ffffffffffffffff1610610bcc5750909392505050565b610c167f00000000000000000000000000000000000000000000000000000000000000007f000000000000000000000000000000000000000000000000000000000000000061104c565b67ffffffffffffffff16610c4a7f00000000000000000000000000000000000000000000000000000000000000008761104c565b610c5e9067ffffffffffffffff168561106c565b610c689190611083565b95945050505050565b60035460ff1615610c7e57565b5f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b031615610d39576040516370a0823160e01b81523060048201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa158015610d10573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610d349190611035565b610d3b565b475b90505f600254600154610d4e9190611022565b905080821115610d9f575f610d638284611022565b90508060015f828254610d769190610fc4565b909155505060405181815230905f5160206110a35f395f51905f529060200160405180910390a2505b5050565b60025f5403610dc557604051633ee5aeb560e01b815260040160405180910390fd5b60025f55565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610e6e575f826001600160a01b0316826040515f6040518083038185875af1925050503d805f8114610e42576040519150601f19603f3d011682016040523d82523d5f602084013e610e47565b606091505b5050905080610e6957604051633d2cec6f60e21b815260040160405180910390fd5b505050565b610d9f6001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000168383610f0f565b6040516001600160a01b038481166024830152838116604483015260648201839052610f099186918216906323b872dd906084015b604051602081830303815290604052915060e01b6020820180516001600160e01b038381831617835250505050610f40565b50505050565b6040516001600160a01b03838116602483015260448201839052610e6991859182169063a9059cbb90606401610ed7565b5f5f60205f8451602086015f885af180610f5f576040513d5f823e3d81fd5b50505f513d91508115610f76578060011415610f83565b6001600160a01b0384163b155b15610f0957604051635274afe760e01b81526001600160a01b038516600482015260240160405180910390fd5b634e487b7160e01b5f52601160045260245ffd5b80820180821115610fd757610fd7610fb0565b92915050565b5f60208284031215610fed575f5ffd5b5035919050565b5f60208284031215611004575f5ffd5b813567ffffffffffffffff8116811461101b575f5ffd5b9392505050565b81810381811115610fd757610fd7610fb0565b5f60208284031215611045575f5ffd5b5051919050565b67ffffffffffffffff8281168282160390811115610fd757610fd7610fb0565b8082028115828204841417610fd757610fd7610fb0565b5f8261109d57634e487b7160e01b5f52601260045260245ffd5b50049056fe5af8184bef8e4b45eb9f6ed7734d04da38ced226495548f46e0c8ff8d7d9a524a2646970667358221220b40ec4a02093fcf868d3aed3846378c54bbc71f07764bd5104ed629f9fc39d3564736f6c634300081c0033"
  },
  "VirviAutoSwapReceiver": {
    "abi": [
      {
        "type": "constructor",
        "inputs": [
          {
            "name": "_recipient",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_targetToken",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_swapRouter",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_wrappedNative",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_defaultPoolFee",
            "type": "uint24",
            "internalType": "uint24"
          }
        ],
        "stateMutability": "nonpayable"
      },
      {
        "type": "receive",
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "defaultPoolFee",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint24",
            "internalType": "uint24"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "forwardTargetToken",
        "inputs": [],
        "outputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "recipient",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "rescueToken",
        "inputs": [
          {
            "name": "tokenAddr",
            "type": "address",
            "internalType": "address"
          }
        ],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "swapAndForward",
        "inputs": [
          {
            "name": "inputToken",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "poolFee",
            "type": "uint24",
            "internalType": "uint24"
          },
          {
            "name": "minAmountOut",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [
          {
            "name": "amountOut",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "swapRouter",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "targetToken",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "wrappedNative",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "event",
        "name": "Rescued",
        "inputs": [
          {
            "name": "token",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "recipient",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "SwappedAndForwarded",
        "inputs": [
          {
            "name": "inputToken",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amountIn",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "outputToken",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amountOut",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "recipient",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "TargetForwarded",
        "inputs": [
          {
            "name": "token",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "recipient",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          }
        ],
        "anonymous": false
      },
      {
        "type": "error",
        "name": "InvalidFeeTier",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NativeTransferFailed",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NothingToForward",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ReentrancyGuardReentrantCall",
        "inputs": []
      },
      {
        "type": "error",
        "name": "SafeERC20FailedOperation",
        "inputs": [
          {
            "name": "token",
            "type": "address",
            "internalType": "address"
          }
        ]
      },
      {
        "type": "error",
        "name": "SlippageTooLow",
        "inputs": []
      },
      {
        "type": "error",
        "name": "Unauthorized",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ZeroAddress",
        "inputs": []
      }
    ],
    "bytecode": "0x610120604052348015610010575f5ffd5b5060405161124538038061124583398101604081905261002f9161013c565b60015f556001600160a01b038516158061005057506001600160a01b038416155b8061006257506001600160a01b038316155b8061007457506001600160a01b038216155b156100925760405163d92e233d60e01b815260040160405180910390fd5b8062ffffff166064141580156100af57508062ffffff166101f414155b80156100c257508062ffffff16610bb814155b80156100d557508062ffffff1661271014155b156100f357604051631b99aa4560e11b815260040160405180910390fd5b6001600160a01b0394851660805292841660a05290831660c05290911660e05262ffffff16610100526101a8565b80516001600160a01b0381168114610137575f5ffd5b919050565b5f5f5f5f5f60a08688031215610150575f5ffd5b61015986610121565b945061016760208701610121565b935061017560408701610121565b925061018360608701610121565b9150608086015162ffffff8116811461019a575f5ffd5b809150509295509295909350565b60805160a05160c05160e05161010051610fab61029a5f395f818161013c015261050601525f81816101f7015281816105bd015261063d01525f81816101c40152818161091e01528181610a190152610a9601525f81816098015281816106bf0152818161070b015281816107ab0152818161081e0152818161095c01528181610ae701528181610b8d01528181610c2d0152610ca001525f81816101090152818161022c0152818161029c015281816103390152818161042901528181610450015281816107cd015281816107f40152818161099301528181610abd01528181610c4f0152610c760152610fab5ff3fe60806040526004361061007c575f3560e01c806371baacde1161004c57806371baacde14610172578063c25f2eae1461019f578063c31c9c07146101b3578063eb6d3a11146101e6575f5ffd5b8063327107f7146100875780634460d3cf146100d757806366d003ac146100f85780636f60a6dd1461012b575f5ffd5b3661008357005b5f5ffd5b348015610092575f5ffd5b506100ba7f000000000000000000000000000000000000000000000000000000000000000081565b6040516001600160a01b0390911681526020015b60405180910390f35b3480156100e2575f5ffd5b506100f66100f1366004610f02565b610219565b005b348015610103575f5ffd5b506100ba7f000000000000000000000000000000000000000000000000000000000000000081565b348015610136575f5ffd5b5061015e7f000000000000000000000000000000000000000000000000000000000000000081565b60405162ffffff90911681526020016100ce565b34801561017d575f5ffd5b5061019161018c366004610f1b565b6104c9565b6040519081526020016100ce565b3480156101aa575f5ffd5b50610191610b6f565b3480156101be575f5ffd5b506100ba7f000000000000000000000000000000000000000000000000000000000000000081565b3480156101f1575f5ffd5b506100ba7f000000000000000000000000000000000000000000000000000000000000000081565b610221610d0d565b336001600160a01b037f00000000000000000000000000000000000000000000000000000000000000001614610269576040516282b42960e81b815260040160405180910390fd5b6001600160a01b03811661039057475f819003610299576040516331be0bb960e11b815260040160405180910390fd5b5f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316826040515f6040518083038185875af1925050503d805f8114610302576040519150601f19603f3d011682016040523d82523d5f602084013e610307565b606091505b505090508061032957604051633d2cec6f60e21b815260040160405180910390fd5b6040518281526001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016905f907fc7cc7d327e3c2449464b1d402c8a43fbf2fe433d95b0ec1d8e5404c79c1ac7679060200160405180910390a350506104bd565b6040516370a0823160e01b81523060048201525f906001600160a01b038316906370a0823190602401602060405180830381865afa1580156103d4573d5f5f3e3d5ffd5b505050506040513d601f19601f820116820180604052508101906103f89190610f5e565b9050805f0361041a576040516331be0bb960e11b815260040160405180910390fd5b61044e6001600160a01b0383167f000000000000000000000000000000000000000000000000000000000000000083610d35565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316826001600160a01b03167fc7cc7d327e3c2449464b1d402c8a43fbf2fe433d95b0ec1d8e5404c79c1ac767836040516104b391815260200190565b60405180910390a3505b6104c660015f55565b50565b5f6104d2610d0d565b815f036104f2576040516329b6a4e960e21b815260040160405180910390fd5b5f62ffffff8416156105045783610526565b7f00000000000000000000000000000000000000000000000000000000000000005b90508062ffffff1660641415801561054557508062ffffff166101f414155b801561055857508062ffffff16610bb814155b801561056b57508062ffffff1661271014155b1561058957604051631b99aa4560e11b815260040160405180910390fd5b845f6001600160a01b0382166106bd57475f8190036105bb576040516331be0bb960e11b815260040160405180910390fd5b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b031663d0e30db0826040518263ffffffff1660e01b81526004015f604051808303818588803b158015610614575f5ffd5b505af1158015610626573d5f5f3e3d5ffd5b50506040516370a0823160e01b81523060048201527f000000000000000000000000000000000000000000000000000000000000000096506001600160a01b03871693506370a0823192506024019050602060405180830381865afa158015610691573d5f5f3e3d5ffd5b505050506040513d601f19601f820116820180604052508101906106b59190610f5e565b91505061090f565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316876001600160a01b031603610887576040516370a0823160e01b81523060048201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa158015610758573d5f5f3e3d5ffd5b505050506040513d601f19601f8201168201806040525081019061077c9190610f5e565b9350835f0361079e576040516331be0bb960e11b815260040160405180910390fd5b6107f26001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000167f000000000000000000000000000000000000000000000000000000000000000086610d35565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f69cb9deadf41611eb9958c7676270e390d93dcac1d2aee8428d06f240843f6158660405161087791815260200190565b60405180910390a3505050610b5f565b6040516370a0823160e01b81523060048201526001600160a01b038816906370a0823190602401602060405180830381865afa1580156108c9573d5f5f3e3d5ffd5b505050506040513d601f19601f820116820180604052508101906108ed9190610f5e565b9050805f0361090f576040516331be0bb960e11b815260040160405180910390fd5b6109436001600160a01b0383167f000000000000000000000000000000000000000000000000000000000000000083610d99565b6040805160e0810182526001600160a01b0384811682527f000000000000000000000000000000000000000000000000000000000000000081166020830190815262ffffff8781168486019081527f00000000000000000000000000000000000000000000000000000000000000008416606086019081526080860188815260a087018d81525f60c0890190815298516304e45aaf60e01b8152975187166004890152945186166024880152915190921660448601529051831660648501525160848401525160a48301529151821660c48201527f0000000000000000000000000000000000000000000000000000000000000000909116906304e45aaf9060e4016020604051808303815f875af1158015610a61573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610a859190610f5e565b9350610abb6001600160a01b0383167f00000000000000000000000000000000000000000000000000000000000000005f610d99565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316886001600160a01b03167f4f2557492ffa018ae240d9d2a59741fa6be74036f1fd2f744ce633a7489d33668488604051610b53929190918252602082015260400190565b60405180910390a45050505b610b6860015f55565b9392505050565b5f610b78610d0d565b6040516370a0823160e01b81523060048201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa158015610bda573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610bfe9190610f5e565b9050805f03610c20576040516331be0bb960e11b815260040160405180910390fd5b610c746001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000167f000000000000000000000000000000000000000000000000000000000000000083610d35565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f69cb9deadf41611eb9958c7676270e390d93dcac1d2aee8428d06f240843f61583604051610cf991815260200190565b60405180910390a3610d0a60015f55565b90565b60025f5403610d2f57604051633ee5aeb560e01b815260040160405180910390fd5b60025f55565b6040516001600160a01b03838116602483015260448201839052610d9491859182169063a9059cbb906064015b604051602081830303815290604052915060e01b6020820180516001600160e01b038381831617835250505050610e2e565b505050565b604080516001600160a01b038416602482015260448082018490528251808303909101815260649091019091526020810180516001600160e01b031663095ea7b360e01b179052610dea8482610e9e565b610e28576040516001600160a01b0384811660248301525f6044830152610e1e91869182169063095ea7b390606401610d62565b610e288482610e2e565b50505050565b5f5f60205f8451602086015f885af180610e4d576040513d5f823e3d81fd5b50505f513d91508115610e64578060011415610e71565b6001600160a01b0384163b155b15610e2857604051635274afe760e01b81526001600160a01b038516600482015260240160405180910390fd5b5f5f5f5f60205f8651602088015f8a5af192503d91505f519050828015610edd57508115610ecf5780600114610edd565b5f866001600160a01b03163b115b9695505050505050565b80356001600160a01b0381168114610efd575f5ffd5b919050565b5f60208284031215610f12575f5ffd5b610b6882610ee7565b5f5f5f60608486031215610f2d575f5ffd5b610f3684610ee7565b9250602084013562ffffff81168114610f4d575f5ffd5b929592945050506040919091013590565b5f60208284031215610f6e575f5ffd5b505191905056fea2646970667358221220f14e9e4a1e7dc874dc4ea54195bfa3d29e1052fc4c68448dd2cb134ab30c7a1f64736f6c634300081c0033"
  },
  "VirviPrizePool": {
    "abi": [
      {
        "type": "constructor",
        "inputs": [
          {
            "name": "_organizer",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_funder",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_token",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_refundAfter",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "_eventRef",
            "type": "bytes32",
            "internalType": "bytes32"
          }
        ],
        "stateMutability": "payable"
      },
      {
        "type": "receive",
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "awardWinners",
        "inputs": [
          {
            "name": "winners",
            "type": "address[]",
            "internalType": "address[]"
          },
          {
            "name": "amounts",
            "type": "uint256[]",
            "internalType": "uint256[]"
          }
        ],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "eventRef",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "bytes32",
            "internalType": "bytes32"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "fund",
        "inputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [],
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "funder",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "organizer",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "prizeBalance",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "refundAfter",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "refundUnclaimed",
        "inputs": [],
        "outputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "refunded",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "token",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "totalAwarded",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "event",
        "name": "PrizeFunded",
        "inputs": [
          {
            "name": "from",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "UnclaimedRefunded",
        "inputs": [
          {
            "name": "funder",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "WinnersAwarded",
        "inputs": [
          {
            "name": "winners",
            "type": "address[]",
            "indexed": false,
            "internalType": "address[]"
          },
          {
            "name": "amounts",
            "type": "uint256[]",
            "indexed": false,
            "internalType": "uint256[]"
          },
          {
            "name": "totalAmount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "error",
        "name": "EmptyWinners",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InsufficientPrizeBalance",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidRefundTime",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidValue",
        "inputs": []
      },
      {
        "type": "error",
        "name": "LengthMismatch",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NativeTransferFailed",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NothingToRefund",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ReentrancyGuardReentrantCall",
        "inputs": []
      },
      {
        "type": "error",
        "name": "RefundLockedUntilDeadline",
        "inputs": []
      },
      {
        "type": "error",
        "name": "SafeERC20FailedOperation",
        "inputs": [
          {
            "name": "token",
            "type": "address",
            "internalType": "address"
          }
        ]
      },
      {
        "type": "error",
        "name": "Unauthorized",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ZeroAddress",
        "inputs": []
      }
    ],
    "bytecode": "0x610120604052604051610efa380380610efa83398101604081905261002391610140565b60015f556001600160a01b038516158061004457506001600160a01b038416155b156100625760405163d92e233d60e01b815260040160405180910390fd5b42826001600160401b03161161008b576040516366a94b7d60e11b815260040160405180910390fd5b6001600160a01b0380861660805284811660a052831660c0526001600160401b03821660e052610100819052341561011b576001600160a01b038316156100e557604051632a9ffab760e21b815260040160405180910390fd5b60405134815233907f456edb5481d96832bcf74917319b5a604f2527dc4b06b303b02985853c7357719060200160405180910390a25b50505050506101aa565b80516001600160a01b038116811461013b575f5ffd5b919050565b5f5f5f5f5f60a08688031215610154575f5ffd5b61015d86610125565b945061016b60208701610125565b935061017960408701610125565b60608701519093506001600160401b0381168114610195575f5ffd5b80925050608086015190509295509295909350565b60805160a05160c05160e05161010051610cc061023a5f395f6102b801525f81816101f1015261036001525f818160a4015281816102eb0152818161047c015281816104be015281816107740152818161083c015281816108d0015261097e01525f818161014101528181610321015281816103e5015261040c01525f818161023d015261054c0152610cc05ff3fe60806040526004361061009d575f3560e01c80636120326511610062578063612032651461022c5780636c6bf5511461025f578063c670f01614610273578063ca1d209d14610294578063df6f8ac8146102a7578063fc0c546a146102da575f5ffd5b8063041ae8801461013057806310f009ff1461018057806312f53950146101a357806323505fb3146101cc578063328719f6146101e0575f5ffd5b3661012c577f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03161515806100d7575034155b156100f557604051632a9ffab760e21b815260040160405180910390fd5b60405134815233907f456edb5481d96832bcf74917319b5a604f2527dc4b06b303b02985853c7357719060200160405180910390a2005b5f5ffd5b34801561013b575f5ffd5b506101637f000000000000000000000000000000000000000000000000000000000000000081565b6040516001600160a01b0390911681526020015b60405180910390f35b34801561018b575f5ffd5b5061019560015481565b604051908152602001610177565b3480156101ae575f5ffd5b506002546101bc9060ff1681565b6040519015158152602001610177565b3480156101d7575f5ffd5b5061019561030d565b3480156101eb575f5ffd5b506102137f000000000000000000000000000000000000000000000000000000000000000081565b60405167ffffffffffffffff9091168152602001610177565b348015610237575f5ffd5b506101637f000000000000000000000000000000000000000000000000000000000000000081565b34801561026a575f5ffd5b50610195610479565b34801561027e575f5ffd5b5061029261028d366004610af9565b610539565b005b6102926102a2366004610b65565b61076a565b3480156102b2575f5ffd5b506101957f000000000000000000000000000000000000000000000000000000000000000081565b3480156102e5575f5ffd5b506101637f000000000000000000000000000000000000000000000000000000000000000081565b5f6103166108a6565b336001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000161461035e576040516282b42960e81b815260040160405180910390fd5b7f000000000000000000000000000000000000000000000000000000000000000067ffffffffffffffff164210156103a95760405163214a077d60e11b815260040160405180910390fd5b6103b1610479565b9050805f036103d35760405163f76aef6560e01b815260040160405180910390fd5b6002805460ff1916600117905561040a7f0000000000000000000000000000000000000000000000000000000000000000826108ce565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167f94b8f3db7a15058159b42796acfbc14f5df444ce4cdbebfed4e9b8c57384da5f8260405161046591815260200190565b60405180910390a261047660015f55565b90565b5f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b031615610534576040516370a0823160e01b81523060048201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa15801561050b573d5f5f3e3d5ffd5b505050506040513d601f19601f8201168201806040525081019061052f9190610b7c565b905090565b504790565b6105416108a6565b336001600160a01b037f00000000000000000000000000000000000000000000000000000000000000001614610589576040516282b42960e81b815260040160405180910390fd5b825f8190036105ab576040516364f8195b60e01b815260040160405180910390fd5b8082146105ce576040516001621398b960e31b0319815260040160405180910390fd5b5f805b82811015610656575f8787838181106105ec576105ec610b93565b90506020020160208101906106019190610bc2565b6001600160a01b0316036106285760405163d92e233d60e01b815260040160405180910390fd5b84848281811061063a5761063a610b93565b905060200201358261064c9190610be2565b91506001016105d1565b5080158061066a5750610667610479565b81115b156106885760405163bcf3a45f60e01b815260040160405180910390fd5b8060015f8282546106999190610be2565b909155505f90505b82811015610719575f8585838181106106bc576106bc610b93565b905060200201351115610711576107118787838181106106de576106de610b93565b90506020020160208101906106f39190610bc2565b86868481811061070557610705610b93565b905060200201356108ce565b6001016106a1565b507f630369d87c4948d78c4dffd62a1f1e7ef2270f9850d549f408c02947c5a20df38686868685604051610751959493929190610c07565b60405180910390a1505061076460015f55565b50505050565b6107726108a6565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610805573415806107ad5750803414155b156107cb57604051632a9ffab760e21b815260040160405180910390fd5b60405134815233907f456edb5481d96832bcf74917319b5a604f2527dc4b06b303b02985853c7357719060200160405180910390a261089a565b34151580610811575080155b1561082f57604051632a9ffab760e21b815260040160405180910390fd5b6108646001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000163330846109a9565b60405181815233907f456edb5481d96832bcf74917319b5a604f2527dc4b06b303b02985853c7357719060200160405180910390a25b6108a360015f55565b50565b60025f54036108c857604051633ee5aeb560e01b815260040160405180910390fd5b60025f55565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610971575f826001600160a01b0316826040515f6040518083038185875af1925050503d805f8114610945576040519150601f19603f3d011682016040523d82523d5f602084013e61094a565b606091505b505090508061096c57604051633d2cec6f60e21b815260040160405180910390fd5b505050565b6109a56001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000168383610a10565b5050565b6040516001600160a01b0384811660248301528381166044830152606482018390526107649186918216906323b872dd906084015b604051602081830303815290604052915060e01b6020820180516001600160e01b038381831617835250505050610a41565b6040516001600160a01b0383811660248301526044820183905261096c91859182169063a9059cbb906064016109de565b5f5f60205f8451602086015f885af180610a60576040513d5f823e3d81fd5b50505f513d91508115610a77578060011415610a84565b6001600160a01b0384163b155b1561076457604051635274afe760e01b81526001600160a01b038516600482015260240160405180910390fd5b5f5f83601f840112610ac1575f5ffd5b50813567ffffffffffffffff811115610ad8575f5ffd5b6020830191508360208260051b8501011115610af2575f5ffd5b9250929050565b5f5f5f5f60408587031215610b0c575f5ffd5b843567ffffffffffffffff811115610b22575f5ffd5b610b2e87828801610ab1565b909550935050602085013567ffffffffffffffff811115610b4d575f5ffd5b610b5987828801610ab1565b95989497509550505050565b5f60208284031215610b75575f5ffd5b5035919050565b5f60208284031215610b8c575f5ffd5b5051919050565b634e487b7160e01b5f52603260045260245ffd5b80356001600160a01b0381168114610bbd575f5ffd5b919050565b5f60208284031215610bd2575f5ffd5b610bdb82610ba7565b9392505050565b80820180821115610c0157634e487b7160e01b5f52601160045260245ffd5b92915050565b606080825281018590525f8660808301825b88811015610c47576001600160a01b03610c3284610ba7565b16825260209283019290910190600101610c19565b5083810360208501528581526001600160fb1b03861115610c66575f5ffd5b8560051b91508187602083013760409390930193909352500160200194935050505056fea2646970667358221220c079e104208c11e75dba0f09574fc22da4a0957424a60ccf53346e298d8d2a5a64736f6c634300081c0033"
  },
  "VirviMilestoneEscrow": {
    "abi": [
      {
        "type": "constructor",
        "inputs": [
          {
            "name": "_client",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_provider",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_arbiter",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_token",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "_milestoneAmounts",
            "type": "uint256[]",
            "internalType": "uint256[]"
          },
          {
            "name": "_safetyValveAfter",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "payable"
      },
      {
        "type": "receive",
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "arbiter",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "client",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "disputed",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "escrowBalance",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "fund",
        "inputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [],
        "stateMutability": "payable"
      },
      {
        "type": "function",
        "name": "milestoneAmounts",
        "inputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "milestoneCount",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "milestoneReleased",
        "inputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [
          {
            "name": "",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "provider",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "raiseDispute",
        "inputs": [],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "refundRemaining",
        "inputs": [],
        "outputs": [
          {
            "name": "amount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "releaseMilestone",
        "inputs": [
          {
            "name": "index",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "resolveDispute",
        "inputs": [
          {
            "name": "providerAmount",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "clientAmount",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "outputs": [],
        "stateMutability": "nonpayable"
      },
      {
        "type": "function",
        "name": "resolved",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "bool",
            "internalType": "bool"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "safetyValveAfter",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint64",
            "internalType": "uint64"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "token",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "address",
            "internalType": "address"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "totalBudget",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "function",
        "name": "totalReleased",
        "inputs": [],
        "outputs": [
          {
            "name": "",
            "type": "uint256",
            "internalType": "uint256"
          }
        ],
        "stateMutability": "view"
      },
      {
        "type": "event",
        "name": "DisputeRaised",
        "inputs": [
          {
            "name": "by",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "DisputeResolved",
        "inputs": [
          {
            "name": "arbiter",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "providerAmount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          },
          {
            "name": "clientAmount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "EscrowFunded",
        "inputs": [
          {
            "name": "from",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "MilestoneReleased",
        "inputs": [
          {
            "name": "index",
            "type": "uint256",
            "indexed": true,
            "internalType": "uint256"
          },
          {
            "name": "provider",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "event",
        "name": "ProviderRefunded",
        "inputs": [
          {
            "name": "client",
            "type": "address",
            "indexed": true,
            "internalType": "address"
          },
          {
            "name": "amount",
            "type": "uint256",
            "indexed": false,
            "internalType": "uint256"
          }
        ],
        "anonymous": false
      },
      {
        "type": "error",
        "name": "AlreadyReleased",
        "inputs": []
      },
      {
        "type": "error",
        "name": "AlreadyResolved",
        "inputs": []
      },
      {
        "type": "error",
        "name": "EscrowDisputed",
        "inputs": []
      },
      {
        "type": "error",
        "name": "EscrowNotDisputed",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InsufficientEscrowBalance",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidMilestoneIndex",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidMilestones",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidResolutionAmounts",
        "inputs": []
      },
      {
        "type": "error",
        "name": "InvalidValue",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NativeTransferFailed",
        "inputs": []
      },
      {
        "type": "error",
        "name": "NoArbiterConfigured",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ReentrancyGuardReentrantCall",
        "inputs": []
      },
      {
        "type": "error",
        "name": "SafeERC20FailedOperation",
        "inputs": [
          {
            "name": "token",
            "type": "address",
            "internalType": "address"
          }
        ]
      },
      {
        "type": "error",
        "name": "Unauthorized",
        "inputs": []
      },
      {
        "type": "error",
        "name": "ZeroAddress",
        "inputs": []
      }
    ],
    "bytecode": "0x6101206040526040516114a63803806114a683398101604081905261002391610269565b60015f556001600160a01b038616158061004457506001600160a01b038516155b156100625760405163d92e233d60e01b815260040160405180910390fd5b81511580610071575060148251115b1561008f5760405163d6befc1960e01b815260040160405180910390fd5b6001600160a01b0380871660805285811660a05284811660c052831660e0526001600160401b038116610100525f805b83518110156101ae578381815181106100da576100da610382565b60200260200101515f036101015760405163d6befc1960e01b815260040160405180910390fd5b600184828151811061011557610115610382565b6020908102919091018101518254600180820185555f948552838520909101919091556002805491820181559092527f405787fa12a823e0f2b7631cc41b3ba8828b3321ca811111fa75cd3aa3bb5ace908204018054601f9092166101000a60ff02199091169055835184908290811061019157610191610382565b6020026020010151826101a49190610396565b91506001016100bf565b5060038190553415610218576001600160a01b038416156101e257604051632a9ffab760e21b815260040160405180910390fd5b60405134815233907f511c3b325f63024e6754176648b89f4bab878b1712366d9bf3729c501dcbad799060200160405180910390a25b505050505050506103bb565b80516001600160a01b038116811461023a575f5ffd5b919050565b634e487b7160e01b5f52604160045260245ffd5b80516001600160401b038116811461023a575f5ffd5b5f5f5f5f5f5f60c0878903121561027e575f5ffd5b61028787610224565b955061029560208801610224565b94506102a360408801610224565b93506102b160608801610224565b60808801519093506001600160401b038111156102cc575f5ffd5b8701601f810189136102dc575f5ffd5b80516001600160401b038111156102f5576102f561023f565b604051600582901b90603f8201601f191681016001600160401b03811182821017156103235761032361023f565b60405291825260208184018101929081018c841115610340575f5ffd5b6020850194505b8385101561036357845180825260209586019590935001610347565b5094506103769250505060a08801610253565b90509295509295509295565b634e487b7160e01b5f52603260045260245ffd5b808201808211156103b557634e487b7160e01b5f52601160045260245ffd5b92915050565b60805160a05160c05160e0516101005161101b61048b5f395f61034301525f818161010f015281816103d701528181610b4301528181610c0b01528181610c7501528181610cb701528181610d7b0152610e2901525f818161040a0152818161072101528181610927015281816109510152610ab601525f81816101f80152818161060a01528181610631015281816106df015281816107dc0152610a4901525f818161024301528181610470015281816106ab01528181610880015281816108a70152610a79015261101b5ff3fe608060405260043610610108575f3560e01c8063bdc84ac311610092578063e11e1b0c11610062578063e11e1b0c1461037e578063e33b7de314610392578063eeafe9da146103a7578063fc0c546a146103c6578063fe25e00a146103f9575f5ffd5b8063bdc84ac3146102eb578063c78da39a1461030a578063ca1d209d1461031f578063d89a657b14610332575f5ffd5b806324454d53116100d857806324454d5314610265578063317debf5146102845780633f6fa655146102a55780636daa2d44146102c35780639e1c0295146102d7575f5ffd5b80630681ca551461019b5780630695c46c146101be578063085d4883146101e7578063109e94cf14610232575f5ffd5b36610197577f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316151580610142575034155b1561016057604051632a9ffab760e21b815260040160405180910390fd5b60405134815233907f511c3b325f63024e6754176648b89f4bab878b1712366d9bf3729c501dcbad799060200160405180910390a2005b5f5ffd5b3480156101a6575f5ffd5b506001545b6040519081526020015b60405180910390f35b3480156101c9575f5ffd5b506005546101d79060ff1681565b60405190151581526020016101b5565b3480156101f2575f5ffd5b5061021a7f000000000000000000000000000000000000000000000000000000000000000081565b6040516001600160a01b0390911681526020016101b5565b34801561023d575f5ffd5b5061021a7f000000000000000000000000000000000000000000000000000000000000000081565b348015610270575f5ffd5b506101d761027f366004610f5e565b61042c565b34801561028f575f5ffd5b506102a361029e366004610f5e565b61045d565b005b3480156102b0575f5ffd5b506005546101d790610100900460ff1681565b3480156102ce575f5ffd5b506102a36106a0565b3480156102e2575f5ffd5b506101ab6107c8565b3480156102f6575f5ffd5b506102a3610305366004610f75565b610914565b348015610315575f5ffd5b506101ab60035481565b6102a361032d366004610f5e565b610b10565b34801561033d575f5ffd5b506103657f000000000000000000000000000000000000000000000000000000000000000081565b60405167ffffffffffffffff90911681526020016101b5565b348015610389575f5ffd5b506101ab610c72565b34801561039d575f5ffd5b506101ab60045481565b3480156103b2575f5ffd5b506101ab6103c1366004610f5e565b610d32565b3480156103d1575f5ffd5b5061021a7f000000000000000000000000000000000000000000000000000000000000000081565b348015610404575f5ffd5b5061021a7f000000000000000000000000000000000000000000000000000000000000000081565b6002818154811061043b575f80fd5b905f5260205f209060209182820401919006915054906101000a900460ff1681565b610465610d51565b336001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016146104ad576040516282b42960e81b815260040160405180910390fd5b60055460ff16156104d15760405163032c197b60e11b815260040160405180910390fd5b600554610100900460ff16156104fa576040516336ab81e160e11b815260040160405180910390fd5b600154811061051c5760405163fdf4d87360e01b815260040160405180910390fd5b6002818154811061052f5761052f610f95565b905f5260205f2090602091828204019190069054906101000a900460ff161561056b576040516331da482760e11b815260040160405180910390fd5b5f6001828154811061057f5761057f610f95565b905f5260205f2001549050610592610c72565b8111156105b2576040516334f5151d60e01b815260040160405180910390fd5b6001600283815481106105c7576105c7610f95565b905f5260205f2090602091828204019190066101000a81548160ff0219169083151502179055508060045f8282546105ff9190610fa9565b9091555061062f90507f000000000000000000000000000000000000000000000000000000000000000082610d79565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316827fc566b56f9fa851c8c74d53c6fae23cd074cf2e73d4ce69107c722ef3c408408d8360405161068b91815260200190565b60405180910390a35061069d60015f55565b50565b336001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016148015906107025750336001600160a01b037f00000000000000000000000000000000000000000000000000000000000000001614155b1561071f576040516282b42960e81b815260040160405180910390fd5b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610766576040516328c4079d60e21b815260040160405180910390fd5b600554610100900460ff161561078f576040516336ab81e160e11b815260040160405180910390fd5b6005805460ff1916600117905560405133907f0b3cd97b16a08a5c77357c276d248827ad32dfd56060f7c55d6255537ba3d962905f90a2565b5f6107d1610d51565b336001600160a01b037f00000000000000000000000000000000000000000000000000000000000000001614610819576040516282b42960e81b815260040160405180910390fd5b600554610100900460ff1615610842576040516336ab81e160e11b815260040160405180910390fd5b61084a610c72565b9050805f0361086c576040516334f5151d60e01b815260040160405180910390fd5b6005805461ff0019166101001790556108a57f000000000000000000000000000000000000000000000000000000000000000082610d79565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03167fa114e167d72235c07d4ab4f58ab8a06ee97327848cdca190887de0719671ae0f8260405161090091815260200190565b60405180910390a261091160015f55565b90565b61091c610d51565b336001600160a01b037f00000000000000000000000000000000000000000000000000000000000000001614158061097b57507f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316155b15610998576040516282b42960e81b815260040160405180910390fd5b60055460ff166109bb57604051632e46a34b60e11b815260040160405180910390fd5b600554610100900460ff16156109e4576040516336ab81e160e11b815260040160405180910390fd5b5f6109ed610c72565b9050806109fa8385610fa9565b14610a18576040516340de04bf60e11b815260040160405180910390fd5b6005805461ffff19166101001790558215610a6e578260045f828254610a3e9190610fa9565b90915550610a6e90507f000000000000000000000000000000000000000000000000000000000000000084610d79565b8115610a9e57610a9e7f000000000000000000000000000000000000000000000000000000000000000083610d79565b60408051848152602081018490526001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016917fd45d961e06565b8dd3d1da8aa5d6bdf1ea1253ebf46c31573e5acd0125f24326910160405180910390a250610b0c60015f55565b5050565b610b18610d51565b600554610100900460ff1615610b41576040516336ab81e160e11b815260040160405180910390fd5b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610bd457341580610b7c5750803414155b15610b9a57604051632a9ffab760e21b815260040160405180910390fd5b60405134815233907f511c3b325f63024e6754176648b89f4bab878b1712366d9bf3729c501dcbad799060200160405180910390a2610c69565b34151580610be0575080155b15610bfe57604051632a9ffab760e21b815260040160405180910390fd5b610c336001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016333084610e50565b60405181815233907f511c3b325f63024e6754176648b89f4bab878b1712366d9bf3729c501dcbad799060200160405180910390a25b61069d60015f55565b5f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b031615610d2d576040516370a0823160e01b81523060048201527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906370a0823190602401602060405180830381865afa158015610d04573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610d289190610fce565b905090565b504790565b60018181548110610d41575f80fd5b5f91825260209091200154905081565b60025f5403610d7357604051633ee5aeb560e01b815260040160405180910390fd5b60025f55565b7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316610e1c575f826001600160a01b0316826040515f6040518083038185875af1925050503d805f8114610df0576040519150601f19603f3d011682016040523d82523d5f602084013e610df5565b606091505b5050905080610e1757604051633d2cec6f60e21b815260040160405180910390fd5b505050565b610b0c6001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000168383610ebd565b6040516001600160a01b038481166024830152838116604483015260648201839052610eb79186918216906323b872dd906084015b604051602081830303815290604052915060e01b6020820180516001600160e01b038381831617835250505050610eee565b50505050565b6040516001600160a01b03838116602483015260448201839052610e1791859182169063a9059cbb90606401610e85565b5f5f60205f8451602086015f885af180610f0d576040513d5f823e3d81fd5b50505f513d91508115610f24578060011415610f31565b6001600160a01b0384163b155b15610eb757604051635274afe760e01b81526001600160a01b038516600482015260240160405180910390fd5b5f60208284031215610f6e575f5ffd5b5035919050565b5f5f60408385031215610f86575f5ffd5b50508035926020909101359150565b634e487b7160e01b5f52603260045260245ffd5b80820180821115610fc857634e487b7160e01b5f52601160045260245ffd5b92915050565b5f60208284031215610fde575f5ffd5b505191905056fea2646970667358221220d59dbf3bb9bbf8783cbe45897aed3d1cd6997636f789e372452115d42248ca4f64736f6c634300081c0033"
  }
} as const
export type VaultArtifactName = keyof typeof VAULT_ARTIFACTS
