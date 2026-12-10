import "./style.css";
import QRCode from "qrcode";
import { getAbiItem, getAddress } from "viem";
import {
  AEVUM,
  aevdoorAbi,
  depositAddress,
  describeCall,
  explain,
  gaslessTransferTypedData,
  getLogsChunked,
  intentFromParam,
  intentHash,
  intentToParam,
  readLanderCodeHash,
  readStatus,
  validateIntent,
  NO_AMOUNT,
} from "aevdoor";
import { config } from "./config.js";
import { publicClient, erc20Abi, tusd8, explorerTx, explorerAddress, connectWallet, send, plain } from "./chain.js";
import { plate, escape } from "./plate.js";

const main = document.querySelector("main");
const $ = (sel) => main.querySelector(sel);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const LANDED = getAbiItem({ abi: aevdoorAbi, name: "Landed" });
const BOUNCED = getAbiItem({ abi: aevdoorAbi, name: "Bounced" });
const REASONS = ["the link had expired", "the contract refused it", "the refund address cancelled it"];

function stop(message) {
  main.innerHTML = `<h1>This payment link can't be used</h1><p class="note bad">${escape(message)}</p><p><a href="./">Make a new payment link</a></p>`;
}

async function start() {
  const q = new URLSearchParams(location.search);
  if (!q.get("i")) return stop("The link is missing its payment details. Ask whoever sent it for the full link.");
  let intent;
  try {
    intent = intentFromParam(q.get("i"));
  } catch {
    return stop("The link is damaged: its payment details can't be read. Ask for the link again.");
  }
  if (!config.aevdoor) return stop("This site isn't connected to an Aevdoor contract yet.");

  let landerCodeHash;
  try {
    landerCodeHash = await readLanderCodeHash(publicClient, config.aevdoor);
  } catch {
    return stop(`Can't read the Aevdoor contract at ${config.aevdoor} on Aevum testnet. Check your connection and reload.`);
  }
  const address = depositAddress({ factory: config.aevdoor, intent, landerCodeHash });
  const problems = validateIntent(intent, { factory: config.aevdoor, landerCodeHash });
  if (problems.length) return stop(`The contract would refuse this payment: ${problems.join("; ")}.`);

  const call = describeCall(intent);
  const exact = intent.amountOffset === NO_AMOUNT;
  const due = intent.minAmount;
  const note = q.get("l"); // the sender's own label: shown as theirs, never as verified
  const expired = Number(intent.expiry) * 1000 < Date.now();

  const says =
    call.kind === "checkout.pay" && exact
      ? `Pays order <strong>${escape(short(call.orderId))}</strong> on the checkout <a href="${explorerAddress(intent.target)}" style="color:#fff">${short(intent.target)}</a> for exactly <strong>${tusd8(call.amount)}</strong>. Anything above <strong>${tusd8(due)}</strong>, or everything if it can't be delivered, goes to the refund address <a href="${explorerAddress(intent.refundTo)}" style="color:#fff">${short(intent.refundTo)}</a>.`
      : `Delivers what you send into <a href="${explorerAddress(intent.target)}" style="color:#fff">${short(intent.target)}</a>. ${escape(explain(intent))}`;

  main.innerHTML = `
    <h1>${expired ? "This link has expired" : `Send ${exact ? "" : "at least "}${tusd8(due)}`}</h1>
    ${note ? `<p class="lede">Note from the sender: “${escape(note)}”</p>` : ""}
    <div id="plate"></div>
    <p class="quiet">This address is worked out from the payment's instructions, so it can't be pointed anywhere else. Aevdoor <a href="${explorerAddress(config.aevdoor)}">${short(config.aevdoor)}</a> on Aevum testnet checked it for you just now.</p>
    ${expired ? `<p class="note bad">Anything sent now goes straight back to ${short(intent.refundTo)}. Ask the sender for a new link.</p>` : ""}

    <section id="pay">
    <h2>Pay</h2>
    <ol class="payways">
      <li><h3>From any wallet or exchange</h3>
        <p>Send ${exact ? "exactly" : "at least"} <span class="amount">${tusd8(due)}</span> to this address on Aevum testnet (chain ${AEVUM.chainId}). A plain transfer is enough.</p>
        <p class="mono" id="addr">${address}</p>
        <div class="row"><button class="secondary" id="copy">Copy address</button></div>
        <canvas class="qr" id="qr" aria-label="QR code that opens a ${tusd8(due)} transfer to the deposit address"></canvas>
      </li>
      <li><h3>From this browser</h3>
        <p>Your wallet sends ${tusd8(due)} to the address. You need a little tQDAY for gas.</p>
        <div class="row"><button id="pay-wallet">Send ${tusd8(due)}</button></div>
      </li>
      ${config.keeper ? `<li><h3>Without gas</h3>
        <p>You sign one message; the delivery service sends it for you. You need tUSD8 but no tQDAY.</p>
        <div class="row"><button id="pay-gasless">Sign and pay without gas</button></div>
      </li>` : ""}
    </ol>
    </section>
    <p id="pay-msg" hidden></p>

    <h2>Delivery</h2>
    <ol class="steps" id="steps"></ol>
    <div class="row" id="actions"></div>
    <div id="history"></div>`;

  $("#plate").append(plate(address, says));
  $("#copy").onclick = async () => {
    await navigator.clipboard.writeText(address);
    $("#copy").textContent = "Copied";
    setTimeout(() => ($("#copy").textContent = "Copy address"), 1600);
  };
  // EIP-681: wallets that read it open a tUSD8 transfer of the right amount to the deposit address.
  await QRCode.toCanvas($("#qr"), `ethereum:${AEVUM.token}@${AEVUM.chainId}/transfer?address=${address}&uint256=${due}`, {
    width: 168,
    margin: 2,
    color: { dark: "#14203a", light: "#ffffff" },
  });

  const msg = (text, kind = "") => {
    const m = $("#pay-msg");
    m.hidden = false;
    m.className = `note ${kind}`;
    m.innerHTML = text;
  };

  $("#pay-wallet").onclick = async () => {
    try {
      msg("Confirm the transfer in your wallet…");
      const wallet = await connectWallet();
      const hash = await send(wallet, { address: AEVUM.token, abi: erc20Abi, functionName: "transfer", args: [address, due] });
      msg(`Sent. <a href="${explorerTx(hash)}">View the transfer</a>. Delivery follows below.`, "good");
      poll();
    } catch (e) {
      msg(escape(plain(e)), "bad");
    }
  };

  if (config.keeper) {
    // Make sure the delivery service is watching this address (idempotent).
    fetch(`${config.keeper}/intents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: intentToParam(intent) }) }).catch(() => {});
    $("#pay-gasless").onclick = async () => {
      try {
        msg("Sign the payment in your wallet. It costs no gas.");
        const wallet = await connectWallet();
        const td = gaslessTransferTypedData({
          from: wallet.account.address,
          intent,
          factory: config.aevdoor,
          value: due,
          validBefore: BigInt(Math.floor(Date.now() / 1000) + 3600),
          salt: BigInt(Math.floor(Math.random() * 2 ** 48)),
          landerCodeHash,
        });
        if (getAddress(td.message.to) !== address) throw new Error("The signed address doesn't match this page. Nothing was signed.");
        const signature = await wallet.signTypedData({ account: wallet.account, ...td });
        msg("Signed. Sending it…");
        const r = await fetch(`${config.keeper}/relay`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...td.message, signature }, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
        });
        const body = await r.json();
        if (!r.ok) throw new Error(body.error);
        msg(`Paid without gas. <a href="${explorerTx(body.hash)}">View the transfer</a>. Delivery follows below.`, "good");
        poll();
      } catch (e) {
        msg(escape(plain(e)), "bad");
      }
    };
  }

  // ---------------------------------------------------------------- live delivery status
  const h = intentHash(intent);
  const outcomes = [];
  let scanned = config.fromBlock;
  let readySince;

  async function scan() {
    const head = await publicClient.getBlockNumber({ cacheTime: 0 });
    if (scanned > head) return;
    for (const event of [LANDED, BOUNCED]) {
      const logs = await getLogsChunked(publicClient, { address: config.aevdoor, event, args: { intentHash: h }, fromBlock: scanned, toBlock: head });
      for (const l of logs) outcomes.push({ kind: event.name, ...l.args, tx: l.transactionHash, block: l.blockNumber });
    }
    outcomes.sort((a, b) => Number(a.block - b.block));
    scanned = head + 1n;
  }

  function render(status) {
    const last = outcomes.at(-1);
    // A Checkout order can be paid once: after it's delivered, more money would only bounce back.
    const orderPaid = call.kind === "checkout.pay" && outcomes.some((o) => o.kind === "Landed");
    if (orderPaid && !$("#pay").hidden) {
      $("#pay").hidden = true;
      main.querySelector("h1").textContent = "Paid";
      $("#pay").insertAdjacentHTML("afterend", `<p class="note good" id="paid-note">This order has been paid. Don't send more: anything sent to this address now comes back to ${short(intent.refundTo)}, minus the delivery fee.</p>`);
    }
    const arrived = status.waiting;
    const steps = [];
    if (arrived > 0n) {
      steps.push(["done", `${tusd8(arrived)} arrived`, status.ready ? "" : `Waiting until at least ${tusd8(due)} has arrived.`]);
      steps.push(status.ready ? ["now", status.expired ? "Returning it" : "Delivering", status.expired ? "The link expired, so it goes back to the refund address." : "The delivery service picks it up within seconds."] : ["", "Delivery", ""]);
      steps.push(["", "Receipt", ""]);
    } else if (last) {
      const ok = last.kind === "Landed";
      steps.push(["done", `${tusd8(last.arrived)} arrived`, ""]);
      steps.push(["done", ok ? "Delivered" : "Not delivered", ok ? `${tusd8(last.delivered)} went into the contract.` : `It went back because ${REASONS[last.reason] ?? "the delivery failed"}.`]);
      steps.push([
        ok ? "done" : "returned",
        ok ? "Paid" : "Returned",
        `${ok && last.refunded > 0n ? `${tusd8(last.refunded)} extra came back to ${short(intent.refundTo)}. ` : ""}${!ok ? `${tusd8(last.refunded)} went back to ${short(intent.refundTo)}. ` : ""}<a href="${explorerTx(last.tx)}">See it on the explorer</a>`,
      ]);
    } else {
      steps.push(["now", "Waiting for your payment", "This page updates by itself."]);
      steps.push(["", "Delivery", ""]);
      steps.push(["", "Receipt", ""]);
    }
    $("#steps").innerHTML = steps.map(([cls, t, d]) => `<li class="${cls}">${t}${d ? `<span class="detail">${d}</span>` : ""}</li>`).join("");

    // Anyone can deliver; offer it if the service hasn't within 20 seconds.
    if (status.ready && arrived > 0n) readySince ??= Date.now();
    else readySince = undefined;
    const actions = [];
    if (readySince && Date.now() - readySince > 20_000) actions.push(`<button id="deliver">Deliver it now</button>`);
    if (arrived > 0n) actions.push(`<button class="secondary" id="take-back">Take it back</button>`);
    $("#actions").innerHTML = actions.join("");
    $("#deliver")?.addEventListener("click", () => act("land"));
    $("#take-back")?.addEventListener("click", () => act("cancel"));

    if (outcomes.length > 1) {
      $("#history").innerHTML = `<h3>Every payment to this address</h3><ul>${outcomes
        .map((o) => `<li>${o.kind === "Landed" ? "Delivered" : "Returned"} ${tusd8(o.arrived)} in <a href="${explorerTx(o.tx)}">${short(o.tx)}</a></li>`)
        .join("")}</ul>`;
    }
  }

  async function act(fn) {
    try {
      const wallet = await connectWallet();
      if (fn === "cancel" && getAddress(wallet.account.address) !== intent.refundTo) {
        throw new Error(`Only the refund address ${short(intent.refundTo)} can take the money back. Switch to it in your wallet.`);
      }
      msg(fn === "land" ? "Confirm the delivery in your wallet…" : "Confirm in your wallet…");
      const hash = await send(wallet, { address: config.aevdoor, abi: aevdoorAbi, functionName: fn, args: [intent] });
      msg(`${fn === "land" ? "Delivered" : "Taken back"}. <a href="${explorerTx(hash)}">View it</a>.`, "good");
      poll();
    } catch (e) {
      msg(escape(plain(e)), "bad");
    }
  }

  let timer;
  async function poll() {
    clearTimeout(timer);
    try {
      await scan();
      render(await readStatus(publicClient, config.aevdoor, intent));
    } catch {
      // a missed poll is retried; the page keeps the last state it showed
    }
    timer = setTimeout(poll, 3000);
  }
  poll();
}

start().catch((e) => stop(e.message));
