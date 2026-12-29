# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Borrowers:** people holding WIRED, QUOTRON or SIPHON tokens on Ink who want ETH now without selling. They leave tokens as collateral and take ETH. The SIPHON market is deployed closed/paused and opens gradually; only the fungible SIPHON coin is collateral, never the creature ERC-721.
- **Lenders:** people with ETH on Ink who supply a pool and earn the interest borrowers pay.
- Borrowers and lenders carry equal weight (confirmed by the owner, 2026-12-29).
- **Secondary:** PAWN holders who stake for an interest discount and a share of protocol fee revenue.

## Product Purpose

Inkpawn is a lending market on Ink mainnet (chain 57073). Borrowers deposit the tokens tied to an NFT collection and borrow ETH against them; lenders supply that ETH and earn the interest. Success is a borrower getting ETH without selling, and a lender understanding the rate and the risk before supplying.

## Positioning

The collateral is the token side of a 404-style collection (1 token = 1 NFT), never the NFT itself, so fractions of a token work as collateral. Each collection has its own isolated pool: a loss in one market never reaches lenders in another.

## Operating Context

- Wallet-connected dApp (RainbowKit / wagmi) used on desktop and mobile browsers.
- Reads live protocol data from a public Ink RPC without a wallet; forms work as simulators until a wallet connects.
- Falls back to a clearly labelled demo dataset when no contract addresses are configured.
- In-app docs at `#docs`. X: https://x.com/INKpawnFi.

## Capabilities and Constraints

- Markets: WIRED (cap 999), QUOTRON (QUOTRONS terminals, max ID 4444) and SIPHON (fungible coin only; creature ERC-721 cannot be used, converting back burns 5%). "Activated" WIRED and "hardwired" QUOTRON NFTs cannot be used.
- When a whole token leaves the wallet its NFT dissolves; a new one, possibly with different art, mints on return.
- Max LTV 35%, liquidation LTV 50%. Liquidation sells all collateral, the caller earns 5% of the debt repaid, surplus returns as ETH. Liquidation price is a 30-minute average.
- Interest: 2% base, 20% at 80% utilization, 100% at 100%. No deadline. 15% of interest is held as a first-loss reserve.
- Launch caps per market: 0.7 ETH debt, 2 ETH deposits. Minimum loan 0.01 ETH. Market fee on token trades about 3%.
- PAWN staking: interest discount of 3% / 5% / 10% / 15% at 250k / 1M / 5M / 20M PAWN, paid as an ETH rebate. 12-hour activation, 3-day cooldown. Fee revenue split by policy: 50% stakers, 25% buyback and burn, 25% reserve and liquidity.
- Contracts are not externally audited. The 48-hour timelock is a design document, not a site claim: do not advertise it.
- Hash routing with load-bearing IDs (`ticket`, home section IDs, `docs-*`). Every market's Borrow and Lend form stays mounted so pending transactions survive navigation.
- Strict CSP: scripts, fonts and styles are self-hosted; remote https images are allowed.

## Brand Commitments

- Name: Inkpawn.
- Fixed by the owner (2026-12-29): the logo mark, the blue brand colour, and the pixel-style NFT sprites that stand for WIRED and QUOTRON. Everything else visual may be replaced.
- Voice: short, plain, blunt about risk ("You can lose money."). Never call a loan "safe". Existing wording stays.

## Evidence on Hand

- Live protocol figures (TVL, supplied, borrowed, rates, utilization) and a labelled demo dataset.
- Generated pixel sprites (`src/components/Sprite.tsx`); they are stand-ins, not anyone's artwork. No real NFT artwork is in the repository.
- `public/social-card.png` shows an older look and is out of date.
- Absent, not to be fabricated: audits, testimonials, partner logos, user counts, performance claims.

## Product Principles

- Say the risk before the reward.
- Show the working form, not a description of it.
- One market's trouble stays in that market.
- Numbers are either live or labelled as demo.

## Accessibility & Inclusion

- Reduced motion is already honoured and must stay honoured.
- WCAG AA contrast is the working standard (inferred from the existing build; not yet confirmed by the owner).
