# Judging Aevdoor in three minutes

[Demo video](https://youtu.be/BHc2Wnompb8) · [DoraHacks BUIDL](https://dorahacks.io/build/54035) · [Live site](https://aevdoor.duckdns.org/) · [README](README.md)

Aevdoor gives each payment its own address on QDay's Aevum testnet. A plain tUSD8 transfer to it, from any wallet or an AI agent that can only transfer, makes the contract call the payment was made for. In the same transaction, anything the contract doesn't take goes back.

## The three-minute path

1. **Watch the demo** (under 3 min): [youtu.be/BHc2Wnompb8](https://youtu.be/BHc2Wnompb8)
2. **Open the live site:** https://phoenix-2203.github.io/aevdoor/. Press **Send it** in "Send a payment through a door", then **Swap the refund address** under "The address is the instructions" to see the deposit address recomputed in your browser.
3. **Check one real payment on the explorer:** order 1 on v2 was sent as a plain transfer in [`0x09597835…`](https://explorer-test.qday.info/tx/0x0959783545d09e1a83eb4828d387ae74e9d71a0ec6f11dff59b93e9f8e6b4627) and delivered in [`0x6f38b1fc…`](https://explorer-test.qday.info/tx/0x6f38b1fc55c5deaa6e8cf9168b2ba04482a85f80d8969489d59427cc753435a2), with the 0.04 overpayment returned in the same transaction.
4. **Check an on-chain refusal:** the agent tried to pay a contract its owner never allowed, and the allowance contract refused it: [`0xe6a3e598…`](https://explorer-test.qday.info/tx/0xe6a3e5988d05b89010dbd4892e74217955fd85ccb1ec52bbd40edd1066514095) (a failed transaction, on purpose).
5. **Read the contract,** verified on the explorer: [Aevdoor v2](https://explorer-test.qday.info/address/0xF173f2648bA53E11319bAF2bBd23331100e596AC?tab=contract) · [AevdoorAllowance](https://explorer-test.qday.info/address/0x417f93A78aA7Cb87Fdf809De53e7b520B0924560?tab=contract).

## The seven criteria, with evidence

| Criterion | Where to look |
| --- | --- |
| **1. User experience and presentation** | The [live site](https://phoenix-2203.github.io/aevdoor/), in light and dark: a payment simulator, a live address recomputation, and a pay page that explains every link in one sentence and offers three ways to pay (any wallet, this browser, or gasless). Every state is designed: loading, waiting, part-paid, delivering, paid, returned, expired, damaged link, chain unreachable. |
| **2. Demo** | The [video](https://youtu.be/BHc2Wnompb8), and [the live record in the README](README.md#live-on-aevum-testnet): every transaction links to the explorer. It covers overpayment refunded, a mistaken second payment returned, gasless payment, expiry, cancel, another team's contract, and an agent paying within its limits and being refused outside them. It also includes a real payment made from Claude Desktop through the MCP agent, after the person approved it in chat ([`0xd08bf482…`](https://explorer-test.qday.info/tx/0xd08bf4828e3a6694af7f2149534a0517eb82586aa0ef9184693216defcfec1ce)). Four demo scenarios with separate test wallets (rounding up, a repeated payment, a gasless payment, a cancel) show the live keeper delivering and returning money on its own. |
| **3. Documentation** | [README](README.md) (problem, architecture diagram, addresses, trust model, honest limits, how to run), [deploy guide](deploy/README.md) with environment variables, the [SDK](sdk/) with types, and this file. |
| **4. Innovation** | Among the 142 builds listed on 10 December, the only deposit-address primitive, and as far as we can find the only one shown paying another team's unmodified contract ([InvoiceLink](https://explorer-test.qday.info/tx/0xce913258d0ec1fd1d0e70a23d5f4eaaa24e6c16b1da6f8fefab183080ee3f9dd)). For agents, the payment action can't be pointed anywhere else: a swapped address fails the check. |
| **5. Technical quality** | Contract tests for both contracts (unit, fuzz, and fork tests against the real tUSD8), a real-transaction end-to-end test in CI, a check that no bytecode uses opcodes Aevum doesn't support (Aevum runs Shanghai rules), plus SDK, keeper and agent tests. A security finding from an outside review was fixed in v2 and is kept as a regression test (see [Security](README.md#security-review-and-v2)). |
| **6. Real-world utility** | Payers pay the way they already can; merchants keep their contracts; agents get one safe way to pay any contract. Business model: [README, Business](README.md#business). |
| **7. Safety, trust and controls** | The contract has no owner, no admin and no fee. Each link carries an expiry and a maximum amount; the refund address can cancel at any time; every outcome is an event. The agent's money sits in an on-chain [`AevdoorAllowance`](src/AevdoorAllowance.sol): allowed contracts only, refunds only to the owner, a per-payment cap, a daily cap, an expiry and one-call revoke. A late review finding (the keeper fee wasn't capped) is fixed with a 5% cap and tests, and the fixed allowance is deployed and verified; the agent enforces the same cap. A third finding, that the allowlist names contracts rather than payees, is documented with tests, and the deploy scripts now allow only fixed-payee contracts by default; the fixed allowance has paid live and refused a fee-heavy link with `FeeTooHigh` on chain ([`0x51db33d4…`](https://explorer-test.qday.info/tx/0x51db33d4b78aa946b5354fc005b75f103fecaefbf0a7e25819719bdc7a873a3d)); the live allowance's InvoiceLink entry was removed on chain ([`0xb87b397b…`](https://explorer-test.qday.info/tx/0xb87b397bb70bdf941f5d1acbcb0656df22b01370dd2216170869f2d70ed5d212)) (see [Security](README.md#security-review-and-v2)). All of these are shown live, including refusals. |

## Addresses (Aevum testnet, chain 44005)

| | Address |
| --- | --- |
| Aevdoor v2 | [`0xF173f2648bA53E11319bAF2bBd23331100e596AC`](https://explorer-test.qday.info/address/0xF173f2648bA53E11319bAF2bBd23331100e596AC) |
| AevdoorAllowance (the agent's limits) | [`0x417f93A78aA7Cb87Fdf809De53e7b520B0924560`](https://explorer-test.qday.info/address/0x417f93A78aA7Cb87Fdf809De53e7b520B0924560) |
| AevdoorAllowance, first deployment (made the live agent payments and refusals) | [`0xcD56b247378e87D06AFE09e341d3f42d3084E660`](https://explorer-test.qday.info/address/0xcD56b247378e87D06AFE09e341d3f42d3084E660) |
| Demo Checkout (the starter kit's, unchanged) | [`0x10042f6A36562eD085495219C61939d644302286`](https://explorer-test.qday.info/address/0x10042f6A36562eD085495219C61939d644302286) |
| Aevdoor v1 (superseded; its 17 transactions remain in the record) | [`0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8`](https://explorer-test.qday.info/address/0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8) |
| Delivery bot | [`aevdoor.duckdns.org/api/health`](https://aevdoor.duckdns.org/api/health) |

## Run the tests yourself

```bash
git clone --recursive https://github.com/phoenix-2203/aevdoor && cd aevdoor
forge test                          # both contracts: unit and fuzz tests
AEVUM_FORK=1 forge test             # adds fork tests against the real tUSD8
(cd sdk && npm ci && npm test)
```
