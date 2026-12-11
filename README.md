<img src="docs/logo.svg" width="56" height="56" alt="" />

# Aevdoor

**One plain transfer in. The right call out.** Pay any Aevum contract with a plain Send.

Aevdoor gives each payment its own address on QDay's Aevum testnet. Send tUSD8 to it from any wallet, an exchange, or an AI agent that only knows how to transfer, and it pays the contract it was made for: an invoice or a checkout. Anything extra goes back, and if the contract refuses or the link has expired, everything goes back. The address is worked out from the payment's instructions, so it can't be pointed anywhere else, and anyone can check what it does before paying it. Aevdoor holds nothing between payments.

**Not just our own checkout.** Aevdoor delivers into contracts that have never heard of it. On Aevum testnet it has paid the starter kit's Checkout and another team's live invoice contract, neither changed in any way.

- **Watch it:** [2:50 demo video](https://youtu.be/BHc2Wnompb8) · [DoraHacks BUIDL](https://dorahacks.io/build/54035)
- **Try it:** https://phoenix-2203.github.io/aevdoor/ (Aevum testnet, reads the chain directly; also at https://aevdoor.duckdns.org)
- **Delivery bot:** live at [`aevdoor.duckdns.org/api/health`](https://aevdoor.duckdns.org/api/health), delivering deposits around the clock and relaying gasless payments
- **Contract:** Aevdoor v2 [`0xF173…96AC`](https://explorer-test.qday.info/address/0xF173f2648bA53E11319bAF2bBd23331100e596AC?tab=contract) on Aevum testnet (chain 44005), source verified · no owner, no admin, no fee
- **Agent limits on chain:** [`AevdoorAllowance`](src/AevdoorAllowance.sol) at [`0x417f…4560`](https://explorer-test.qday.info/address/0x417f93A78aA7Cb87Fdf809De53e7b520B0924560?tab=contract), source verified: allowed contracts, per-payment and daily caps, a 5% cap on each payment's keeper fee, expiry, one-call revoke
- **For agents:** an MCP server ([`agent/`](agent/)) with `explain_payment`, `pay` and `payment_status`, for Claude Desktop, Cursor or any MCP client
- **For developers:** the [`aevdoor` SDK](sdk/) builds, verifies and explains payment links in a few lines

> **Judging?** [JUDGE.md](JUDGE.md) is a three-minute path, with each of the seven criteria mapped to a file or a transaction. Demo video: [youtu.be/BHc2Wnompb8](https://youtu.be/BHc2Wnompb8) · DoraHacks BUIDL: [dorahacks.io/build/54035](https://dorahacks.io/build/54035)

Built for **Aevum Builder Challenge #1** (DoraHacks × QDay). Independent project, not affiliated with or endorsed by QDay.

![A payment link on Aevdoor: the amount, the deposit address etched on a glass door with what it does in one sentence, three ways to pay, and live delivery](docs/screenshots/pay.png)

---

## Contents

[The problem](#the-problem) · [Why nothing fixes it today](#why-nothing-fixes-it-today) · [What Aevdoor does](#what-aevdoor-does) · [Use it](#use-it) · [A payment, step by step](#a-payment-step-by-step) · [When money moves](#when-money-moves) · [Features](#features) · [Use cases](#use-cases) · [How it compares](#how-it-compares) · [Why Aevum](#why-aevum) · [Potential](#potential) · [Business](#business) · [Security review and v2](#security-review-and-v2) · [Live on Aevum testnet](#live-on-aevum-testnet) · [Screens](#screens) · [What has been verified](#what-has-been-verified) · [Trust model and limits](#trust-model-and-limits) · [Architecture](#architecture) · [Run it](#run-it) · [Roadmap](#roadmap)

---

## The problem

A token transfer can't tell a contract what it's for. ERC-20 has no hook that runs when tokens arrive ([EIP-20](https://eips.ethereum.org/EIPS/eip-20)), so a contract can't credit an order, an invoice or a person from a plain transfer. Every payment app therefore makes the payer come to its own page.

| What happens | On Aevum | Evidence |
| --- | --- | --- |
| **A plain transfer to a contract pays nothing.** The money arrives; no order is marked paid, and it can't be sent back. | 0.05 tUSD8 sent straight to a starter-kit Checkout: received, order still unpaid | [Live run, step 1](#live-on-aevum-testnet) |
| **Every app needs its own page.** Approve then call, or sign a message made for that one contract. | Invoices and payment links are among the largest groups in this challenge (about 27 of the 142 builds listed on 10 December); their descriptions have the payer pay through the app (approve and pay, or a gasless signature) | [Challenge builds](https://dorahacks.io/hackathon/qday/buidl) |
| **Exchanges, a wallet's Send button and multisigs can only transfer.** They can't approve, call, or sign a contract-specific message. | Anyone paying from them can't pay an invoice contract at all | How these senders work |
| **Agents need a different call for every contract.** Each new invoice contract means new calldata and a new approval to get right. | The invoice contracts here use different functions: `pay(bytes32)`, `pay(bytes32,uint256)`, `pay(uint256,bytes32,uint256)` | InvoiceLink, Tagih and Aevum Bill source code |

**Any fix has to let a plain transfer pay a contract, without trusting anyone with the money and without changing the contract.**

## Why nothing fixes it today

| Approach | Why it doesn't solve it |
| --- | --- |
| **Approve, then call** | Two transactions from a wallet that can call contracts. Exchanges, Send buttons and transfer-only agents can't. |
| **EIP-3009 signed transfers** (tUSD8 supports them) | The payer's app must sign a message made for that contract. Same senders left out. Aevdoor still offers it, for people who want to pay without gas. |
| **Tokens with receive hooks** ([ERC-1363](https://eips.ethereum.org/EIPS/eip-1363), ERC-777) | Only work if the token implements them. tUSD8 doesn't. |
| **Custodial deposit addresses** (exchange-style, [Bridge](https://apidocs.bridge.xyz/platform/orchestration/liquidation_address/liquidation_address)) | Someone holds your money in the middle, usually with an account and KYC. |
| **Cross-chain deposit addresses** ([Relay](https://docs.relay.link/features/deposit-addresses), [Daimo Pay](https://docs.daimo.com/llms.txt)) | Relay's docs rule out calling a contract at the destination; Daimo Pay routes through its own solvers. Neither runs on Aevum. |

## What Aevdoor does

A payment link carries an **intent**: which contract to pay, with what call, the least that must arrive, a delivery fee, where refunds go, and until when. The deposit address is `CREATE2(Aevdoor, keccak256(intent), lander)`, so it is fixed by the intent: change any detail and the address changes.

- **Payers** send tUSD8 to the address by any route. Or, with no tQDAY for gas, they sign once and it's sent for them.
- **Merchants and apps** make links for their existing contracts. No change to the contract, no custody, no account.
- **Agents** check an invoice by recomputing its address, then pay it with one transfer. A swapped beneficiary or refund address gives a different address, and the check fails before any money moves.
- **Keepers** deliver. Anyone can: the delivery bot, the payer, or the pay page's "Deliver it now" button. Whoever delivers earns the link's fee, unless it's the refund address delivering its own money.

```mermaid
flowchart LR
    P["Payer<br/>(any wallet, exchange<br/>or agent)"] -->|plain tUSD8 transfer| A["Deposit address<br/>= CREATE2(intent)"]
    K["Anyone<br/>(keeper, payer, page)"] -->|land| D[("Aevdoor")]
    A -->|swept in the same tx| D
    D -->|approve exact amount, call, revoke| T["The contract<br/>(checkout, invoice)"]
    D -->|extra, or all if it fails or expired| R["Refund address"]
    D -->|flat fee| K
```

## Use it

**Pay a link.** Open it. The page checks the address against the deployed contract and says in one sentence what paying it does. Then:
1. send the amount to the address from any wallet or exchange (plain transfer; the QR code opens a tUSD8 transfer in wallets that read EIP-681), or
2. press **Send** to pay from your browser wallet, or
3. press **Sign and pay without gas** if you have tUSD8 but no tQDAY.

The page follows delivery by itself: arrived, delivered, paid, with explorer links. If a Checkout order is already paid, it says so and stops offering ways to pay.

**Make a link.** On the [home page](https://phoenix-2203.github.io/aevdoor/): what it's for, the price, where refunds go, the delivery fee, how long it works. You get a link, a QR code and the address. It works with any deployment of the Aevum starter kit's Checkout; the SDK makes links for any contract.

**From an AI agent.** Add the MCP server to your client:

On a Mac, `tools/setup-claude-desktop.sh` does this for you: it gives the agent its own new testnet wallet, writes the key straight into Claude Desktop's config without printing it, and keeps your other servers. Or by hand:

```json
{ "mcpServers": { "aevdoor": {
    "command": "node", "args": ["/path/to/aevdoor/agent/src/index.js"],
    "env": { "AEVDOOR": "0xF173f2648bA53E11319bAF2bBd23331100e596AC", "AGENT_PRIVATE_KEY": "0x… (testnet only)",
             "ALLOWANCE": "0x… (optional: your AevdoorAllowance; the agent then pays from it)" } } } }
```

Then ask it: *"Check this invoice and pay it if it's for at most 3 tUSD8: &lt;link&gt;"*. It shows what the link does, and refuses if the address doesn't match, the amount is above what you said, or it's over its limits (5 tUSD8 a payment and 20 a day by default, and an optional list of contracts it may pay).

**From code.**

```js
import { checkoutIntent, depositAddress, intentToParam, verifyDepositAddress } from "aevdoor";

const intent = checkoutIntent({ checkout, orderId, price: 2_000_000n, refundTo, keeperFee: 10_000n, expiry });
const address = depositAddress({ factory, intent });           // where the payer sends tUSD8
const link = `https://phoenix-2203.github.io/aevdoor/pay.html?i=${intentToParam(intent)}`;

const check = verifyDepositAddress({ factory, intent, address, expect: { orderId, maxAmount: 2_010_000n } });
if (!check.ok) throw new Error(check.problems.join("; "));     // what an agent runs before paying
```

## A payment, step by step

*Example: Ada, a designer in Lagos, invoices Tunde 2 tUSD8 for a logo. Tunde keeps his tUSD8 on an exchange.*

| # | Ada (merchant) | Tunde (payer) | The money |
| --- | --- | --- | --- |
| 1 | Makes a link on the home page: "Logo design", 2 tUSD8, refunds to her wallet, fee 0.01, works for 7 days | | Nothing has moved |
| 2 | Sends Tunde the link | Opens it: "Pays order 0x42… on the checkout 0xa73F… for exactly 2 tUSD8" | Nothing has moved |
| 3 | | Withdraws 2.01 tUSD8 from his exchange to the address on the page | 2.01 tUSD8 at the deposit address |
| 4 | | | The delivery bot lands it: 2 tUSD8 to Ada through her Checkout, order marked paid; 0.01 to the bot |
| 5 | Sees the order paid in her Checkout | His page says "Paid", with the explorer link | Address empty again |
| — | *Tunde sends it twice by mistake?* | | The Checkout refuses a second payment; the 2.01 goes back to the refund address, minus the fee |

## The life of a deposit address

```mermaid
stateDiagram-v2
    [*] --> Empty: link made (nothing deployed)
    Empty --> Waiting: tUSD8 arrives, below the minimum
    Waiting --> Waiting: more arrives
    Empty --> Ready: at least the minimum arrives
    Waiting --> Ready: top-up reaches the minimum
    Ready --> Empty: land → delivered (extra refunded)
    Ready --> Empty: land → contract refused → refunded
    Waiting --> Empty: expiry passes, land → refunded
    Waiting --> Empty: refund address cancels
    Ready --> Empty: refund address cancels
```

The address works again after every outcome: the lander that sweeps it is created and destroyed in the same transaction.

## When money moves

| Situation | What happens | Who triggers it |
| --- | --- | --- |
| Money arrives at the address | Nothing yet; it waits there | The payer |
| At least the minimum has arrived | Delivered in one transaction: Aevdoor approves exactly what's due, calls the contract, revokes, and sends anything the contract didn't take to the refund address | Anyone (keeper, payer, the page) |
| Less than the minimum | `land` reverts; the money keeps waiting for a top-up, a cancel or the expiry | Anyone |
| The contract refuses (for example, already paid) | Everything goes to the refund address, minus the delivery fee | Anyone |
| The intent has expired | Everything goes to the refund address; the contract is never called | Anyone |
| The refund address cancels | Everything waiting goes back to it, no fee | The refund address only |
| A keeper under-funds the gas to make the call fail | `land` reverts instead of bouncing: a good payment can't be forced back | Nobody can |
| Delivery fee | A flat amount set in the link, paid to whoever delivers; zero when the refund address delivers | Automatic |

Aevdoor keeps no balances. A landing only ever spends what that landing swept in.

## Features

**Payers**
- **Any sender.** A plain transfer from any wallet, exchange, multisig or script.
- **Gasless.** With tUSD8 but no tQDAY, sign one EIP-3009 message on the pay page; the delivery service submits it. The signed nonce is tied to the intent.
- **What it does, in one sentence.** The page explains the intent from the link itself and recomputes the address against the deployed contract before showing it.
- **Mistakes come back.** Overpayments, second payments, expired links.

**Merchants and apps**
- **No change to your contract.** Any function that takes the money with `transferFrom` and settles by order id or beneficiary.
- **Payment links and QR codes** from the home page; the SDK for anything else.
- **Receipts.** Every delivery and refund is an on-chain event with the link's reference.

**Agents**
- **Transfer-only is enough.** The MCP agent's wallet only ever calls `transfer`.
- **Check before paying.** `explain_payment` and `pay` recompute the address, check the contract, order, amount, fee and expiry, and refuse with reasons.
- **Works from the address alone.** Models miscopy long links, so the tools also accept just the 42-character deposit address. They find the payment from its on-chain announcement or the keeper, and accept it only if it recomputes to that exact address, so neither source can substitute another payment. A damaged link gets a plain reason, not a decoding error. The on-chain search covers the last 50,000 blocks (about 30 hours); older payments are found through the keeper. An address alone doesn't prove who the payee is, and the agent says so.
- **Operator limits.** Per payment, per day, and an optional list of contracts it may pay. The agent trusts only the Aevdoor its operator configured; a link can't point it elsewhere.

**Keepers**
- **Delivery bot** that finds links from on-chain announcements and from the website, simulates every landing before sending it, and records receipts. Open to anyone: run another one, or deliver from the page.

## Use cases

| Who | What they do with it | Why Aevdoor fits |
| --- | --- | --- |
| **Freelancers and small businesses** | Invoice in tUSD8; get paid from wherever the client keeps money | One link; no payer onboarding |
| **Apps on Aevum** that settle to a merchant fixed in advance (checkouts, invoices, bills) | Accept payments from exchanges and Send buttons | No change to their contract |
| **Agent builders** | Let agents pay any contract with one tool | A transfer and an address check, nothing per contract |
| **Treasuries and DAOs** | Pay invoices from a multisig | A multisig can always transfer |
| **Exchanges and wallets** (after mainnet) | Let users "withdraw to pay" | The address does the rest |

## How it compares

| | **Aevdoor** | Approve + call | EIP-3009 | Relay deposit addresses | Daimo Pay | Custodial deposit address |
| --- | --- | --- | --- | --- | --- | --- |
| Works from an exchange or Send button | Yes | No | No | Yes | Yes | Yes |
| Calls the merchant's contract | **Yes** | Yes | Yes | No (per its docs) | Yes | No |
| Who holds the money while waiting | Nobody (the address itself) | n/a | n/a | Its depository contract | Its contracts and solvers | The provider |
| Refunds | Automatic on failure or expiry; refund address can cancel | n/a | n/a | To `refundTo` | Per its docs | Provider's policy |
| Payer can check what it does | Recompute the address | Read the call | Read the message | Trust the API | Trust the API | Trust the provider |
| On Aevum | Yes | Yes | Yes | No | No | No |

Relay and Daimo Pay columns are from their public docs as read in October 2026. **What we learned from them (not copied):** clear rules for every wrong-amount case (Relay), exchange-friendly pages with prefilled amounts (Daimo Pay), permanent per-customer addresses (Bridge). What none of them do on Aevum is let a plain transfer call any contract with nobody holding the money.

## Why Aevum

| Aevum property | What Aevdoor does with it |
| --- | --- |
| **Shanghai EVM** (checked against the live node: `PUSH0` runs, `TLOAD` and `MCOPY` are invalid opcodes) | No transient storage: a storage reentrancy lock. A self-destructing lander clears the deposit address, so it can be reused; proven in real transactions on a fork. CI fails any build with a Cancun opcode. |
| **tUSD8** (6 decimals, EIP-2612 and EIP-3009) | The payment token; EIP-3009 for gasless payment with a nonce tied to the intent. |
| **The starter kit's Checkout** | Paid unchanged, in tests and on chain. |
| **Legacy transactions, HTTPS-only RPC, 1,000-block log limit** | Every tool sends legacy transactions, polls over HTTPS and reads logs in spans of 950 blocks, as Aevum's own tooling does. |
| **February mainnet for agent payments** | Agents need to pay contracts they've never seen. With Aevdoor that's one transfer and one check. |

## Potential

- **Every payment app on Aevum gets more payers.** Exchanges, Send buttons and multisigs can't pay an invoice contract today.
- **Agents get one way to pay everything.** As QDay's agent mainnet arrives, "which ABI, which approval" stops being each agent's problem.
## Business

The contract stays free, ownerless and fee-less; the business is the service around it.

| Who pays | For what | How it's charged |
| --- | --- | --- |
| **Merchants and payment apps** | A hosted API: make links, get signed webhooks when a payment lands or bounces, a dashboard of receipts, no keeper to run | Per link or a monthly plan |
| **Payers, through the link** | Fast delivery by a hosted keeper | The link's delivery fee (0.01 tUSD8 in the demo), set by the link maker and shown before paying |
| **Agent platforms** | An MCP server and SDK with on-chain allowances for their users' agents | Per agent seat |
| **Exchanges and wallets (after mainnet)** | "Withdraw to pay": a withdrawal to an Aevdoor address settles an invoice | Partnership |

**Why it can grow:** Aevdoor adds payers to every payment app on Aevum without those apps changing a line. **What's real today:** the contract, keeper, SDK, agent and site run on Aevum testnet. **What isn't yet:** there are no outside users, no hosted API and no revenue; this is the plan, not traction.

## Security review and v2

On 10 December an outside review of v1 found a real flaw, and v2 fixes it.

**The flaw (v1).** `land()` treated every tUSD8 that reached the factory during a landing as that landing's money. Suppose Alice pays an escrow deposit through Aevdoor: the escrow records Aevdoor as the buyer. Mallory then writes her own intent that calls `refund(id)` with herself as `refundTo`, sends two units to its address and lands it. The escrow refunds Alice's 100 tUSD8 to Aevdoor mid-landing, and v1 sent it to Mallory. The review proved this with a passing Foundry test. No v1 target in the live record could do this: the starter kit's Checkout and InvoiceLink never send money back.

**The fix (v2).**
- A landing reverts (`UnexpectedInflow`) if the factory ends up holding more than that landing swept in. A target may only take tUSD8, never send any back.
- Every intent has a `maxAmount`, so an accidental tenfold overpayment isn't delivered in full: what's above the cap goes back.
- The rule for targets is written into the contract, the SDK (`REVIEW_RULE`, `allowedTargets`), the agent and this README: only contracts that settle to a party fixed in advance and give the caller no rights.

**What v2 can't detect**, and so leaves to that rule: rights a target gives the caller that aren't tUSD8, such as a ticket minted to Aevdoor. A test documents it.

**Tests.** The review's attack is a regression test (`test_v2_escrowRefundCantBeStolen`: the landing reverts, Mallory gets nothing, the deposit stays in the escrow), alongside the known-limit test, `maxAmount` tests and a fuzz test that nothing above the cap is ever delivered.

The review also found that the agent's limits lived only in the MCP process. v2 adds **`AevdoorAllowance`**: the owner funds it, and the agent's key can only pay Aevdoor addresses, for contracts the owner allowed, with refunds to the owner, within a per-payment cap and a daily cap, until an expiry. The owner can revoke the agent in one call. The live record shows it refusing on chain.

**A second finding, fixed and redeployed (10 December, late).** A follow-up review found that the allowance capped each payment's amount but not its keeper fee, and anyone may deliver a payment and collect that fee. A leaked agent key could therefore pay an allowed contract with a link whose fee is most of the amount, deliver it itself, and take up to the daily cap. `AevdoorAllowance` now refuses any payment whose fee is more than 5% of it (`FeeTooHigh`), with a test of the attack, a test at the limit and a fuzz test; the agent refuses the same links before sending. The fixed allowance is deployed and source-verified at [`0x417f93A78aA7Cb87Fdf809De53e7b520B0924560`](https://explorer-test.qday.info/address/0x417f93A78aA7Cb87Fdf809De53e7b520B0924560?tab=contract). The earlier one, [`0xcD56…E660`](https://explorer-test.qday.info/address/0xcD56b247378e87D06AFE09e341d3f42d3084E660), made the live payments and refusals in the record below and is superseded.

What the fee cap still allows: a leaked key can pay links with a fee of up to 5%, and deliver them itself to collect it, so at most 5% of the daily cap (0.05 tUSD8 at the demo's 1.00) can leak that way. That's accepted by design: keepers need a fee.

**A third finding: the allowlist names contracts, not payees (10 December, late).** If the owner allows a contract where anyone can create an invoice naming themselves as payee, a leaked agent key, or an agent talked into it, can pay an attacker's own invoice within the caps, and the fee cap doesn't help because the money leaves as a genuine payment. InvoiceLink works this way. The rule is therefore: **allow only contracts whose payee is fixed at deploy**, like the starter kit's Checkout. Both deploy scripts now allow only the checkout unless `EXTRA_TARGET` is set, and two tests pin the behaviour (`test_knownLimit_aContractWithOpenPayeesLetsAnyoneBeThePayee`, `test_fixedPayeeAllowlistStopsTheSameAttack`). The live demo allowance `0x417f…4560` was deployed with InvoiceLink allowed, before this was found; its owner removed it on 11 December with one call, `setTarget(InvoiceLink, false)` ([`0xb87b397b…`](https://explorer-test.qday.info/tx/0xb87b397bb70bdf941f5d1acbcb0656df22b01370dd2216170869f2d70ed5d212)), so it now allows only the fixed-payee Checkout. It holds 0.50 tUSD8, and the agent key is testnet-only. The fixed allowance has since paid live and refused a fee-heavy link on chain with `FeeTooHigh` (rows 10a–10c: [`0x8b47cbf3…`](https://explorer-test.qday.info/tx/0x8b47cbf366672d1471df19b40d52ce9c7841c0b19aee2c4feab4e4ecc1e82350), [`0x51db33d4…`](https://explorer-test.qday.info/tx/0x51db33d4b78aa946b5354fc005b75f103fecaefbf0a7e25819719bdc7a873a3d)).

## Live on Aevum testnet

Everything below can be checked on the [Aevum explorer](https://explorer-test.qday.info). **All source is verified there.**

| What | Address |
| --- | --- |
| **Aevdoor v2** | [`0xF173f2648bA53E11319bAF2bBd23331100e596AC`](https://explorer-test.qday.info/address/0xF173f2648bA53E11319bAF2bBd23331100e596AC?tab=contract) (verified) |
| **AevdoorAllowance**, the demo agent's limits (with the keeper-fee cap) | [`0x417f93A78aA7Cb87Fdf809De53e7b520B0924560`](https://explorer-test.qday.info/address/0x417f93A78aA7Cb87Fdf809De53e7b520B0924560?tab=contract) (verified) |
| AevdoorAllowance, first deployment: made rows 6a–7d and 9a below; superseded | [`0xcD56b247378e87D06AFE09e341d3f42d3084E660`](https://explorer-test.qday.info/address/0xcD56b247378e87D06AFE09e341d3f42d3084E660?tab=contract) (verified) |
| Demo merchant: the starter kit's Checkout, unchanged | [`0x10042f6A36562eD085495219C61939d644302286`](https://explorer-test.qday.info/address/0x10042f6A36562eD085495219C61939d644302286?tab=contract) (verified, partial match: same code, different metadata) |
| Aevdoor v1, superseded ([why](#security-review-and-v2)) | [`0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8`](https://explorer-test.qday.info/address/0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8?tab=contract) (verified) |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |

### v2: the whole story, in real transactions (10 December 2026, blocks 5,362,060–5,362,270)

Run with [`tools/live-run.sh`](tools/live-run.sh) and [`tools/live-other-team.sh`](tools/live-other-team.sh) from the deployer's wallet, which is also the demo merchant, every refund address and the allowance's owner. Each step is checked by the script. All 21 transactions are confirmed on chain; 7a, 7b and 7d are refusals and fail on purpose. Rows 9a and 9b were made afterwards from Claude Desktop, through the MCP agent, by a person approving the payment in chat. Rows 10a–10c are the fixed allowance in use.

| Step | What happened | Transaction |
| --- | --- | --- |
| 1a | Payment link announced: order 1, 0.20 tUSD8, delivery fee 0.01, deposit address [`0xc406…4Ad6`](https://explorer-test.qday.info/address/0xc4065DCada21a1bFe4527AE75e612591DD674Ad6) | [`0x92674dae…`](https://explorer-test.qday.info/tx/0x92674daea0bb6e84299dae5a43ebc473e7d96f9ad8a0d173499c618fcb060ee7) |
| 1b | A plain transfer of 0.25 tUSD8 to the deposit address (0.04 more than due) | [`0x09597835…`](https://explorer-test.qday.info/tx/0x0959783545d09e1a83eb4828d387ae74e9d71a0ec6f11dff59b93e9f8e6b4627) |
| 1c | Landed: the Checkout marks order 1 paid with exactly 0.20, 0.04 goes back to the refund address, the keeper earns 0.01 | [`0x6f38b1fc…`](https://explorer-test.qday.info/tx/0x6f38b1fc55c5deaa6e8cf9168b2ba04482a85f80d8969489d59427cc753435a2) |
| 2a | The same address paid again by mistake (0.21 tUSD8) | [`0xef50d51c…`](https://explorer-test.qday.info/tx/0xef50d51c49601138c05b98cc968401855c46d892b3fca501859ee5d8995d25ce) |
| 2b | Same address, later transaction: the Checkout refuses a second payment, so it all goes back (the address was reused) | [`0x977ff50a…`](https://explorer-test.qday.info/tx/0x977ff50aef589b5cb864101ad9ca52703a9b40e181b324d67f41057938f6a247) |
| 3a | Gasless: a wallet holding no tQDAY signed one EIP-3009 message; it was submitted for it, 0.21 tUSD8 to the deposit address | [`0x24559368…`](https://explorer-test.qday.info/tx/0x245593687124fa129fc00da473032ccc7dc2b6a2f39d9355f05e98d37b893f05) |
| 3b | Landed: order 2 paid; the payer never held tQDAY | [`0xc1a85030…`](https://explorer-test.qday.info/tx/0xc1a85030ed26b6dc003bc9ed37b74ce37d45ecb9890b746259d448e118b3804c) |
| 4a | 0.10 tUSD8 sent to a link that expires 40 seconds later | [`0x64d43568…`](https://explorer-test.qday.info/tx/0x64d43568077d73244ece535bc4b9403ec3394c078f5609583a58ad014e9c762a) |
| 4b | After expiry: returned to the refund address, the Checkout was never called | [`0x3936bbd3…`](https://explorer-test.qday.info/tx/0x3936bbd3cab91e1c2aea7735f91ae771900307bf6fbeb5e9ef1855c54c993323) |
| 5a | 0.05 tUSD8 sent, below the 0.21 minimum, so it waits | [`0x69a4f665…`](https://explorer-test.qday.info/tx/0x69a4f6658009b48babd807cbe7e1a76d9cc5658f8f27bd1a5fbd522165bfa6c8) |
| 5b | Cancelled by the refund address: all 0.05 back, no fee | [`0xe61ac5f2…`](https://explorer-test.qday.info/tx/0xe61ac5f2bc26deda0dd7ac5f431e15a4aa450e02ea04cce4910b9e3578c828e8) |
| 6a | **The agent pays from its on-chain allowance:** order 5, 0.21 tUSD8 to the deposit address, inside its 0.50 per-payment cap | [`0xad62adac…`](https://explorer-test.qday.info/tx/0xad62adac7969effc3675a0b2658d2e3a8e53009214b67dc4d33229567d02f820) |
| 6b | Delivered: order 5 paid; the agent's key never held the money | [`0x8669e74e…`](https://explorer-test.qday.info/tx/0x8669e74ecc07fde61187706ff0b9689f4424b7b26c9afaa3715a7c4c1978a8be) |
| 7a | **Refused on chain:** the agent tries to pay a contract its owner never allowed (`TargetNotAllowed`) | [`0xe6a3e598…`](https://explorer-test.qday.info/tx/0xe6a3e5988d05b89010dbd4892e74217955fd85ccb1ec52bbd40edd1066514095) |
| 7b | **Refused on chain:** 0.61 tUSD8 is over the agent's 0.50 per-payment cap (`OverPerPayment`) | [`0x6c28eaf1…`](https://explorer-test.qday.info/tx/0x6c28eaf160e67f26c9033c3b2d54a4a0698ef23bb5c0a38c282325493d37cb82) |
| 7c | The owner revokes the agent in one call | [`0x778c1907…`](https://explorer-test.qday.info/tx/0x778c1907706572578af26dcccdf1412f5ca19266c98cc61ee1b924a27fb38c22) |
| 7d | **Refused on chain:** after the revoke, the agent can't pay at all (`NotAgent`) | [`0x79644b50…`](https://explorer-test.qday.info/tx/0x79644b506a4de9a6e5c9c79e7ec6664a5f6fc7336f741ca7b8e8733be445c85f) |
| 7e | The owner gives the agent back the same limits | [`0x9f2022db…`](https://explorer-test.qday.info/tx/0x9f2022dbe1920e3b59a72bd59f3f2b3a51399dc352eb9b8b8ce89b09c8cc84c2) |
| 8a | An invoice created on [InvoiceLink](https://github.com/gempal007/invoicelink), another team's live contract (0.15 tUSD8) | [`0x434339bb…`](https://explorer-test.qday.info/tx/0x434339bb2bb8d9e9898df18e39926753b15f23da37d8e69c50a83353e135e69e) |
| 8b | A plain transfer of 0.16 tUSD8 to its Aevdoor address [`0x84c6…D041`](https://explorer-test.qday.info/address/0x84c6cfeD5dA0A685F0f60fD3E84f12ABeBA1D041) | [`0xbd691b89…`](https://explorer-test.qday.info/tx/0xbd691b89047f61138ccfe86d78f6275cc4d8404111f159cd1f9de632adc4dce0) |
| 8c | Landed: InvoiceLink marks the invoice paid, its code unchanged | [`0xce913258…`](https://explorer-test.qday.info/tx/0xce913258d0ec1fd1d0e70a23d5f4eaaa24e6c16b1da6f8fefab183080ee3f9dd) |
| 9a | **Claude Desktop pays through the MCP agent:** a user asks Claude to check invoice 0042, Claude shows the check, the user says yes, and the agent pays 0.21 tUSD8 from its on-chain allowance. In the same session it refused a forged copy of the invoice and an over-limit 0.61 invoice | [`0xd08bf482…`](https://explorer-test.qday.info/tx/0xd08bf4828e3a6694af7f2149534a0517eb82586aa0ef9184693216defcfec1ce) |
| 9b | Delivered by the keeper six blocks later: order `0x8682…7b6d` paid | [`0x96a5523c…`](https://explorer-test.qday.info/tx/0x96a5523cb28b44cd1572d771b8f9cdf86916a760a283039d2341e9cbd4c6b17a) |
| 10a | **The fixed allowance in use** (`0x417f…4560`, 11 December): the agent pays an order 0.21 tUSD8, fee 0.01, inside every limit | [`0x8b47cbf3…`](https://explorer-test.qday.info/tx/0x8b47cbf366672d1471df19b40d52ce9c7841c0b19aee2c4feab4e4ecc1e82350) |
| 10b | Delivered by the live keeper eight blocks later: the order is paid | [`0xefc465a4…`](https://explorer-test.qday.info/tx/0xefc465a4e51778ef1efab9defb89dfea0f593d2898fe75746adbf6c7a5f0883a) |
| 10c | Refused on chain: a link whose keeper fee is 0.10 of a 0.20 payment (`FeeTooHigh`, limit 0.01) | [`0x51db33d4…`](https://explorer-test.qday.info/tx/0x51db33d4b78aa946b5354fc005b75f103fecaefbf0a7e25819719bdc7a873a3d) |

After the run, Aevdoor v2 holds 0 tUSD8.

### Demo scenarios: four test wallets, every delivery by the live keeper (11 December 2026)

These are **test wallets made for the demo, not customers**. The people are characters that show why each payment route matters. Each wallet is its own refund address; the merchant is the demo Checkout; and every delivery and return below was done by the live keeper at `aevdoor.duckdns.org`, which also submitted Kemi's signed payment for her. The wallets were funded from the faucet. Rerun it with `WALLETS=<folder of cast wallet files> node agent/scripts/scenarios.mjs`; it checks every outcome on chain and stops on the first surprise.

| Step | What happened | Transaction |
| --- | --- | --- |
| S1a | Amara owes a print shop 0.31 tUSD8 (0.30 for 50 event flyers + 0.01 delivery). Her wallet only has a Send button, so she sends a round 0.35 to the link's address `0x9994794d1145fE86F6293eb4Ea134e2dbe48B498` | [`0xa57d8947…`](https://explorer-test.qday.info/tx/0xa57d8947c073fd17707afc89fa0556ecddfeb9b05ab2692c23c6d65a7e9b382a) |
| S1b | The live keeper delivers it: the order is paid exactly 0.30, the 0.04 extra goes back to Amara, the keeper earns 0.01 | [`0xf2b2d337…`](https://explorer-test.qday.info/tx/0xf2b2d3375d873efefece89bfec9295e7f1fd441a8836d6ec300f6f07246a82f4) |
| S2a | Tunde renews a domain for 0.41 tUSD8 from a wallet that can only make plain transfers, like an exchange withdrawal | [`0x175d57d8…`](https://explorer-test.qday.info/tx/0x175d57d8b713bb971f83e83639610ec3d0366b3ed99c5db49a2d3f7a6bed67e1) |
| S2b | Delivered by the keeper: the domain order is paid | [`0x353a8cd9…`](https://explorer-test.qday.info/tx/0x353a8cd912d206bd060e465ceaf4afc1949bd866804a3c2f3900c48d21928802) |
| S2c | His bookkeeping tool repeats the payment: another 0.41 to the same address | [`0x9b541ae4…`](https://explorer-test.qday.info/tx/0x9b541ae4f0710c68c91c934832280d023db6e8267b67bba73dee30cf9bc9135e) |
| S2d | The Checkout refuses a second payment for the same order, so it comes back: 0.40 to Tunde, and 0.01 to the keeper for returning it (a refund address that returns it itself pays no fee) | [`0x05a3aba3…`](https://explorer-test.qday.info/tx/0x05a3aba378efce4946b5086db525c018d3e5e7fb682366f7108590f190cee96c) |
| S3a | Kemi pays a 0.26 tUSD8 tutoring session. She holds no gas token, so she signs one message and the live keeper submits it for her | [`0x3fdd1a06…`](https://explorer-test.qday.info/tx/0x3fdd1a0622da5170a3f90f357efd84d1ba6525bb6b78b954f511cf85a57a0780) |
| S3b | Delivered: the session is paid and Kemi spent no gas at all | [`0x2226632e…`](https://explorer-test.qday.info/tx/0x2226632e4bad0083f0053974c1a8ecd0f5b2c62f7b688ec246944178f8e7699d) |
| S4a | Bayo starts paying a 0.51 tUSD8 phone repair with a 0.10 first instalment; below the minimum, so it waits at the address | [`0x2430f6aa…`](https://explorer-test.qday.info/tx/0x2430f6aadda38a50ef2ba6b52a67c33e902217e6abb30cfbbabb38a30722e66c) |
| S4b | The shop says the part is out of stock. Bayo, the link's refund address, cancels: all 0.10 back to him, no fee, and the order was never paid | [`0x4da6ad77…`](https://explorer-test.qday.info/tx/0x4da6ad77334cf10aabafc252e5c60864c614c0ddfc8c99ba5719e748838e11dd) |

### v1 record (superseded, kept for the record)

v1 ran the same story earlier the same day, plus the problem itself (step 1) and Claude Desktop paying through the MCP server (rows 8a–8c of the agent table). The flows it shows are unchanged in v2.

#### The story on v1

Run with [`tools/live-run.sh`](tools/live-run.sh) and [`tools/live-other-team.sh`](tools/live-other-team.sh) from the deployer's wallet, which is also the demo merchant and every refund address. Each step is checked by the script, and every transaction below was confirmed on chain (status 1).

| Step | What happened | Transaction |
| --- | --- | --- |
| 1 | A plain transfer of 0.05 tUSD8 straight to the Checkout: the money arrives, no order is paid | [`0x751484fd…`](https://explorer-test.qday.info/tx/0x751484fd52e19cc0e9afb22d36ea9e3ff25375989949eedce04dcaed567f75a2) |
| 2a | Payment link announced: order 1, 1 tUSD8, delivery fee 0.01, deposit address [`0x500f…EF27`](https://explorer-test.qday.info/address/0x500f0a143235046336148E633455bD21C8a5EF27) | [`0xb9b00402…`](https://explorer-test.qday.info/tx/0xb9b00402fe46e181f6f8cdbe7a29f84cccad8c647d97f4f30f43490e122e02f3) |
| 2b | A plain transfer of 1.21 tUSD8 to the deposit address (0.2 more than due) | [`0x7bef7ced…`](https://explorer-test.qday.info/tx/0x7bef7ced079f3902b58c4c9df51f9937685f7d4cd410dc31bd91a89ea37c110e) |
| 2c | Landed: the Checkout marks order 1 paid with exactly 1 tUSD8, 0.2 goes back to the refund address, the keeper earns 0.01 | [`0x23917657…`](https://explorer-test.qday.info/tx/0x239176577b2480188afafb4535f508b29091e7c3e5914c912459961595996381) |
| 3a | The same address paid again by mistake (1.01 tUSD8) | [`0x9138152f…`](https://explorer-test.qday.info/tx/0x9138152f440cffedfd42263849b1a29b3ea991db4a46b5234b88980d7a3be5ef) |
| 3b | Same address, later transaction: the Checkout refuses a second payment, so 1 tUSD8 goes back. The address was reused | [`0x5e7928c1…`](https://explorer-test.qday.info/tx/0x5e7928c1781b2e0d46707d00d51d42d40ecf20ea7b095c9573350f7714ef3b92) |
| 4a | Gasless: a wallet holding no tQDAY signed one EIP-3009 message; it was submitted for it, 1.01 tUSD8 to the deposit address | [`0x4ad4ebc3…`](https://explorer-test.qday.info/tx/0x4ad4ebc333196f91567d4b3821a9d58a730a1ddb2b0b13e27545257878ecfdf2) |
| 4b | Landed: order 2 paid; the payer never held tQDAY | [`0x5d9ada29…`](https://explorer-test.qday.info/tx/0x5d9ada29f7b9f73e5877adf846d4e715d792b94af2972fa82c7ececc793f1a21) |
| 5a | 0.5 tUSD8 sent to a link that expires 40 seconds later | [`0x63910ac1…`](https://explorer-test.qday.info/tx/0x63910ac17e8cbfbfcf43f9e43c8fd8a31f59dbf7847b39375b09e5b195eab677) |
| 5b | After expiry: returned to the refund address; the Checkout was never called | [`0x3a3d878c…`](https://explorer-test.qday.info/tx/0x3a3d878c32b3319f7a1b80b70e3b57cf3b87268b0c0652c1f46d4f550dafac5c) |
| 6a | 0.3 tUSD8 sent, below the 1.01 minimum, so it waits | [`0x10655b81…`](https://explorer-test.qday.info/tx/0x10655b814ad9a6f561b6b4d08f48921356506c575dd0aeccbb082d959dde643c) |
| 6b | Cancelled by the refund address: all 0.3 back, no fee | [`0x68a3c5dc…`](https://explorer-test.qday.info/tx/0x68a3c5dc2153a956cdfbfe5c0e2bcee64aae16159834d7d9621ae15d4cb66235) |

#### Another team's contract on v1

[InvoiceLink](https://github.com/gempal007/invoicelink) is another project in this challenge, live at [`0xF34b…2da0`](https://explorer-test.qday.info/address/0xF34b15038D3235BA70E2Da10697E1BFAc4eA2da0). Anyone can create an invoice on it, and `pay(bytes32)` settles by invoice id, so a plain transfer to an Aevdoor address pays it.

| Step | What happened | Transaction |
| --- | --- | --- |
| 7a | An invoice created on InvoiceLink (0.75 tUSD8) | [`0x66e0a507…`](https://explorer-test.qday.info/tx/0x66e0a507d76fd1ea51d532da839ce387855824b7739ff6f9536ee2e3e69a7cf7) |
| 7b | A plain transfer of 0.76 tUSD8 to its Aevdoor address [`0x5A75…8114`](https://explorer-test.qday.info/address/0x5A758dfb0BA6bB4c7565dfa6A6B26e8416f68114) | [`0x37b47a00…`](https://explorer-test.qday.info/tx/0x37b47a00ee4e4861eed6668050d8566bd42445f303848cf0490b50e2d315f221) |
| 7c | Landed: InvoiceLink marks the invoice paid, its code unchanged | [`0x1810ba25…`](https://explorer-test.qday.info/tx/0x1810ba25c470f089cd5c7eb5f1417a0e7df28b3740cbe3f77f8907a235f5afcc) |

#### Claude Desktop pays an invoice, and refuses a tampered one (v1)

Claude Desktop with the Aevdoor MCP server ([`agent/`](agent/)), its own testnet wallet set up by [`tools/setup-claude-desktop.sh`](tools/setup-claude-desktop.sh), limits of 5 tUSD8 a payment and 20 a day. Delivery by the always-on keeper at [`aevdoor.duckdns.org`](https://aevdoor.duckdns.org/api/health).

| Step | What happened | Transaction |
| --- | --- | --- |
| 8a | Asked to pay "invoice 0042" where the message named a different address from the link's (`0xfd02…7aD0` instead of `0x60A1…178D`): **refused**, explaining the mismatch and advising the payer to confirm through a channel they trust | none: nothing was sent |
| 8b | The same invoice with the matching address, at most 3 tUSD8: checked, then paid with a plain transfer of 1.01 tUSD8 from the agent's wallet | [`0xc15ec32a…`](https://explorer-test.qday.info/tx/0xc15ec32a3990300fbbfa3ac6dd8fc267af20b58941aa30f25ba5c57e12081d3e) |
| 8c | Delivered by the keeper 22 blocks later, without anyone pressing anything: the Checkout marks order `0x6b77…964e` paid, the keeper earns 0.01 | [`0x48dbee4e…`](https://explorer-test.qday.info/tx/0x48dbee4e69b01c0a9b8991447909583580b6ab19b24280293be81268e9f011a3) |

After these runs, Aevdoor v1 holds 0 tUSD8.

## Screens

| A payment link | Paid | Making a link | On a phone |
| --- | --- | --- | --- |
| ![Pay page](docs/screenshots/pay.png) | ![Paid](docs/screenshots/paid.png) | ![Home](docs/screenshots/home.png) | ![Phone](docs/screenshots/phone.png) |

## What has been verified

| Check | Where | Result |
| --- | --- | --- |
| 37 contract tests: delivery into a vault and into the starter kit's Checkout (copied unchanged), exact price with overpayment refunded, second payment bounced, address reused across transactions, below-minimum waits, expiry, failing and code-less targets, partial takes, cancel, fee rules, blocked refund address and target, stray tQDAY, reentry, an under-gassed keeper, validation; a fuzz test that every unit ends at the target, the keeper or the refund address; **v2:** the review's escrow attack reverts, `maxAmount` caps delivery (fuzzed), the remaining caller-rights limit kept as a test | `test/Aevdoor.t.sol` (Foundry, each call its own transaction) | pass |
| 18 allowance tests: an allowed order paid and delivered; a fee-heavy link refused (`FeeTooHigh`), a fee at the 5% cap allowed and a fuzz test of the cap; the open-payee limit kept as a test, and a fixed-payee allowlist shown to stop it; every refusal (not the agent, revoked, expired, contract not allowed, refund pointed elsewhere, per-payment cap, daily cap and the next day, amount outside the intent, expired intent); owner-only controls; a fuzz test that the daily cap is never exceeded | `test/AevdoorAllowance.t.sol` | pass |
| The same flows against the **real tUSD8** on a fork of Aevum testnet, including a payer with zero tQDAY paying gaslessly | `test/fork/` (`AEVUM_FORK=1`) | pass |
| Address reuse in real, separate transactions on a fork of Aevum (Shanghai): code and nonce cleared, second payment refunded in full | `tools/e2e-fork.sh` | pass |
| The SDK and the contract compute the same intent hash and deposit address | `test_sdkVector` and `sdk/test` | equal |
| Keeper: API registration, plain transfer, automatic landing, discovery from an announcement, expiry refund, restart, gasless relay (bad signature, wrong recipient and replay refused) | `keeper/test` on a fork | 6 pass |
| MCP agent through a real MCP client: honest link explained, forged address refused with nothing moved, lookalike Aevdoor ignored, limits and allowlist enforced, paid and delivered, receipt reported; paying from the on-chain allowance, refusing before sending when the chain would refuse, refusing links that refund someone else, refusing after a revoke; a damaged link refused with a plain reason, a payment found from its address alone (on chain or from the keeper), and a keeper answering with a different payment not believed; a link whose fee is most of the payment refused | `agent/test` on a fork | 17 pass |
| Website in Chrome: make a link, pay it with a plain transfer, see it delivered; desktop and phone, no console errors | `web/test/walkthrough.py` with `tools/local-stack.sh` | works |
| No Cancun opcodes in any deployed bytecode | `tools/check-shanghai.mjs` in CI | pass |
| The whole story on Aevum testnet itself, in real transactions, including another team's contract and the agent's on-chain refusals | `tools/live-run.sh`, `tools/live-other-team.sh` | [21 v2 transactions and 17 v1, all as expected, plus a payment made from Claude Desktop](#live-on-aevum-testnet) |
| Source of every deployed contract matches this repository | QDay's explorer (Blockscout) | [verified](https://explorer-test.qday.info/address/0xF173f2648bA53E11319bAF2bBd23331100e596AC?tab=contract) |

## Trust model and limits

- **No owner, no admin, no fee, no upgrade.** The only ways money moves are `land` and `cancel`, under the rules above.
- **Holds nothing.** Aevdoor keeps no balances between transactions, and a landing only spends what it swept in. A contract can only take the exact amount approved for that delivery; the approval is revoked in the same transaction.
- **The payer trusts whoever made the link**, as with any invoice. The page and the agent show exactly what the link does and recompute the address; a forged address doesn't match.
- **The refund address should be one its owner controls**, never an exchange deposit address.

**Honest limits:**
- **Not audited.** About 360 lines (plus 140 for the allowance) with unit, fuzz and fork tests and a public live run. Use small amounts.
- **Only point a link at a contract that settles to a party fixed in advance and gives the caller nothing.** Every target sees Aevdoor as `msg.sender`. Anything a target gives the caller (a ticket or NFT minted to it, an escrow buyer role, a deposit credited to it) belongs to Aevdoor, and anyone can write an intent to take it. v2 refuses the case it can detect: a landing reverts if a target sends tUSD8 back during it. The ticket case is kept as a test (`test_v2_knownLimit_rightsGivenToTheCallerCanBeTaken`) so it isn't forgotten. The SDK states the rule (`REVIEW_RULE`) and its address check accepts a list of reviewed contracts; the agent's allowance only pays contracts its owner allowed, so the same rule applies to that list: allow only contracts whose payee is fixed at deploy (see [Security](#security-review-and-v2)). The starter kit's Checkout and InvoiceLink settle to a merchant fixed at creation, so they're safe.
- **A merchant's refund to the "payer" would reach Aevdoor and stay there.** Contracts that refund their recorded payer (Tagih, AevumBill) would send it to Aevdoor, where v2 won't let anyone take it, so it would be stuck. That's why those aren't in the live record.
- **The lander uses `SELFDESTRUCT`.** It works on Aevum (Shanghai rules), and under EIP-6780 a contract created and destroyed in the same transaction is still removed, which is how the lander works. It's still a deprecated opcode: before mainnet the plan is a per-payment account that also makes the call, which would give every payment its own `msg.sender`.
- **No exchange lists tUSD8 on testnet.** The exchange case is a plain transfer, which is shown; a real exchange withdrawal waits for mainnet.
- **Payers sending a plain transfer need a little tQDAY for gas**, as for any transfer. The gasless option needs none.
- **One delivery bot runs today.** Anyone can deliver, including the payer from the pay page.

## Architecture

```mermaid
flowchart TB
    subgraph People["People and agents"]
        PAY["Payer<br/>any wallet or exchange"]
        AG["AI agent<br/>MCP: explain · pay · status"]
        M["Merchant<br/>makes links"]
    end
    subgraph Web["Static site"]
        UI["Pay page and link maker<br/>reads the chain directly"]
    end
    subgraph Svc["Keeper (VPS)"]
        KP["Finds intents, lands them,<br/>relays gasless payments"]
    end
    subgraph Aevum["Aevum testnet"]
        AD[("Aevdoor")]
        ADDR["Deposit addresses"]
        TGT["Any contract<br/>(Checkout, InvoiceLink, …)"]
        TK["tUSD8"]
    end
    PAY -->|transfer| ADDR
    AG -->|transfer, after checking| ADDR
    M --> UI
    UI -->|register| KP
    KP -->|land| AD
    UI -->|land, if the bot is slow| AD
    AD -->|sweep| ADDR
    AD -->|approve · call · revoke| TGT
    AD --- TK
```

| Path | What it is |
| --- | --- |
| `src/Aevdoor.sol` | The contract and its lander (Solidity 0.8.24, Shanghai) |
| `test/` | Unit and fuzz tests, fork tests with the real tUSD8, the starter kit's Checkout (unchanged) and test targets |
| `script/` | Deploy Aevdoor and the demo Checkout to Aevum testnet |
| `sdk/` | `aevdoor`: intents, addresses, verification, explanations, links, landing, gasless typed data |
| `keeper/` | Delivery bot and HTTP API (`/intents`, `/relay`, `/health`) |
| `agent/` | MCP server for AI agents |
| `web/` | The website (Vite, static) |
| `tools/` | Shanghai opcode check, fork end-to-end, local stack, live runs |
| `deploy/` | systemd and Caddy for the keeper and the website |

## Run it

```bash
git clone --recursive https://github.com/phoenix-2203/aevdoor && cd aevdoor

forge test                                          # unit and fuzz tests
AEVUM_FORK=1 forge test --match-path 'test/fork/*'  # the real tUSD8 on a fork of Aevum testnet
tools/e2e-fork.sh                                   # address reuse in real transactions on a fork

(cd sdk && npm ci && npm test)
(cd keeper && npm ci && AEVUM_FORK=1 npm test)
(cd agent && npm ci && AEVUM_FORK=1 npm test)

# everything locally on a fork of Aevum: Aevdoor, Checkout, a funded payer, the keeper and the site
(cd web && npm ci && npm run build) && tools/local-stack.sh
```

Needs Foundry and Node 22. **Deploy your own:** `MERCHANT=0x… OWNER=0x… AGENT=0x… forge script script/DeployV2.s.sol --rpc-url aevum --account <keystore> --sender <OWNER> --broadcast --legacy` (Aevdoor, a demo Checkout and an agent allowance), or `script/Deploy.s.sol` for Aevdoor alone. When the public RPC is busy, pass `--gas-price 1000000000 --timeout 180`. **Run the keeper and the site:** see [`deploy/README.md`](deploy/README.md).

## Roadmap

- **Exchange withdrawals** as soon as tUSD8 is listed: the address is already what an exchange needs.
- **A per-payment caller:** have each deposit address make its own contract call, so every payment has its own `msg.sender` and contracts that give the caller rights become safe targets too. This also retires `SELFDESTRUCT`.
- **Pair with an ERC-4337 spending account** (for example Worst Hour's hourly cap in validation): an Aevdoor deposit address is just another allowed recipient.
- **More payment types:** subscriptions (a standing address that pays each period's invoice), payroll top-ups.
- **Hosted API and webhooks** for apps that want links and receipts without running a keeper.
- **More keepers,** and a keeper that registers its identity once an ERC-8004 registry is on Aevum.
- **Outside audit** before mainnet.

## How this was built

I designed Aevdoor, made the product and security decisions, and ran every deployment and live transaction from my own wallets. I used Claude (Anthropic) as a coding assistant across the contracts, tests, SDK, keeper, agent, site and docs. Every claim here is backed by a test or by a transaction you can open on the explorer.

---

Built by [phoenix-2203](https://github.com/phoenix-2203) in Lagos.
