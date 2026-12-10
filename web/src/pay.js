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
import { door, escape } from "./door.js";
import { MARK, setupTheme } from "./brand.js";

document.querySelectorAll("[data-mark]").forEach((el) => el.insertAdjacentHTML("afterbegin", MARK));
setupTheme();
const main = document.querySelector("main");
const $ = (sel) => main.querySelector(sel);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const ex = (a) => `<a href="${explorerAddress(a)}">${short(a)}</a>`;
const LANDED = getAbiItem({ abi: aevdoorAbi, name: "Landed" });
const BOUNCED = getAbiItem({ abi: aevdoorAbi, name: "Bounced" });
const REASONS = ["the link had expired", "the contract refused it", "the refund address cancelled it"];
const SHIELD = `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 1.5 15 4v4.6c0 3.7-2.6 6.6-6 7.9-3.4-1.3-6-4.2-6-7.9V4z" fill="none" stroke="#5fcfa5" stroke-width="1.4"/><path d="m6 9 2.1 2.1L12.2 7" fill="none" stroke="#5fcfa5" stroke-width="1.6" stroke-linecap="round"/></svg>`;

function stop(title, message, fix) {
  main.removeAttribute("aria-busy");
  main.innerHTML = `<div><h1>${escape(title)}</h1><p class="note bad" style="margin-top:22px">${escape(message)}</p>
    <div class="actions" style="margin-top:28px">${fix ?? ""}<a class="btn ghost" href="./#make">Make a new payment link</a></div></div>`;
  document.title = `${title} · Aevdoor`;
}

async function start() {
  const q = new URLSearchParams(location.search);
  if (!q.get("i")) return stop("This link is incomplete", "It's missing its payment details. Ask whoever sent it for the full link: it's long, and some apps cut it short.");
  let intent;
  try {
    intent = intentFromParam(q.get("i"));
  } catch {
    return stop("This link is damaged", "Its payment details can't be read, so it was probably cut or changed when it was copied. Ask for the link again.");
  }
  if (!config.aevdoor) return stop("This site isn't set up yet", "It isn't connected to an Aevdoor contract.");

  let landerCodeHash;
  try {
    landerCodeHash = await readLanderCodeHash(publicClient, config.aevdoor);
  } catch {
    return stop("Can't reach Aevum testnet", "The page couldn't read the Aevdoor contract, so it can't check this payment yet. Nothing has been sent. Check your connection and try again.", `<button onclick="location.reload()">Try again</button>`);
  }
  const address = depositAddress({ factory: config.aevdoor, intent, landerCodeHash });
  const problems = validateIntent(intent, { factory: config.aevdoor, landerCodeHash });
  if (problems.length) return stop("Don't pay this link", `The Aevdoor contract would refuse it: ${problems.join("; ")}. Nothing has been sent.`);

  const call = describeCall(intent);
  const exact = intent.amountOffset === NO_AMOUNT;
  const due = intent.minAmount;
  const fee = intent.keeperFee;
  const note = q.get("l"); // the sender's own words: shown as theirs, never as verified
  const expiresAt = new Date(Number(intent.expiry) * 1000);
  const expired = expiresAt < new Date();
  const until = expiresAt.toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

  const says =
    call.kind === "checkout.pay" && exact
      ? `Pays order <strong>${escape(short(call.orderId))}</strong> on the checkout ${ex(intent.target)} for exactly <strong>${tusd8(call.amount)}</strong>, plus a ${tusd8(fee)} delivery fee. Anything above <strong>${tusd8(due)}</strong>, or everything if it can't be delivered, goes back to ${ex(intent.refundTo)}.`
      : `Delivers what you send into ${ex(intent.target)}. ${escape(explain(intent))}`;

  main.removeAttribute("aria-busy");
  main.innerHTML = `
    <div>
      <h1 id="title">${expired ? "This link has expired" : "Pay this link"}</h1>
      <p class="from">${note ? `From the sender: <q>${escape(note)}</q> <span class="mute">(their words, not checked)</span>` : "No note from the sender."}</p>
      <div class="amount-big"><b>${tusd8(due).replace(" tUSD8", "")}</b><span>tUSD8 ${exact ? "exactly" : "at least"} · Aevum testnet</span></div>
      <div id="door"></div>
      <div class="verified">${SHIELD}<span>Checked just now: this address is worked out from the payment's instructions, so it can't send the money anywhere else. ${expired ? "" : `It works until ${until}.`}</span></div>
      ${expired ? `<p class="note warn" style="margin-top:22px"><b>Don't send anything.</b> It would go straight back to ${short(intent.refundTo)}. Ask the sender for a new link.</p>` : ""}
      <div id="paid-note"></div>
      <section id="pay" ${expired ? "hidden" : ""} aria-label="Ways to pay">
        <div class="ways">
          <div class="way"><h3>From any wallet or exchange</h3><p>Send ${exact ? "exactly" : "at least"} ${tusd8(due)} to the address above. A plain transfer is enough.</p><button class="go" id="copy">Copy address</button></div>
          <div class="way"><h3>From this browser</h3><p>Your wallet sends it. You need a little tQDAY for gas.</p><button class="go ghost" id="pay-wallet">Send ${tusd8(due)}</button></div>
          ${config.keeper ? `<div class="way"><h3>Without gas</h3><p>Sign one message; the delivery bot sends it for you. No tQDAY needed.</p><button class="go ghost" id="pay-gasless">Sign and pay</button></div>` : ""}
        </div>
        <div class="qrwrap"><canvas class="qr" id="qr" role="img" aria-label="QR code that opens a ${tusd8(due)} transfer to this address"></canvas><p>Scan with a wallet on your phone. Wallets that read payment QR codes fill in the amount too.</p></div>
      </section>
      <p id="pay-msg" class="note" hidden aria-live="polite" style="margin-top:20px"></p>
    </div>
    <aside class="side" aria-labelledby="track-title">
      <div class="panel">
        <h2 id="track-title">Delivery</h2>
        <ol class="track" id="steps" aria-live="polite"></ol>
        <div class="actions" id="actions"></div>
        <div class="history" id="history"></div>
      </div>
    </aside>`;
  document.title = `${expired ? "Expired link" : `Pay ${tusd8(due)}`} · Aevdoor`;

  $("#door").append(door(address, says));
  $("#copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(address);
      $("#copy").textContent = "Copied";
    } catch {
      $("#copy").textContent = "Select the address to copy";
    }
    setTimeout(() => ($("#copy").textContent = "Copy address"), 1800);
  };
  // EIP-681: wallets that read it open a tUSD8 transfer of the right amount to the deposit address.
  QRCode.toCanvas($("#qr"), `ethereum:${AEVUM.token}@${AEVUM.chainId}/transfer?address=${address}&uint256=${due}`, { width: 148, margin: 1, color: { dark: "#0a0f1f", light: "#ffffff" } });

  const msg = (html, kind = "") => {
    const m = $("#pay-msg");
    m.hidden = false;
    m.className = `note ${kind}`;
    m.innerHTML = html;
  };
  const busy = (btn, on, text) => {
    if (!btn) return;
    btn.disabled = on;
    if (text) btn.textContent = text;
  };

  $("#pay-wallet").onclick = async () => {
    const b = $("#pay-wallet");
    try {
      busy(b, true, "Confirm in your wallet…");
      msg("Confirm the transfer in your wallet.");
      const wallet = await connectWallet();
      const hash = await send(wallet, { address: AEVUM.token, abi: erc20Abi, functionName: "transfer", args: [address, due] });
      msg(`<b>Sent.</b> <a href="${explorerTx(hash)}">See your transfer</a>. Delivery is tracked on the right.`, "good");
      poll();
    } catch (e) {
      msg(`<b>Not sent.</b> ${escape(plain(e))}`, "bad");
    } finally {
      busy(b, false, `Send ${tusd8(due)}`);
    }
  };

  if (config.keeper) {
    // Make sure the delivery bot is watching this address (idempotent).
    fetch(`${config.keeper}/intents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: intentToParam(intent) }) }).catch(() => {});
    $("#pay-gasless").onclick = async () => {
      const b = $("#pay-gasless");
      try {
        busy(b, true, "Sign in your wallet…");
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
        if (getAddress(td.message.to) !== address) throw new Error("The address to sign doesn't match this page, so nothing was signed.");
        const signature = await wallet.signTypedData({ account: wallet.account, ...td });
        msg("Signed. Sending it for you…");
        const r = await fetch(`${config.keeper}/relay`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...td.message, signature }, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
        });
        const body = await r.json();
        if (!r.ok) throw new Error(body.error);
        msg(`<b>Paid without gas.</b> <a href="${explorerTx(body.hash)}">See the transfer</a>. Delivery is tracked on the right.`, "good");
        poll();
      } catch (e) {
        msg(`<b>Not paid.</b> ${escape(plain(e))}`, "bad");
      } finally {
        busy(b, false, "Sign and pay");
      }
    };
  }

  // ---------------------------------------------------------------- live delivery status
  const h = intentHash(intent);
  const outcomes = [];
  let scanned = config.fromBlock;
  let readySince;
  let failures = 0;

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

  const li = (cls, title, detail = "") => `<li class="${cls}"><span class="dot" aria-hidden="true"></span><b>${title}</b>${detail ? `<span>${detail}</span>` : ""}</li>`;

  function render(status) {
    // A Checkout order can be paid once: after it's delivered, more money would only come back,
    // so for a paid order the tracker tells the delivery that paid it; the history lists the rest.
    const orderPaid = call.kind === "checkout.pay" && outcomes.some((o) => o.kind === "Landed");
    const last = orderPaid ? outcomes.find((o) => o.kind === "Landed") : outcomes.at(-1);
    if (orderPaid && !$("#pay").hidden) {
      $("#pay").hidden = true;
      main.classList.add("state-paid");
      $("#title").textContent = "Paid";
      document.title = "Paid · Aevdoor";
      $("#paid-note").innerHTML = `<p class="note good" style="margin-top:22px"><b>This order has been paid.</b> Don't send more: anything sent to this address now comes back to ${short(intent.refundTo)}, minus the delivery fee.</p>`;
    }
    const arrived = status.waiting;
    let steps;
    if (arrived > 0n) {
      steps = [
        li("done", `${tusd8(arrived)} arrived`, status.ready ? "Enough to deliver." : `Waiting until at least ${tusd8(due)} has arrived. Send the rest to the same address.`),
        status.ready
          ? li("now", status.expired ? "Returning it" : "Delivering", status.expired ? `The link expired, so it goes back to ${short(intent.refundTo)}.` : "The delivery bot picks it up within seconds.")
          : li("", "Delivery"),
        li("", "Receipt"),
      ];
    } else if (last) {
      const ok = last.kind === "Landed";
      steps = [
        li("done", `${tusd8(last.arrived)} arrived`),
        ok ? li("done go", "Delivered", `${tusd8(last.delivered)} went into the contract.`) : li("done back", "Not delivered", `It went back because ${REASONS[last.reason] ?? "the delivery failed"}.`),
        li(
          `done ${ok ? "go" : "back"}`,
          ok ? "Paid" : "Returned",
          `${ok && last.refunded > 0n ? `${tusd8(last.refunded)} extra went back to ${short(intent.refundTo)}. ` : ""}${!ok ? `${tusd8(last.refunded)} went back to ${short(intent.refundTo)}. ` : ""}<a href="${explorerTx(last.tx)}">See it on the explorer</a>`,
        ),
      ];
    } else if (expired) {
      steps = [li("", "Nothing was sent", "This link expired before anything arrived."), li("", "Delivery"), li("", "Receipt")];
    } else {
      steps = [li("now", "Waiting for your payment", "This updates by itself as soon as tUSD8 arrives."), li("", "Delivery"), li("", "Receipt")];
    }
    $("#steps").innerHTML = steps.join("");

    // Anyone can deliver; offer it if the bot hasn't within 20 seconds.
    if (status.ready && arrived > 0n) readySince ??= Date.now();
    else readySince = undefined;
    const actions = [];
    if (readySince && Date.now() - readySince > 20_000) actions.push(`<button id="deliver">Deliver it now</button>`);
    if (arrived > 0n) actions.push(`<button class="ghost" id="take-back">Take it back</button>`);
    $("#actions").innerHTML = actions.join("");
    $("#actions").style.marginTop = actions.length ? "4px" : "0";
    $("#deliver")?.addEventListener("click", () => act("land"));
    $("#take-back")?.addEventListener("click", () => act("cancel"));

    if (outcomes.length > 1) {
      $("#history").innerHTML = `<h3 style="font-size:15px;margin-top:8px">Every payment to this address</h3><ul>${outcomes
        .map((o) => `<li><span>${o.kind === "Landed" ? "Delivered" : "Returned"} ${tusd8(o.arrived)}</span><a class="mono" href="${explorerTx(o.tx)}">${short(o.tx)}</a></li>`)
        .join("")}</ul>`;
    }
  }

  async function act(fn) {
    try {
      const wallet = await connectWallet();
      if (fn === "cancel" && getAddress(wallet.account.address) !== intent.refundTo) {
        throw new Error(`Only the refund address ${short(intent.refundTo)} can take the money back. Switch to it in your wallet.`);
      }
      msg(fn === "land" ? "Confirm the delivery in your wallet." : "Confirm in your wallet.");
      const hash = await send(wallet, { address: config.aevdoor, abi: aevdoorAbi, functionName: fn, args: [intent] });
      msg(`<b>${fn === "land" ? "Delivered" : "Taken back"}.</b> <a href="${explorerTx(hash)}">See it on the explorer</a>.`, "good");
      poll();
    } catch (e) {
      msg(`<b>Not done.</b> ${escape(plain(e))}`, "bad");
    }
  }

  let timer;
  async function poll() {
    clearTimeout(timer);
    try {
      await scan();
      render(await readStatus(publicClient, config.aevdoor, intent));
      if (failures >= 3 && $("#pay-msg").classList.contains("warn")) $("#pay-msg").hidden = true;
      failures = 0;
    } catch {
      // a missed poll is retried; after a few in a row, say so instead of looking frozen
      if (++failures === 3) msg("Lost the connection to Aevum testnet. Still retrying; your payment isn't affected.", "warn");
    }
    timer = setTimeout(poll, 3000);
  }
  poll();
}

start().catch((e) => stop("Something went wrong", plain(e), `<button onclick="location.reload()">Try again</button>`));
