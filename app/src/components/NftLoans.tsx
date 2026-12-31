import { useConnectModal } from '@rainbow-me/rainbowkit'
import { m } from 'framer-motion'
import { useState } from 'react'
import { isAddressEqual, type Address } from 'viem'
import { useAccount, useBalance, useReadContracts, useWriteContract } from 'wagmi'
import { getPublicClient, readContract, simulateContract } from 'wagmi/actions'
import { nftCollectionAbi, nftOracleAbi, nftPoolAbi, nftVaultAbi, quotronTokenAbi, wiredCollectionAbi } from '../abi/nftVault'
import { addressUrl, ink } from '../config/chain'
import { NFT_COLLECTIONS, NFT_CONFIG_PROBLEM, type NftCollection, type NftCollectionId } from '../config/nftLoans'
import { requireInkWallet, wagmiConfig, waitForInkTransaction } from '../config/wagmi'
import { aprFromRate, fmt, fmtBps, fmtEth, fmtWadPct, GAS_RESERVE, maxBig, parseAmount, toInput } from '../lib/format'
import { simulateEstimateAndSend } from '../lib/send'
import {
  auctionState,
  candidateProblem,
  depositBlocker,
  fallBeforeLiquidationBps,
  lenderDepositRoom,
  maxLenderDeposit,
  maxLenderWithdrawal,
  parseTokenId,
  referenceValuePerNft,
  type Candidate,
} from '../lib/nftLoans'
import { EASE_OUT } from '../lib/motion'
import { useTx } from '../lib/useTx'
import { BusyButton } from './BusyButton'
import { Alert, Row } from './Stat'
import { SwitchNetworkButton } from './SwitchNetworkButton'
import { TokenImage } from './TokenImage'


/** Words for each collection, kept in this lazily loaded page so a build without NFT envs ships none of it. */
const COPY: Record<NftCollectionId, { piece: string; pieces: string; eligibility: string; liquidation: string; risk: string }> = {
  wired: {
    piece: 'activated WIRED NFT',
    pieces: 'activated WIRED NFTs',
    eligibility: 'Only activated (permanent) WIRED NFTs count. Dark, fungible-backed ones are rejected by the vault.',
    liquidation:
      'Liquidation claims the NFT rewards, redeems the NFT for exactly 1 WIRED and sells it. Any rarity premium is destroyed: the NFT is valued as fungible.',
    risk: 'WIRED is an upgradeable contract run by another team, which can replace its rules or its transfer validator at any time. That could freeze deposits, returns or liquidation. Most activated WIRED NFTs are staked for rewards and cannot transfer at all until the stake ends.',
  },
  quotron: {
    piece: 'hardwired QUOTRON terminal',
    pieces: 'hardwired QUOTRON terminals',
    eligibility: 'Only hardwired QUOTRON terminals count. Fungible-backed ones are rejected by the vault.',
    liquidation:
      'Hardwiring is irreversible, so a hardwired terminal cannot be converted back. Liquidation sells the exact NFTs in a 3-day Dutch auction in the vault, starting at the reference value and falling to 40% of it. You can repay in full and cancel the auction any time before a sale.',
    risk: 'QUOTRON has a single owner who can pause transfers and upgrade the terminals. A pause freezes deposits, returns and auction settlement alike. The market for hardwired terminals is thin, so an auction can clear well below the reference value.',
  },
  siphon: {
    piece: 'SIPHON creature',
    pieces: 'SIPHON creatures',
    eligibility: 'Every creature in the SIPHON collection counts; it converts at the same rate.',
    liquidation:
      'Liquidation converts each creature back into 0.95 SIPHON (the 5% conversion burn) and sells it. Any rarity premium is destroyed: the creature is valued as fungible.',
    risk: 'The SIPHON collection owner can change its transfer validator, which could freeze deposits, returns or liquidation. SIPHON is priced through two Hookit/Uniswap v4 pools (SIPHON to HKT to ETH) with about 3.97% in combined hook fees.',
  },
}

const ZERO = '0x0000000000000000000000000000000000000000' as Address
const REFETCH_MS = 15_000

/**
 * Literal-NFT collateral loans. Only rendered when at least one collection is configured
 * (VITE_NFT_<COLLECTION>_POOL/_VAULT); without those envs this page and its nav link do
 * not exist, so the live site is unchanged until the markets are deployed and opened.
 */
export function NftLoans({ collectionId }: { collectionId?: NftCollectionId }) {
  const selected = NFT_COLLECTIONS.find((c) => c.id === collectionId) ?? NFT_COLLECTIONS[0]
  return (
    <section className="nft-loans wide" aria-labelledby="nft-loans-title">
      <header className="nft-loans-head">
        <h1 id="nft-loans-title">Borrow against the NFT itself</h1>
        <p>
          Deposit the actual NFT, borrow ETH against it, repay and get the exact same NFT back.
          The NFT stays locked in the vault while the loan is open. Staking PAWN still earns its
          share of protocol fees; the PAWN interest rebate applies to the fungible-token markets,
          not to NFT loans.
        </p>
      </header>
      {NFT_CONFIG_PROBLEM && <Alert kind="err" title="Configuration problem">{NFT_CONFIG_PROBLEM}</Alert>}
      {NFT_COLLECTIONS.length > 1 && (
        <nav className="tabs nft-loans-tabs" aria-label="NFT collection">
          {NFT_COLLECTIONS.map((c) => (
            <a key={c.id} href={`#nft-loans/${c.id}`} aria-current={c.id === selected.id ? 'page' : undefined}>
              {c.symbol}
            </a>
          ))}
        </nav>
      )}
      <NftMarket key={selected.id} collection={selected} />
    </section>
  )
}

function NftMarket({ collection: c }: { collection: NftCollection }) {
  const copy = COPY[c.id]
  const { pool, vault } = c.contracts!
  const { address, chainId, isConnected } = useAccount()
  const wrongChain = isConnected && chainId !== ink.id
  const { openConnectModal } = useConnectModal()
  const { writeContractAsync } = useWriteContract()
  const [tokenIdInput, setTokenIdInput] = useState('')
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [borrowInput, setBorrowInput] = useState('')
  const [repayInput, setRepayInput] = useState('')
  const [lendInput, setLendInput] = useState('')
  const [takeOutInput, setTakeOutInput] = useState('')
  const [takeOutAll, setTakeOutAll] = useState(false)

  const vaultCall = { address: vault, abi: nftVaultAbi, chainId: ink.id } as const
  const poolCall = { address: pool, abi: nftPoolAbi, chainId: ink.id } as const
  const who = address ?? ZERO

  const reads = useReadContracts({
    allowFailure: true,
    contracts: [
      { ...vaultCall, functionName: 'kind' },
      { ...vaultCall, functionName: 'collection' },
      { ...vaultCall, functionName: 'token' },
      { ...vaultCall, functionName: 'pool' },
      { ...vaultCall, functionName: 'oracle' },
      { ...vaultCall, functionName: 'depositPaused' },
      { ...vaultCall, functionName: 'borrowPaused' },
      { ...vaultCall, functionName: 'maxLtvBps' },
      { ...vaultCall, functionName: 'liquidationLtvBps' },
      { ...vaultCall, functionName: 'globalDebtCap' },
      { ...vaultCall, functionName: 'walletDebtCap' },
      { ...vaultCall, functionName: 'maxNftsPerWallet' },
      { ...vaultCall, functionName: 'referenceBps' },
      { ...vaultCall, functionName: 'totalNfts' },
      { ...poolCall, functionName: 'cash' },
      { ...poolCall, functionName: 'totalDebt' },
      { ...poolCall, functionName: 'depositCap' },
      { ...poolCall, functionName: 'borrowRatePerSecond' },
      { address: c.oracle, abi: nftOracleAbi, chainId: ink.id, functionName: 'price' },
      { ...vaultCall, functionName: 'tokenIdsOf', args: [who] },
      { ...vaultCall, functionName: 'collateralValue', args: [who] },
      { ...vaultCall, functionName: 'ltvOf', args: [who] },
      { ...vaultCall, functionName: 'maxBorrow', args: [who] },
      { ...vaultCall, functionName: 'isLiquidatable', args: [who] },
      { ...vaultCall, functionName: 'auctionOf', args: [who] },
      { ...vaultCall, functionName: 'auctionPrice', args: [who] },
      { ...poolCall, functionName: 'debtOf', args: [who] },
      { address: c.collection, abi: nftCollectionAbi, chainId: ink.id, functionName: 'balanceOf', args: [who] },
      { ...poolCall, functionName: 'totalAssets' },
      { ...poolCall, functionName: 'supplyRatePerSecond' },
      { ...poolCall, functionName: 'utilization' },
      { ...poolCall, functionName: 'sharesOf', args: [who] },
    ],
    query: { refetchInterval: REFETCH_MS },
  })
  const eth = useBalance({ address, chainId: ink.id, query: { enabled: !!address, refetchInterval: REFETCH_MS } })
  // What the lender shares are worth now, interest included; priced by the pool itself.
  const lenderSharesRead = reads.data?.[31] as { status: string; result?: bigint } | undefined
  const lenderShares = lenderSharesRead?.status === 'success' ? lenderSharesRead.result : undefined
  const suppliedRead = useReadContracts({
    allowFailure: true,
    contracts: [{ ...poolCall, functionName: 'convertToAssets', args: [lenderShares ?? 0n] }],
    query: { enabled: !!address && lenderShares !== undefined, refetchInterval: REFETCH_MS },
  })
  const suppliedResult = suppliedRead.data?.[0] as { status: string; result?: bigint } | undefined
  const supplied = suppliedResult?.status === 'success' ? suppliedResult.result : undefined
  const tx = useTx({
    mode: 'chain',
    wait: waitForInkTransaction,
    refresh: () => Promise.all([reads.refetch(), suppliedRead.refetch(), eth.refetch()]),
  })
  const { busy, progress } = tx

  const result = <T,>(i: number): T | undefined => {
    const r = reads.data?.[i] as { status: string; result?: T } | undefined
    return r?.status === 'success' ? r.result : undefined
  }
  const kind = result<number>(0)
  const vaultCollection = result<Address>(1)
  const vaultToken = result<Address>(2)
  const vaultPool = result<Address>(3)
  const vaultOracle = result<Address>(4)
  const depositPaused = result<boolean>(5)
  const borrowPaused = result<boolean>(6)
  const maxLtvBps = result<bigint>(7)
  const liquidationLtvBps = result<bigint>(8)
  const globalDebtCap = result<bigint>(9)
  const walletDebtCap = result<bigint>(10)
  const maxNftsPerWallet = result<bigint>(11)
  const referenceBps = result<bigint>(12)
  const totalNfts = result<bigint>(13)
  const poolCash = result<bigint>(14)
  const poolDebt = result<bigint>(15)
  const poolDepositCap = result<bigint>(16)
  const borrowRate = result<bigint>(17)
  const oracle = result<readonly [bigint, boolean]>(18)
  const tokenIds = result<readonly bigint[]>(19)
  const collateralValue = result<bigint>(20)
  const ltvBps = result<bigint>(21)
  const maxBorrow = result<bigint>(22)
  const liquidatable = result<boolean>(23)
  const auction = result<{ starter: Address; startTime: bigint; startPrice: bigint; floorPrice: bigint }>(24)
  const auctionPriceNow = result<bigint>(25)
  const debt = result<bigint>(26)
  const walletNfts = result<bigint>(27)
  const poolTotalAssets = result<bigint>(28)
  const supplyRate = result<bigint>(29)
  const utilization = result<bigint>(30)
  const shares = result<bigint>(31)

  const configMatches =
    kind !== undefined &&
    vaultCollection !== undefined &&
    vaultToken !== undefined &&
    vaultPool !== undefined &&
    vaultOracle !== undefined &&
    kind === c.kind &&
    isAddressEqual(vaultCollection, c.collection) &&
    isAddressEqual(vaultToken, c.token) &&
    isAddressEqual(vaultPool, pool) &&
    isAddressEqual(vaultOracle, c.oracle)
  const configKnown = kind !== undefined && vaultCollection !== undefined
  const positionCount = tokenIds === undefined ? undefined : BigInt(tokenIds.length)
  const blocker = depositBlocker({ depositPaused, debt, positionCount, maxNftsPerWallet })
  const perNft =
    oracle && referenceBps !== undefined ? referenceValuePerNft(oracle[0], referenceBps) : undefined
  const fall =
    debt !== undefined && collateralValue !== undefined && liquidationLtvBps !== undefined
      ? fallBeforeLiquidationBps({ debt, collateralValue, liquidationLtvBps })
      : undefined
  const nowSeconds = BigInt(Math.floor(Date.now() / 1000))
  const auctionNow = auction ? auctionState(auction.startTime, nowSeconds) : undefined
  const auctionLive = !!auctionNow?.live
  const notOpen = depositPaused === true && borrowPaused === true && debt === 0n

  const send = async (
    label: string,
    call: Parameters<typeof simulateContract>[1] | (() => Promise<Parameters<typeof simulateContract>[1]>),
  ) => {
    if (!address || wrongChain || !configMatches) return false
    return tx.run(label, async () => {
      requireInkWallet(address)
      // A resolver reads fresh state first (for example the shares behind an ETH amount);
      // the call itself is still simulated before anything is signed.
      const resolved = typeof call === 'function' ? await call() : call
      const full = { ...resolved, account: address, chainId: ink.id }
      return simulateEstimateAndSend({
        simulate: () => simulateContract(wagmiConfig, full),
        estimateGas: () => getPublicClient(wagmiConfig, { chainId: ink.id }).estimateContractGas(full),
        beforeWrite: () => requireInkWallet(address),
        write: (gas) => writeContractAsync({ ...full, gas }),
      })
    })
  }

  /** Verify one tokenId on-chain: exists, sits in this wallet, is the right kind, unregistered. */
  const checkCandidate = async () => {
    const tokenId = parseTokenId(tokenIdInput)
    if (tokenId === undefined || !address) return
    setCandidates((list) => [...list.filter((x) => x.tokenId !== tokenId), { tokenId, state: 'checking' }])
    setTokenIdInput('')
    let state: Candidate['state'] = 'eligible'
    try {
      const owner = await readContract(wagmiConfig, {
        address: c.collection,
        abi: nftCollectionAbi,
        chainId: ink.id,
        functionName: 'ownerOf',
        args: [tokenId],
      })
      if (!isAddressEqual(owner, address)) {
        state = 'not-owned'
      } else {
        const registered = await readContract(wagmiConfig, {
          ...vaultCall,
          functionName: 'registeredOwner',
          args: [tokenId],
        })
        if (registered !== ZERO) state = 'already-registered'
        else if (c.id === 'wired') {
          const permanent = await readContract(wagmiConfig, {
            address: c.collection,
            abi: wiredCollectionAbi,
            chainId: ink.id,
            functionName: 'permanent',
            args: [tokenId],
          })
          if (!permanent) state = 'wrong-kind'
        } else if (c.id === 'quotron') {
          const hardwired = await readContract(wagmiConfig, {
            address: c.token,
            abi: quotronTokenAbi,
            chainId: ink.id,
            functionName: 'isHardwired',
            args: [tokenId],
          })
          if (!hardwired) state = 'wrong-kind'
        }
      }
    } catch {
      state = 'not-found'
    }
    setCandidates((list) => list.map((x) => (x.tokenId === tokenId ? { tokenId, state } : x)))
  }

  const deposit = async (tokenId: bigint) => {
    if (!address) return
    const ok = await send(`Deposit ${c.symbol} #${tokenId.toString()}`, {
      address: c.collection,
      abi: nftCollectionAbi,
      functionName: 'safeTransferFrom',
      args: [address, vault, tokenId],
    } as Parameters<typeof simulateContract>[1])
    if (ok) setCandidates((list) => list.filter((x) => x.tokenId !== tokenId))
  }

  const borrowAmount = parseAmount(borrowInput)
  const borrowProblem =
    borrowInput.trim() && borrowAmount === undefined
      ? 'Enter a valid ETH amount.'
      : borrowAmount !== undefined && maxBorrow !== undefined && borrowAmount > maxBorrow
        ? `At most ${fmtEth(maxBorrow)} can be borrowed against this position right now.`
        : undefined
  const canBorrow =
    !busy && configMatches && borrowPaused === false && !auctionLive && oracle?.[1] === true &&
    borrowAmount !== undefined && borrowAmount > 0n && !borrowProblem && maxBorrow !== undefined

  const repayAmount = parseAmount(repayInput)
  const repayProblem =
    repayInput.trim() && repayAmount === undefined
      ? 'Enter a valid ETH amount.'
      : repayAmount !== undefined && eth.data && repayAmount > eth.data.value
        ? 'This amount exceeds your ETH balance.'
        : undefined
  const canRepay =
    !busy && configMatches && debt !== undefined && debt > 0n &&
    repayAmount !== undefined && repayAmount > 0n && !repayProblem

  // Lender supply, mirroring the fungible markets: a zero deposit cap closes lending, a
  // full pool or an unsafe price stops new ETH (loans cannot be secured or sold then),
  // and taking ETH out is never paused, only limited by the free cash.
  const lendClosed = poolDepositCap === 0n
  const depositRoom =
    poolDepositCap !== undefined && poolTotalAssets !== undefined && poolDebt !== undefined
      ? lenderDepositRoom({ depositCap: poolDepositCap, totalAssets: poolTotalAssets, totalDebt: poolDebt })
      : undefined
  const lendFull = !lendClosed && depositRoom !== undefined && depositRoom < 10n ** 15n
  const lendUnsafe = oracle !== undefined && !oracle[1]
  const maxLend =
    poolDepositCap !== undefined && poolTotalAssets !== undefined && poolDebt !== undefined && eth.data
      ? maxLenderDeposit({
          depositCap: poolDepositCap,
          totalAssets: poolTotalAssets,
          totalDebt: poolDebt,
          available: maxBig(0n, eth.data.value - GAS_RESERVE),
        })
      : undefined
  const lendAmount = parseAmount(lendInput)
  let lendProblem: string | undefined
  if (lendInput.trim() && lendAmount === undefined) lendProblem = 'Enter a valid ETH amount.'
  else if (lendAmount !== undefined && eth.data && !lendClosed && !lendFull) {
    if (lendAmount > eth.data.value) lendProblem = `You have ${fmtEth(eth.data.value)} in your wallet.`
    else if (lendAmount + GAS_RESERVE / 10n > eth.data.value)
      lendProblem = 'Keep at least 0.0001 ETH in your wallet for network fees.'
    else if (depositRoom !== undefined && lendAmount > depositRoom)
      lendProblem = `The pool only has room for ${fmtEth(depositRoom)} more.`
  }
  const canLend =
    !busy && configMatches && !lendClosed && !lendFull && !lendUnsafe &&
    lendAmount !== undefined && lendAmount > 0n && !lendProblem && depositRoom !== undefined

  const takeOutMax =
    supplied !== undefined && poolCash !== undefined && poolDebt !== undefined
      ? maxLenderWithdrawal({ supplied, cash: poolCash, totalDebt: poolDebt })
      : undefined
  const takeOutAmount = parseAmount(takeOutInput)
  let takeOutProblem: string | undefined
  if (takeOutInput.trim() && takeOutAmount === undefined) takeOutProblem = 'Enter a valid ETH amount.'
  else if (takeOutAmount !== undefined && supplied !== undefined && poolCash !== undefined) {
    if (takeOutAmount > supplied) takeOutProblem = `You have ${fmtEth(supplied)} here.`
    else if (takeOutAmount > poolCash)
      takeOutProblem = `Only ${fmtEth(poolCash)} can be taken out right now, because the rest is lent out. Try less, or come back later.`
  }
  const canTakeOut =
    !busy && configMatches && shares !== undefined && shares > 0n &&
    takeOutAmount !== undefined && takeOutAmount > 0n && !takeOutProblem

  /** Withdraw by shares, as the pool expects: all of them, or the shares behind the amount, read fresh. */
  const takeOut = async () => {
    if (!address || takeOutAmount === undefined) return
    const ok = await send(`Take ETH out of the ${c.symbol} NFT pool`, async () => {
      const sharesOut = takeOutAll
        ? await readContract(wagmiConfig, { ...poolCall, functionName: 'sharesOf', args: [address] })
        : await readContract(wagmiConfig, { ...poolCall, functionName: 'convertToShares', args: [takeOutAmount] })
      if (sharesOut === 0n) throw new Error('That amount is too small to withdraw.')
      return { ...poolCall, functionName: 'withdraw', args: [sharesOut, address] } as Parameters<
        typeof simulateContract
      >[1]
    })
    if (ok) {
      setTakeOutInput('')
      setTakeOutAll(false)
    }
  }

  return (
    <m.div
      className="nft-market"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: EASE_OUT }}
    >
      <header className="nft-market-head">
        <h2 className="nft-market-title">
          <TokenImage market={c.id} />
          {c.symbol} NFT loans
        </h2>
        <span className="nft-market-links">
          <a href={addressUrl(vault)} target="_blank" rel="noreferrer">Vault</a>
          <a href={addressUrl(pool)} target="_blank" rel="noreferrer">Pool</a>
          <a href={addressUrl(c.collection)} target="_blank" rel="noreferrer">Collection</a>
        </span>
      </header>

      {configKnown && !configMatches && (
        <Alert kind="err" title="Configuration problem">
          This site does not match the deployed {c.symbol} NFT contracts, so nothing can be sent.
        </Alert>
      )}
      {notOpen && (
        <p className="notice">
          This market is not open yet. Deposits and borrows are paused on-chain; it opens gradually.
        </p>
      )}
      {reads.isError && (
        <p className="notice" role="status">Some market data is unavailable. Retrying every few seconds.</p>
      )}
      {oracle && !oracle[1] && (
        <p className="notice">The {c.symbol} price is not safe right now, so new borrows are blocked. Repaying and withdrawing a debt-free NFT still work.</p>
      )}
      {liquidatable && (
        <Alert kind="err" title="This position can be liquidated">
          The debt is past the liquidation limit. Repay or add collateral now.
        </Alert>
      )}
      {auction && auction.startTime > 0n && (
        <Alert kind="warn" title={auctionLive ? 'Auction live for this position' : 'Auction ended without a sale'}>
          {auctionLive ? (
            <>
              Your {copy.pieces} are being auctioned. Current price{' '}
              {auctionPriceNow === undefined ? '—' : fmtEth(auctionPriceNow)}, falling to{' '}
              {fmtEth(auction.floorPrice)} by {new Date(Number(auctionNow!.endsAt) * 1000).toLocaleString()}.
              Repaying the full debt cancels the auction and keeps your NFTs. Adding more collateral is also
              allowed and can restore the position.
            </>
          ) : (
            <>The auction expired unsold. It can be restarted lower while the position stays liquidatable. Repaying the full debt cancels it.</>
          )}
        </Alert>
      )}

      <div className="nft-market-grid">
        <section className="position-card" aria-labelledby={`nft-${c.id}-terms`}>
          <header><h3 id={`nft-${c.id}-terms`}>Terms, read from the contracts</h3></header>
          <Row label="Reference value per NFT" value={perNft === undefined ? '—' : fmtEth(perNft)} />
          <Row label="Borrow up to" value={maxLtvBps === undefined ? '—' : `${fmtBps(maxLtvBps, 0)} of the value`} />
          <Row label="Liquidation at" value={liquidationLtvBps === undefined ? '—' : `${fmtBps(liquidationLtvBps, 0)} of the value`} />
          <Row label="Borrow rate today" value={borrowRate === undefined ? '—' : `${fmtWadPct(aprFromRate(borrowRate))} a year`} />
          <Row label="ETH available to borrow" value={poolCash === undefined ? '—' : fmtEth(poolCash)} />
          <Row label="Loans in this market" value={poolDebt === undefined ? '—' : fmtEth(poolDebt)} />
          <Row
            label="Caps"
            value={
              globalDebtCap === undefined || walletDebtCap === undefined || maxNftsPerWallet === undefined
                ? '—'
                : `${fmtEth(globalDebtCap)} total, ${fmtEth(walletDebtCap)} per wallet, ${maxNftsPerWallet.toString()} NFTs per wallet`
            }
          />
          <Row label="NFTs locked here" value={totalNfts === undefined ? '—' : totalNfts.toString()} />
          <Row label="Lender deposit cap" value={poolDepositCap === undefined ? '—' : fmtEth(poolDepositCap)} />
          <p className="hint">{copy.eligibility}</p>
          <p className="hint">{copy.liquidation}</p>
          <p className="hint">{copy.risk}</p>
          <p className="hint">
            Deposit only through this page. It uses <code>safeTransferFrom</code>, which registers the NFT
            as your collateral. A plain transfer registers nothing, earns no borrowing power, and can only
            be recovered by the protocol owner.
          </p>
        </section>

        <section className="position-card" aria-labelledby={`nft-${c.id}-deposit`}>
          <header><h3 id={`nft-${c.id}-deposit`}>Deposit a {copy.piece}</h3></header>
          <p className="hint">
            The collections are not enumerable on-chain, so enter a token id and this page verifies it
            on-chain: that it exists, sits in your wallet, is the right kind, and is not already deposited.
          </p>
          {blocker && isConnected && !wrongChain && <p className="notice">{blocker}</p>}
          {isConnected && !wrongChain && walletNfts === 0n && (
            <p className="hint">
              This wallet holds no {c.symbol} NFTs. Connect the wallet that holds your {copy.piece}, then enter
              its token id below.
            </p>
          )}
          <div className="nft-field">
            <label className="field-label" htmlFor={`nft-${c.id}-tokenid`}>Token id</label>
            <div className="amount">
              <input
                id={`nft-${c.id}-tokenid`}
                inputMode="numeric"
                autoComplete="off"
                placeholder="e.g. 2225"
                value={tokenIdInput}
                disabled={busy || !isConnected || wrongChain}
                onChange={(e) => setTokenIdInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void checkCandidate()}
              />
              <span className="amount-unit">#{c.symbol}</span>
            </div>
            {tokenIdInput.trim() && parseTokenId(tokenIdInput) === undefined && (
              <p className="problem">Enter a plain token id, digits only.</p>
            )}
            <BusyButton
              className="btn btn-block"
              pending={false}
              disabled={busy || !isConnected || wrongChain || parseTokenId(tokenIdInput) === undefined}
              onClick={() => void checkCandidate()}
            >
              Check this NFT
            </BusyButton>
          </div>
          {candidates.length > 0 && (
            <ul className="nft-candidates">
              {candidates.map(({ tokenId, state }) => {
                const problem = candidateProblem(state, copy.piece)
                return (
                  <li key={tokenId.toString()}>
                    <div>
                      <strong>{c.symbol} #{tokenId.toString()}</strong>
                      <span>{state === 'checking' ? 'Checking on-chain…' : state === 'eligible' ? 'Eligible collateral' : problem}</span>
                    </div>
                    {state === 'eligible' ? (
                      <BusyButton
                        className="btn"
                        pending={progress?.label === `Deposit ${c.symbol} #${tokenId.toString()}`}
                        disabled={busy || !configMatches || !!blocker}
                        onClick={() => void deposit(tokenId)}
                      >
                        Deposit
                      </BusyButton>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-quiet"
                        disabled={busy || state === 'checking'}
                        onClick={() => setCandidates((list) => list.filter((x) => x.tokenId !== tokenId))}
                      >
                        Remove
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <p className="hint">
            Whole-position liquidation: if the loan passes the liquidation limit, every NFT in this
            position is converted or auctioned together. Do not deposit a piece you cannot lose.
            Repay in full and each NFT returns exactly as deposited.
          </p>
        </section>

        <section className="position-card" aria-labelledby={`nft-${c.id}-position`}>
          <header><h3 id={`nft-${c.id}-position`}>Your position</h3></header>
          {!isConnected ? (
            <>
              <p className="hint">Connect a wallet to see your {copy.pieces} and your loan.</p>
              <button type="button" className="btn btn-block" disabled={busy} onClick={openConnectModal}>
                Connect wallet
              </button>
            </>
          ) : wrongChain ? (
            <SwitchNetworkButton className="btn btn-block" />
          ) : (
            <>
              <Row label={`${c.symbol} NFTs in your wallet`} value={walletNfts === undefined ? '—' : walletNfts.toString()} />
              <Row
                label="Locked as collateral"
                value={tokenIds === undefined ? '—' : tokenIds.length === 0 ? 'none' : tokenIds.map((id) => `#${id.toString()}`).join(', ')}
              />
              <Row label="Collateral value" value={collateralValue === undefined ? '—' : fmtEth(collateralValue)} />
              <Row label="You owe" value={debt === undefined ? '—' : fmtEth(debt, 6)} />
              <Row label="Loan to value" value={debt === 0n ? '—' : ltvBps === undefined ? '—' : fmtBps(ltvBps)} />
              {fall !== undefined && debt !== undefined && debt > 0n && (
                <Row label="Value can fall before liquidation" value={fmtBps(fall, 0)} />
              )}
              <Row label="You can still borrow" value={maxBorrow === undefined ? '—' : fmtEth(maxBorrow)} />

              {tokenIds && tokenIds.length > 0 && (
                <div className="nft-actions">
                  {tokenIds.map((tokenId) => (
                    <BusyButton
                      key={tokenId.toString()}
                      className="btn btn-quiet"
                      pending={progress?.label === `Withdraw ${c.symbol} #${tokenId.toString()}`}
                      disabled={busy || !configMatches || auctionLive}
                      onClick={() =>
                        void send(`Withdraw ${c.symbol} #${tokenId.toString()}`, {
                          ...vaultCall,
                          functionName: 'withdrawNft',
                          args: [tokenId, address],
                        } as Parameters<typeof simulateContract>[1])
                      }
                    >
                      Withdraw #{tokenId.toString()} — the same NFT back
                    </BusyButton>
                  ))}
                </div>
              )}

              <div className="nft-field">
                <label className="field-label" htmlFor={`nft-${c.id}-borrow`}>
                  Borrow ETH
                  {maxBorrow !== undefined && maxBorrow > 0n && (
                    <button type="button" className="nft-max" disabled={busy} onClick={() => setBorrowInput(toInput(maxBorrow))}>
                      Max {fmtEth(maxBorrow)}
                    </button>
                  )}
                </label>
                <div className="amount">
                  <input
                    id={`nft-${c.id}-borrow`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0"
                    value={borrowInput}
                    disabled={busy || borrowPaused !== false}
                    onChange={(e) => setBorrowInput(e.target.value)}
                    aria-invalid={!!borrowProblem}
                  />
                  <span className="amount-unit">ETH</span>
                </div>
                {borrowPaused && <p className="hint">Borrowing is paused in this market right now.</p>}
                {borrowProblem && <p className="problem">{borrowProblem}</p>}
                <BusyButton
                  className="btn btn-block"
                  pending={progress?.label === `Borrow against ${c.symbol} NFT`}
                  disabled={!canBorrow}
                  onClick={() =>
                    void send(`Borrow against ${c.symbol} NFT`, {
                      ...vaultCall,
                      functionName: 'borrow',
                      args: [borrowAmount],
                    } as Parameters<typeof simulateContract>[1]).then((ok) => ok && setBorrowInput(''))
                  }
                >
                  Borrow ETH
                </BusyButton>
              </div>

              {debt !== undefined && debt > 0n && (
                <div className="nft-field">
                  <label className="field-label" htmlFor={`nft-${c.id}-repay`}>
                    Repay ETH
                    <button
                      type="button"
                      className="nft-max"
                      disabled={busy}
                      onClick={() => setRepayInput(toInput(debt + debt / 1000n + 1n))}
                    >
                      Repay all
                    </button>
                  </label>
                  <div className="amount">
                    <input
                      id={`nft-${c.id}-repay`}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={repayInput}
                      disabled={busy}
                      onChange={(e) => setRepayInput(e.target.value)}
                      aria-invalid={!!repayProblem}
                    />
                    <span className="amount-unit">ETH</span>
                  </div>
                  <p className="hint">
                    Wallet balance {eth.data ? fmtEth(eth.data.value) : '—'}. Overpaying is refunded.
                    {auctionLive ? ' Repaying in full also cancels the auction.' : ''}
                  </p>
                  {repayProblem && <p className="problem">{repayProblem}</p>}
                  <BusyButton
                    className="btn btn-block"
                    pending={progress?.label === `Repay ${c.symbol} NFT loan`}
                    disabled={!canRepay}
                    onClick={() =>
                      void send(`Repay ${c.symbol} NFT loan`, {
                        ...(auctionLive
                          ? { ...vaultCall, functionName: 'repayAndCancelAuction', args: [address] }
                          : { ...poolCall, functionName: 'repayFor', args: [address] }),
                        value: repayAmount,
                      } as Parameters<typeof simulateContract>[1]).then((ok) => ok && setRepayInput(''))
                    }
                  >
                    Repay ETH
                  </BusyButton>
                </div>
              )}
            </>
          )}
        </section>

        <section className="position-card" aria-labelledby={`nft-${c.id}-lend`}>
          <header><h3 id={`nft-${c.id}-lend`}>Lend ETH to this market</h3></header>
          <p className="hint">
            Lenders supply the ETH that {c.symbol} NFT borrowers draw on, and earn the borrow
            interest. Without lender ETH in the pool there is nothing to borrow.
          </p>
          <Row label="Total supplied by lenders" value={poolTotalAssets === undefined ? '—' : fmtEth(poolTotalAssets)} />
          <Row
            label="Lent out"
            value={
              poolDebt === undefined || utilization === undefined
                ? '—'
                : `${fmtEth(poolDebt)} (${fmtWadPct(utilization, 0)})`
            }
          />
          <Row label="Free to take out" value={poolCash === undefined ? '—' : fmtEth(poolCash)} />
          <Row label="Lenders earn today" value={supplyRate === undefined ? '—' : `${fmtWadPct(aprFromRate(supplyRate))} a year`} />
          <Row
            label="Room under the deposit cap"
            value={depositRoom === undefined || poolDepositCap === undefined ? '—' : `${fmtEth(depositRoom)} of ${fmtEth(poolDepositCap)}`}
          />
          {!isConnected ? (
            <>
              <p className="hint">Connect a wallet to lend ETH to this pool or take yours out.</p>
              <button type="button" className="btn btn-block" disabled={busy} onClick={openConnectModal}>
                Connect wallet
              </button>
            </>
          ) : wrongChain ? (
            <SwitchNetworkButton className="btn btn-block" />
          ) : (
            <>
              <Row label="Your ETH here, with interest" value={supplied === undefined ? '—' : fmtEth(supplied)} />
              <Row label="Your pool shares" value={shares === undefined ? '—' : fmt(shares)} />

              <div className="nft-field">
                <label className="field-label" htmlFor={`nft-${c.id}-lend-amount`}>
                  Lend ETH
                  {maxLend !== undefined && maxLend > 0n && !lendClosed && !lendFull && !lendUnsafe && (
                    <button type="button" className="nft-max" disabled={busy} onClick={() => setLendInput(toInput(maxLend))}>
                      Max {fmtEth(maxLend)}
                    </button>
                  )}
                </label>
                <div className="amount">
                  <input
                    id={`nft-${c.id}-lend-amount`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0"
                    value={lendInput}
                    disabled={busy || lendClosed || lendFull || lendUnsafe}
                    onChange={(e) => setLendInput(e.target.value)}
                    aria-invalid={!!lendProblem}
                  />
                  <span className="amount-unit">ETH</span>
                </div>
                <p className="hint">Wallet balance {eth.data ? fmtEth(eth.data.value) : '—'}.</p>
                {lendClosed && <p className="notice">Lending is not open yet: the pool deposit cap is zero.</p>}
                {!lendClosed && lendUnsafe && (
                  <p className="notice">
                    The {c.symbol} price is not safe right now, so loans cannot be secured or sold.
                    Lending is closed until it is. You can take your ETH out as usual.
                  </p>
                )}
                {!lendClosed && !lendUnsafe && lendFull && (
                  <p className="notice">The pool is full right now. You can still take your ETH out.</p>
                )}
                {lendProblem && <p className="problem">{lendProblem}</p>}
                <BusyButton
                  className="btn btn-block"
                  pending={progress?.label === `Lend ETH to the ${c.symbol} NFT pool`}
                  disabled={!canLend}
                  onClick={() =>
                    void send(`Lend ETH to the ${c.symbol} NFT pool`, {
                      ...poolCall,
                      functionName: 'deposit',
                      value: lendAmount,
                    } as Parameters<typeof simulateContract>[1]).then((ok) => ok && setLendInput(''))
                  }
                >
                  Lend {lendAmount && !lendProblem ? fmtEth(lendAmount) : 'ETH'}
                </BusyButton>
              </div>

              {shares !== undefined && shares > 0n && (
                <div className="nft-field">
                  <label className="field-label" htmlFor={`nft-${c.id}-takeout`}>
                    Take out ETH
                    {takeOutMax !== undefined && takeOutMax > 0n && (
                      <button
                        type="button"
                        className="nft-max"
                        disabled={busy}
                        onClick={() => {
                          setTakeOutInput(toInput(takeOutMax))
                          setTakeOutAll(supplied !== undefined && takeOutMax >= supplied)
                        }}
                      >
                        Max {fmtEth(takeOutMax)}
                      </button>
                    )}
                  </label>
                  <div className="amount">
                    <input
                      id={`nft-${c.id}-takeout`}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      value={takeOutInput}
                      disabled={busy}
                      onChange={(e) => {
                        setTakeOutInput(e.target.value)
                        setTakeOutAll(supplied !== undefined && e.target.value === toInput(supplied))
                      }}
                      aria-invalid={!!takeOutProblem}
                    />
                    <span className="amount-unit">ETH</span>
                  </div>
                  <p className="hint">
                    Taking out is never paused; it is limited only by the ETH free in the pool.
                    {poolCash !== undefined && supplied !== undefined && poolCash < supplied
                      ? ' Part of your ETH is lent out right now, so not all of it can leave yet.'
                      : ''}
                  </p>
                  {takeOutProblem && <p className="problem">{takeOutProblem}</p>}
                  <BusyButton
                    className="btn btn-block"
                    pending={progress?.label === `Take ETH out of the ${c.symbol} NFT pool`}
                    disabled={!canTakeOut}
                    onClick={() => void takeOut()}
                  >
                    Take out {takeOutAmount && !takeOutProblem ? fmtEth(takeOutAmount) : 'ETH'}
                  </BusyButton>
                </div>
              )}
            </>
          )}
          <p className="hint">
            <strong>You can lose money.</strong> If {c.symbol} NFT loans cannot be covered by
            liquidation, lenders take the loss. If most of the ETH is lent out, you may have to
            wait to take yours. The rate rises when people borrow and falls when they repay or lend.
          </p>
        </section>
      </div>
    </m.div>
  )
}
