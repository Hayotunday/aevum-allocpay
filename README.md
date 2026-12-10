# AllocPay

**Programmable stablecoin treasury and merchant invoice payments on QDay Aevum.**

AllocPay lets a customer keep tUSD8 in one on-chain Treasury, divide it into purpose-specific spending vaults, and set the rules each vault must follow. Customers can connect an approved merchant for invoice payments or authorize a delegate wallet for limited direct spending.

> **Set the rules once. Pay merchants with confidence.**

AllocPay is being built for the **Aevum Builder Challenge #1**. All demo settlement should use tUSD8 on QDay Aevum Testnet. The repository includes a local Aevum fork workflow so the full app can also be developed and demonstrated without sending transactions to the public testnet.

## The problem

Stablecoin payments are easy to send, but teams need a way to separate budgets and limit who can spend them. A single wallet balance does not distinguish a software subscription from a contractor payment, and giving someone access to that wallet can grant more authority than they need.

AllocPay puts budget and payment rules in contracts. A customer can allocate funds to named vaults, restrict spending, connect a merchant, choose how invoices are paid, and grant a delegate a capped and revocable permission. The contract checks the rules when funds move.

## What it does

- **Treasury:** Each wallet can create one Treasury contract. The Treasury holds the owner's actual tUSD8.
- **Spending vaults:** Named, internal budget accounts divide Treasury funds by purpose. Vaults are accounting records inside the Treasury, not separate token-holding contracts.
- **Spending policies:** Set a per-transaction limit, a period limit and duration, an expiry, pause state, and optional recipient allowlist.
- **Merchant directory:** Merchants register an address and payout wallet. The MerchantRegistry owner approves and can deactivate or reject merchants.
- **Merchant-vault connection:** A customer explicitly connects one approved merchant to a vault and chooses `AUTO_PAY` or `USER_PAY`.
- **On-chain invoices:** Merchants issue invoices to connected vaults. Auto-pay attempts settlement as part of invoice creation; if a recognized spending policy blocks payment, the invoice stays pending and the customer can fix the issue and retry it from **Customer invoices**. User-pay invoices stay pending for customer approval. Both use the same vault spending rules.
- **Invoice authorization changes:** Invoices snapshot the merchant status and vault connection versions. If either authorization changes, the pending invoice cannot be paid, even if the merchant or connection is later restored. A customer can invalidate that stale invoice and ask the merchant to issue a replacement.
- **Batch invoices:** Merchants can issue up to 35 invoices in one transaction. Recognized recipient-level validation failures are skipped and emitted as `BatchInvoiceSkipped`; valid recipients can continue. Expected Auto-pay policy failures create pending invoices. An unrecognized/unexpected item failure, invalid merchant sender, or invalid batch expiry can still revert the whole transaction.
- **Delegated spending:** A customer can grant a wallet a vault-scoped maximum total spend and expiry, then revoke that permission. Delegates can discover their grants and submit direct payments; vault policies and recipient rules still apply.
- **Merchant admin handoff:** MerchantRegistry ownership uses OpenZeppelin `Ownable2Step`; the nominated administrator must accept the transfer.
- **Auditable outcomes:** Invoice and payment state is stored on-chain and can be inspected in the app and Aevum Explorer.

### Subscription-related use

AllocPay can be used to manage payments for subscription-type services such as SaaS, internet, or utilities: a customer can connect a service provider to a vault and the merchant can issue an invoice for each billing cycle. **Invoice generation is not scheduled or automatic.** Auto-pay means an invoice can settle under the customer's existing on-chain authorization when the merchant issues it; it does not create the next month's invoice by itself.

## How a payment works

```mermaid
sequenceDiagram
    actor Customer
    actor Merchant
    participant Registry as MerchantRegistry
    participant IM as InvoiceManager
    participant Treasury
    participant Token as tUSD8

    Merchant->>Registry: Register profile and payout wallet
    Customer->>Treasury: Create vault, allocate budget, set limits
    Customer->>Treasury: Connect approved merchant and choose payment mode
    Merchant->>IM: Create invoice for connected vault
    IM->>Registry: Check merchant is active and read payout wallet
    IM->>Treasury: Validate connection and invoice policy
    alt AUTO_PAY and all rules pass
        IM->>Treasury: Execute invoice payment
        Treasury->>Token: Transfer tUSD8 to snapshotted payout wallet
    else USER_PAY or Auto-pay policy fails
        IM-->>Customer: Invoice remains pending with outcome recorded
        alt USER_PAY
            Customer->>IM: Approve pending invoice
        else AUTO_PAY policy issue fixed
            Customer->>IM: Retry payment
        end
        IM->>Treasury: Revalidate and execute payment
        Treasury->>Token: Transfer tUSD8 to snapshotted payout wallet
    end
```

If merchant or vault authorization changed, the customer cannot retry the old invoice. They can invalidate it on the invoice page and request a replacement invoice.

The frontend helps users discover and review actions. It is not the payment authority: the contracts validate merchant status, invoice state, vault connection, payment mode, expiration, permissions, and spending policies before settlement.

## Architecture

| Component | Responsibility |
| --- | --- |
| `TreasuryFactory` | Creates one Treasury per owner and records all Treasuries. Locks its InvoiceManager reference during deployment. |
| `Treasury` | Holds tUSD8, accounts for unallocated and vault balances, enforces spending rules, and performs token transfers. |
| `MerchantRegistry` | Records merchant wallets, payout addresses, profile hashes, approval state, and transferable admin ownership. |
| `InvoiceManager` | Creates and validates invoices, coordinates Auto-pay and User-pay settlement, and handles retry, cancellation, rejection, expiry, stale-invoice invalidation, and batch skips. |
| Next.js app | Wallet-connected customer and merchant interfaces. Reads and submits transactions through wagmi/viem. |
| `@aevum-kit/aevum` | Shared chain configuration, contract ABIs, and Aevum helpers used by the app and examples. |
| Supabase (optional) | Stores shared merchant profile content. The on-chain metadata hash is checked before content is published or displayed. |

### Trust and accounting model

- The Treasury is the source of truth for balances, vault permissions, and tUSD8 transfers.
- The InvoiceManager is the source of truth for invoice state and settlement coordination.
- The MerchantRegistry is the source of truth for merchant registration, payout wallet, and approval status.
- Off-chain merchant descriptions are presentation data committed by a hash; they cannot authorize a payment.
- Vaults are logical accounts. The Treasury holds the tokens, and internal accounting tracks the unallocated balance and each vault allocation.
- Existing deployed contracts are not upgradeable. A new factory deployment creates a new Treasury namespace; it does not discover Treasuries created by an older factory.

## Application pages

| Route | Purpose |
| --- | --- |
| `/` | Product overview and setup status |
| `/treasury` | Initialize and manage a Treasury, deposit or withdraw unallocated tUSD8, and review overview information |
| `/accounts` | Create vaults, allocate funds, manage policies and recipient rules |
| `/merchants` | Connect merchants, select invoice payment mode, manage delegates, and make delegated payments |
| `/invoices` | Review and settle customer invoices |
| `/merchant` | Merchant portal for connected customers, invoice issuance, and invoice history |
| `/merchant/profile` | Register or update the connected merchant profile and payout wallet |
| `/merchant/admin` | Review merchant applications (MerchantRegistry owner only) |
| `/merchant/admin/transfer` | Nominate, cancel, or accept a two-step MerchantRegistry admin transfer |
| `/activity` | Browse on-chain activity from the configured deployment block |
| `/receipts/[orderId]` | Legacy receipt route; current invoice history is in the invoice pages |

## Technology

- Solidity `0.8.24`, Foundry, OpenZeppelin Contracts `5.1.0`
- Shanghai EVM target and QDay Aevum Testnet
- Next.js `16`, React `19`, TypeScript, wagmi, viem, RainbowKit, TanStack Query
- tUSD8 ERC-20 with 6 decimals on Aevum Testnet
- Supabase for optional shared merchant profile metadata

## Run locally

### Requirements

- Node.js 22 or later
- pnpm (version specified by the root `package.json`)
- Foundry (`forge`, `cast`, and `anvil`)
- Git with submodule support

Install workspace packages and Solidity dependencies:

```bash
git submodule update --init --recursive
pnpm install
```

### Local Aevum fork (real testnet state, local-only transactions)

This starts a local fork of Aevum using chain ID `440050`. Transactions stay on your machine; the fork is not the public testnet.

```bash
# Terminal 1: start the fork
make fork

# Terminal 2: deploy the contracts to the local fork
make deploy-fork ADMIN=0xYourMerchantAdminWallet
```

Copy `web/.env.example` to `web/.env.local`, then set the factory, registry, and InvoiceManager addresses printed by deployment:

```dotenv
NEXT_PUBLIC_NETWORKS=fork
NEXT_PUBLIC_FACTORY_FORK=0x...
NEXT_PUBLIC_MERCHANT_REGISTRY_FORK=0x...
NEXT_PUBLIC_INVOICE_MANAGER_FORK=0x...
```

Fund a wallet on the fork and start the app:

```bash
make deal TO=0xYourWalletAddress
make dev
```

Open `http://localhost:3000`, connect the wallet, and select the local fork if it is not already selected. The `make deal` command only works against the local fork and gives test tUSD8 and tQDAY.

### Empty local Anvil chain

For a clean local chain with a mintable mock token:

```bash
# Terminal 1
make anvil

# Terminal 2
make deploy-local
```

Set `NEXT_PUBLIC_NETWORKS=local` and `NEXT_PUBLIC_FACTORY_LOCAL`, `NEXT_PUBLIC_MERCHANT_REGISTRY_LOCAL`, and `NEXT_PUBLIC_INVOICE_MANAGER_LOCAL` to the deployment output. Then run `make dev`. Use `make mint TO=0xYourWalletAddress FACTORY=0xYourFactoryAddress` to mint local MockUSD8.

### App with no local setup

To run the frontend against a configured testnet deployment, copy `web/.env.example` to `web/.env.local`, configure the Aevum contract addresses, then run:

```bash
make dev
```

## Aevum Testnet

| Setting | Value |
| --- | --- |
| Network | QDay Aevum Testnet |
| Chain ID | `44005` (`0xABE5`) |
| RPC | `https://rpc-test.qday.info` |
| Explorer | [explorer-test.qday.info](https://explorer-test.qday.info) |
| Native gas token | tQDAY |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
| tUSD8 decimals | 6 |
| EVM target | Shanghai |

Get test tokens from the [QDay faucet](https://faucet.qday.info/en). All amounts in the app use integer base-unit arithmetic; tUSD8 display values use six decimals.

## Configuration

Copy `web/.env.example` to `web/.env.local`. Never commit `.env.local` or put a server secret in a variable beginning with `NEXT_PUBLIC_`.

| Variable | Required | Description |
| --- | --- | --- |
| `NEXT_PUBLIC_NETWORKS` | Yes | Comma-separated configured networks: `aevum`, `fork`, and/or `local`. |
| `NEXT_PUBLIC_FACTORY_<NETWORK>` | Yes | `TreasuryFactory` address for the selected network. |
| `NEXT_PUBLIC_MERCHANT_REGISTRY_<NETWORK>` | Yes | `MerchantRegistry` address for the selected network. |
| `NEXT_PUBLIC_INVOICE_MANAGER_<NETWORK>` | Yes | `InvoiceManager` address for the selected network. |
| `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` | Optional | Deployment block used to bound activity scans. |
| `NEXT_PUBLIC_WC_PROJECT_ID` | Optional | Enables WalletConnect through Reown. Browser wallet extensions work without it. |
| `NEXT_PUBLIC_REPO_URL` | Optional | Repository link used by the app's Docs page. |
| `SUPABASE_URL` | Optional | Enables shared merchant profile storage. |
| `SUPABASE_SECRET_KEY` | Optional | Server-only Supabase Secret key. Legacy `SUPABASE_SERVICE_ROLE_KEY` is also accepted. |
| `RELAYER_PRIVATE_KEY` | Optional | Enables the preserved relayer endpoint. Use a fresh test wallet; never use a wallet holding valuable assets. |
| `INVOICE_CHAIN_ID` | Optional | Chain used by server-side verification; defaults to `44005`. |
| `INVOICE_RPC_URL` | Optional | RPC override for server-side verification, useful for local development. |
| `ENABLE_AI_AGENT` | Optional | AI agent route is disabled by default; it is outside this MVP. |

The relayer is optional and is not required for Treasury, merchant, delegate, or invoice flows. Keep relayer funds low. A serverless deployment may have per-instance rate limits rather than one shared global limit.

### Hosting the web app

Deploy the repository to a Next.js host such as Vercel with the repository root available to the build. Set the web project's root directory to `web`; keep the root `pnpm-lock.yaml` and workspace packages available, since the app imports `packages/aevum`. Configure the same `NEXT_PUBLIC_*` contract addresses used locally, plus the optional server-side Supabase variables, in the hosting provider's environment settings. Redeploy after changing environment variables.

### Shared merchant profiles

The on-chain registry stores the merchant metadata hash; the profile name and description are off-chain data. To publish profiles so they can be read across wallets and browsers:

1. Create a Supabase project.
2. Run [`web/supabase/migrations/202612100001_merchant_profiles.sql`](web/supabase/migrations/202612100001_merchant_profiles.sql) in its SQL Editor.
3. Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in the server environment.

The server checks the submitted profile hash against both the request and the merchant's current on-chain record. Profile data is presentation metadata, not payment authorization. A browser-local profile cache is used as a fallback.

`web/supabase/migrations/202605180001_invoices.sql` defines an earlier invoice/subscription storage schema. The current invoice lifecycle and settlement are read from `InvoiceManager`; that SQL schema is not required for the current on-chain invoice flow.

## Deploy to Aevum Testnet

Public testnet deployment is a real on-chain action and requires a funded test wallet. Keep private keys out of source files and shell history. Foundry encrypted keystores can be used:

```bash
cast wallet import allocpay-deployer --interactive
cast wallet address --account allocpay-deployer
# Fund the address with tQDAY from the QDay faucet, then:
make deploy-aevum ACCOUNT=allocpay-deployer
```

The script deploys `MerchantRegistry`, `TreasuryFactory`, and `InvoiceManager` in dependency order, then permanently locks the InvoiceManager address in the factory. It prints the contract addresses. Configure these in the Aevum variables in `web/.env.local` and set `NEXT_PUBLIC_NETWORKS=aevum`.

**Deployment cautions:**

- Keep the merchant admin wallet available to approve merchant registrations.
- The factory's InvoiceManager address is locked. If the deployment is wired incorrectly, deploy a new registry/factory/manager set.
- Each new factory creates a new Treasury namespace. Existing Treasury contracts are not upgraded or migrated automatically.
- Record the deployment chain ID, commit, compiler settings, contract addresses, and transaction hashes before sharing the app.
- Never deploy or test with a private key holding valuable assets.

### Deployment record

Fill this in for the deployment used by a demo or submission. Do not present an empty template as evidence of a live deployment.

| Field | Value |
| --- | --- |
| Network / chain ID | QDay Aevum Testnet / `44005` |
| Source commit | _Add deployed commit SHA_ |
| Compiler / EVM | Solidity `0.8.24` / Shanghai |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| MerchantRegistry | _Add address and explorer link_ |
| TreasuryFactory | _Add address and explorer link_ |
| InvoiceManager | _Add address and explorer link_ |
| Deployment transactions | _Add transaction links_ |
| Demo URL / video | _Add link_ |

## Commands

| Command | Purpose |
| --- | --- |
| `make install` | Initialize submodules and install pnpm workspace packages |
| `make build` | Build Solidity contracts and check Shanghai opcode compatibility |
| `make test` | Run local Foundry unit tests (no fork tests) |
| `make test-fork` | Run Foundry tests against an Aevum local fork |
| `make check` | Build, run unit and fork tests, then TypeScript typechecks |
| `make anvil` | Start an empty local Shanghai Anvil chain |
| `make fork` | Start a local fork of Aevum on port 8555 / chain 440050 |
| `make deploy-local` | Deploy mock token and contracts to local Anvil |
| `make deploy-fork ADMIN=0x...` | Deploy to local Aevum fork |
| `make deploy-aevum ACCOUNT=name` | Deploy to Aevum Testnet using a Foundry keystore |
| `make mint TO=0x... FACTORY=0x...` | Mint mock token on local Anvil |
| `make deal TO=0x...` | Give a wallet test balances on the local Aevum fork |
| `make dev` | Start Next.js at `http://localhost:3000` |

The TypeScript scripts are run with `pnpm example check-setup`, `pnpm example pay-gasless`, and `pnpm example read-payments` after configuring `examples/.env`. These scripts and the `Checkout` ABI are retained from the starter kit as legacy examples; they are **not** the AllocPay Treasury/invoice settlement flow. The web app's active payment path is implemented by `Treasury` and `InvoiceManager`.

## Tests and current limitations

Foundry tests are in `contracts/test/` and cover Treasury/invoice flows, including mixed batch behavior. Run `make test` for local tests and `make test-fork` for tests against the Aevum fork. The project has not been audited by a third party; a passing test suite is not a security audit.

Known scope limits:

- Recurring invoice creation and subscription renewal are not scheduled; a merchant issues each billing cycle's invoice.
- The MVP supports the configured tUSD8 token, not arbitrary ERC-20 assets.
- Vaults are internal budget accounts, not independently deployed wallets or contracts.
- Invoice descriptions are represented on-chain by a metadata hash; the current rich description cache is browser-local, so it is not a shared invoice document store across devices.
- The AI agent feature is disabled by default and is outside the MVP.
- Batch size is capped at 35 for the MVP. A 35-item successful Auto-pay scenario measured 15,024,749 gas on a local Aevum fork; that benchmark reuses one Treasury and vault, so benchmark batches across distinct customer Treasuries before relying on the cap for production-scale billing.
- Shared merchant profile names need Supabase configuration; payment authorization does not.
- Contract verification and public deployment status depend on the deployment used for the demo. Add real addresses and links above before claiming they are live.

## Hackathon submission checklist

- [ ] Public source repository and permissive license.
- [ ] Describe what was built during the challenge period and credit any reused boilerplate or libraries.
- [ ] Deployed contract addresses on Aevum Testnet with explorer links.
- [ ] Live demo URL or short demo video.
- [ ] Demonstrate one complete payment flow using actual Aevum testnet tUSD8.
- [ ] Show a policy rejection and explain which on-chain rule rejected it.
- [ ] Show Auto-pay and User-pay behavior, if both are included in the demo.
- [ ] Show mixed-recipient batch behavior, including an invalid recipient being skipped.
- [ ] Link the exact source commit used for deployment.
- [ ] Include setup, architecture, limitations, and transaction evidence in the submission.

Check the current [Aevum Builder Challenge rules](https://qday.io/builder-challenge) and [DoraHacks submission page](https://dorahacks.io/hackathon/qday/detail) for the final deadline and submission fields.

## License and acknowledgements

This repository is MIT licensed; see [`LICENSE`](LICENSE). Third-party notices and dependency license information are in [`NOTICE.md`](NOTICE.md). Solidity dependencies are kept under `contracts/lib/` with their own licenses.
