/**
 * Minimal hand-written ABIs for the literal-NFT loan surface: InkNftVault
 * (contracts/src/nft/InkNftVault.sol), its pool, its oracle and the collections.
 * Only the calls the page makes are listed.
 */

const view = (name: string, inputs: { name: string; type: string }[], outputs: { name: string; type: string }[]) =>
  ({ type: 'function', name, stateMutability: 'view', inputs, outputs }) as const
const addr = (name: string) => ({ name, type: 'address' }) as const
const u256 = (name: string) => ({ name, type: 'uint256' }) as const
const bool = (name: string) => ({ name, type: 'bool' }) as const

export const nftVaultAbi = [
  view('kind', [], [{ name: '', type: 'uint8' }]),
  view('collection', [], [addr('')]),
  view('token', [], [addr('')]),
  view('pool', [], [addr('')]),
  view('oracle', [], [addr('')]),
  view('depositPaused', [], [bool('')]),
  view('borrowPaused', [], [bool('')]),
  view('maxLtvBps', [], [u256('')]),
  view('liquidationLtvBps', [], [u256('')]),
  view('globalDebtCap', [], [u256('')]),
  view('walletDebtCap', [], [u256('')]),
  view('maxNftsPerWallet', [], [u256('')]),
  view('referenceBps', [], [u256('')]),
  view('totalNfts', [], [u256('')]),
  view('tokenIdsOf', [addr('borrower')], [{ name: '', type: 'uint256[]' }]),
  view('positionCount', [addr('borrower')], [u256('')]),
  view('registeredOwner', [u256('tokenId')], [addr('')]),
  view('collateralValue', [addr('borrower')], [u256('')]),
  view('ltvOf', [addr('borrower')], [u256('')]),
  view('maxBorrow', [addr('borrower')], [u256('')]),
  view('isLiquidatable', [addr('borrower')], [bool('')]),
  view('auctionPrice', [addr('borrower')], [u256('')]),
  {
    type: 'function',
    name: 'auctionOf',
    stateMutability: 'view',
    inputs: [addr('borrower')],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'starter', type: 'address' },
          { name: 'startTime', type: 'uint64' },
          { name: 'startPrice', type: 'uint256' },
          { name: 'floorPrice', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'borrow',
    stateMutability: 'nonpayable',
    inputs: [u256('amount')],
    outputs: [],
  },
  {
    type: 'function',
    name: 'withdrawNft',
    stateMutability: 'nonpayable',
    inputs: [u256('tokenId'), addr('to')],
    outputs: [],
  },
  {
    type: 'function',
    name: 'repayAndCancelAuction',
    stateMutability: 'payable',
    inputs: [addr('borrower')],
    outputs: [u256('repaid')],
  },
  {
    type: 'function',
    name: 'cancelAuction',
    stateMutability: 'nonpayable',
    inputs: [addr('borrower')],
    outputs: [],
  },
] as const

/**
 * The pool behind an NFT vault: debt, repayment and lender supply live here, as in the
 * fungible markets. Lenders deposit ETH for shares and withdraw by shares.
 */
export const nftPoolAbi = [
  view('cash', [], [u256('')]),
  view('totalDebt', [], [u256('')]),
  view('totalAssets', [], [u256('')]),
  view('depositCap', [], [u256('')]),
  view('borrowRatePerSecond', [], [u256('')]),
  view('supplyRatePerSecond', [], [u256('')]),
  view('utilization', [], [u256('')]),
  view('debtOf', [addr('borrower')], [u256('')]),
  view('sharesOf', [addr('lender')], [u256('')]),
  view('convertToAssets', [u256('shares')], [u256('')]),
  view('convertToShares', [u256('assets')], [u256('')]),
  {
    type: 'function',
    name: 'deposit',
    stateMutability: 'payable',
    inputs: [],
    outputs: [u256('shares')],
  },
  {
    type: 'function',
    name: 'withdraw',
    stateMutability: 'nonpayable',
    inputs: [u256('shares'), addr('to')],
    outputs: [u256('assets')],
  },
  {
    type: 'function',
    name: 'repayFor',
    stateMutability: 'payable',
    inputs: [addr('borrower')],
    outputs: [u256('repaid')],
  },
] as const

export const nftOracleAbi = [
  {
    type: 'function',
    name: 'price',
    stateMutability: 'view',
    inputs: [],
    outputs: [u256('wethPerUnit'), bool('safe')],
  },
] as const

/** ERC-721 side of every collection, plus the two eligibility checks. */
export const nftCollectionAbi = [
  view('balanceOf', [addr('owner')], [u256('')]),
  view('ownerOf', [u256('tokenId')], [addr('')]),
  {
    type: 'function',
    name: 'safeTransferFrom',
    stateMutability: 'nonpayable',
    inputs: [addr('from'), addr('to'), u256('tokenId')],
    outputs: [],
  },
] as const

/** WIRED: true for activated NFTs, false for dark (fungible-backed) ones. */
export const wiredCollectionAbi = [view('permanent', [u256('id')], [bool('')])] as const

/** QUOTRON token side: true for hardwired terminals. */
export const quotronTokenAbi = [view('isHardwired', [u256('id')], [bool('')])] as const
