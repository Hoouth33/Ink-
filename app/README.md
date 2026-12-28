# Inkpawn web app

Static single-page app for Inkpawn on Ink mainnet (chain id 57073): lend ETH, or borrow ETH against WIRED
or QUOTRON. WIRED and QUOTRON are the only supported markets. The header links to Markets, Dashboard,
Stake, Token, Security and Docs; the hero and the metrics section read TVL, total supplied and total
borrowed from the pool contracts, and the dashboard shows the connected wallet's supplied, borrowed,
collateral and liquidation risk per market, plus its PAWN stake when staking is configured.
Vite + React + TypeScript, wagmi v2 + viem, RainbowKit. No backend.

## Run

```bash
cd app
npm install
npm run dev        # http://localhost:5173
```

With no contract addresses set, the app runs on an in-browser **mock data layer** (`src/data/mock.ts`):
every screen and flow works, transactions are simulated, and a "Demo controls" panel lets you flip the
oracle to unsafe, pause borrowing, drop the whitelist and move the WIRED price.

## Environment variables

Copy `.env.example` to `.env` (or `.env.local`). Values are baked in at build time.

| Variable | Required | Meaning |
| --- | --- | --- |
| `VITE_POOL` | for live mode | `InkVaultPool` proxy address |
| `VITE_VAULT` | for live mode | `InkVaultCollateral` proxy address |
| `VITE_ORACLE` | for live mode | `InkVaultOracle` address |
| `VITE_QUOTRON_POOL`, `VITE_QUOTRON_VAULT`, `VITE_QUOTRON_ORACLE` | no | The QUOTRON market. Without them the site shows only WIRED |
| `VITE_PAWN_STAKING` | no | `PawnStakingVault` address. Without it the site shows staking as not live and offers no stake transaction |
| `VITE_RPC_URL` | no | Ink RPC, default `https://rpc-gel.inkonchain.com` |
| `VITE_WALLETCONNECT_PROJECT_ID` | for a public site | WalletConnect Cloud project id (free). Without it only browser-extension wallets are offered, so most phones cannot connect. |
| `VITE_DEMO` | no | Set to `1` to build the demo without addresses |

Everything here ends up in the public site. If `VITE_RPC_URL` holds an API key, restrict that key to your domain.

All three contract addresses must be valid for live mode. `npm run build` fails without them, so the demo is never
published by accident; `npm run dev` uses mock data and shows a banner. Token addresses are fixed in `src/config/markets.ts`
(from `contracts/src/libraries/InkAddresses.sol`).

## Build for static hosting

```bash
cd app
VITE_POOL=0x... VITE_VAULT=0x... VITE_ORACLE=0x... npm run build
```

Upload `app/dist/` to any static host (IPFS, Cloudflare Pages, Netlify, S3, GitHub Pages). Asset paths are
relative (`base: './'`) and navigation uses `#borrow` / `#lend` hashes, so no rewrite rules are needed and a
sub-path works. `npm run preview` serves the built files locally.

`vercel.json` holds the addresses of the live contracts and the WalletConnect id (all public). The file also sets the security headers (CSP, no framing) when `app/` is the Vercel project root, and `public/_headers`
does the same on Cloudflare Pages and Netlify. Change both together. On another host, copy them into its own
configuration; GitHub Pages and plain IPFS cannot send them.

`npm run typecheck` runs TypeScript only.

## ABIs

`src/abi/*.ts` are generated from the frozen interfaces in `contracts/src/interfaces/` with `forge inspect`:

```bash
npm run abi
```

If the implementations add custom errors, point `scripts/gen-abis.mjs` at the implementation contracts
(e.g. `src/InkVaultCollateral.sol:InkVaultCollateral`) so reverts decode to readable messages; `src/lib/errors.ts`
maps error names to sentences by keyword.

## Layout

- `src/config/` – markets and their addresses (env), Ink chain, wagmi / RainbowKit config
- `src/data/` – `Protocol` interface (`types.ts`), on-chain implementation (`chain.ts`), mock (`mock.ts`)
- `src/components/` – Home page (market cards and protocol metrics in `Metrics.tsx`, token, stake, security), Dashboard, Borrow (`NewLoan`, `ManageLoan`), Lend, Docs, the amount slider, the price cushion, NFT warning, transaction status
- `src/lib/` – formatting, risk math (LTV, liquidation price), aggregate/position metric calculations (`metrics.ts`, unit-tested in `metrics.test.ts`), error messages, transaction hook

## Behaviour notes

- **Withdraw (lend):** the typed ETH amount is converted with `pool.convertToShares`; "Max" withdraws all shares.
- **Repay:** `pool.repayFor(borrower)` with value. "Max" sends the debt plus 0.05% for interest accrued until the
  transaction is mined; the pool refunds the excess.
- **First WIRED deposit:** a modal explains that unactivated WIRED NFTs dissolve when tokens move, may come back with
  different artwork, and that activated (earning) NFTs are not supported. Acknowledgement is stored per address in
  `localStorage`.
- **Approve:** WIRED is approved for the exact deposit amount, then deposited (two transactions).
- Reads refresh every 15 s and after each transaction. If a refresh fails, the last values stay on screen with a warning.
- Hero, market-card and metrics numbers come from the same pool/vault/oracle reads (TVL is supplied ETH plus collateral value at the oracle lending price). A market that cannot be read makes the totals partial and labelled as such; with no market read, no numbers are shown instead of invented ones. The demo build labels its numbers as made up.
- **Every write** is simulated first, sent from the account on screen only, and given 50% more gas than estimated: WIRED
  transfers mint NFTs whose cost varies, and an exact limit can run out. Unused gas is not charged.
- **Max** stays slightly under the limits that move with interest or price, so the transaction does not revert.

## Known npm advisories

`npm audit` still reports three packages (and the packages that depend on them). `es-toolkit`, `ws` and `uuid` are
patched through `overrides` in `package.json`. The rest have no compatible fix yet; all are denial-of-service or CSS
issues in code from the wallet libraries, and none can reach funds or keys:

- `zod` and `decode-uri-component`: used by WalletConnect. Bad input could at worst freeze the user's own tab.
- `css-what`: RainbowKit's stylesheet tool. It is not in the built site.

Check again when RainbowKit supports wagmi 3, which makes these wallet libraries optional.
