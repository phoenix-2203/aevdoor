import "./style.css";
import QRCode from "qrcode";
import { getAddress, isAddress, keccak256, toHex } from "viem";
import { checkoutIntent, depositAddress, intentToParam, readLanderCodeHash, validateIntent } from "aevdoor";
import { config, overrides } from "./config.js";
import { publicClient, tusd8, parseTusd8, connectWallet, plain } from "./chain.js";
import { plate, escape } from "./plate.js";

const $ = (s) => document.querySelector(s);
let landerCodeHash;

async function example() {
  // A real intent for the demo checkout, so the plate on the home page is a payable address.
  if (!config.aevdoor || !config.checkout) return;
  landerCodeHash = await readLanderCodeHash(publicClient, config.aevdoor);
  const intent = checkoutIntent({
    checkout: config.checkout,
    orderId: keccak256(toHex("aevdoor-home-example")),
    price: 1_000_000n,
    refundTo: "0x000000000000000000000000000000000000dEaD",
    keeperFee: 10_000n,
    expiry: 1_893_456_000n, // 2030-01-01
  });
  const a = depositAddress({ factory: config.aevdoor, intent, landerCodeHash });
  $("#example").replaceChildren(
    plate(a, `Pays an order on the demo checkout for exactly <strong>1 tUSD8</strong>. It waits until <strong>1.01 tUSD8</strong> has arrived, delivers it, and sends anything extra back.`),
  );
}

function linkFor(intent, label) {
  const q = overrides();
  q.set("i", intentToParam(intent));
  if (label) q.set("l", label);
  return new URL(`pay.html?${q}`, location.href).toString();
}

async function makeLink(ev) {
  ev.preventDefault();
  const out = $("#made");
  out.hidden = false;
  try {
    const label = $("#what").value.trim().slice(0, 80);
    const price = parseTusd8($("#price").value);
    const fee = parseTusd8($("#fee").value || "0");
    const refundTo = $("#refund").value.trim();
    const checkout = $("#checkout").value.trim();
    if (!label) throw new Error("Say what the payment is for.");
    if (price <= 0n) throw new Error("Enter a price above zero.");
    if (!isAddress(refundTo, { strict: false })) throw new Error("Refunds need a wallet address that starts with 0x.");
    if (!isAddress(checkout, { strict: false })) throw new Error("The checkout must be a contract address that starts with 0x.");
    if (!config.aevdoor) throw new Error("This site isn't connected to an Aevdoor contract yet.");
    landerCodeHash ??= await readLanderCodeHash(publicClient, config.aevdoor);

    // Each order id can be paid once on a Checkout, so make it unique to this link.
    const orderId = keccak256(toHex(`${label}|${Date.now()}|${crypto.getRandomValues(new Uint32Array(2)).join("")}`));
    const days = Number($("#days").value);
    const intent = checkoutIntent({
      checkout: getAddress(checkout),
      orderId,
      price,
      refundTo: getAddress(refundTo),
      keeperFee: fee,
      expiry: BigInt(Math.floor(Date.now() / 1000) + days * 86_400),
    });
    const problems = validateIntent(intent, { factory: config.aevdoor, landerCodeHash });
    if (problems.length) throw new Error(problems.join("; "));

    const address = depositAddress({ factory: config.aevdoor, intent, landerCodeHash });
    const link = linkFor(intent, label);
    out.className = "";
    out.innerHTML = `
      <h3>Your payment link for “${escape(label)}”</h3>
      <div id="made-plate"></div>
      <p>Send this link to whoever pays. They pay <span class="amount">${tusd8(price + fee)}</span> from any wallet or exchange, and the order is paid within seconds.</p>
      <p class="mono">${escape(link)}</p>
      <div class="row">
        <button type="button" id="copy-link">Copy link</button>
        <a class="button secondary" href="${escape(link)}">Open the pay page</a>
      </div>
      <canvas class="qr" id="link-qr" aria-label="QR code for the payment link"></canvas>
      <p class="quiet" id="watch"></p>`;
    $("#made-plate").append(plate(address, `Pays order <strong>${escape(label)}</strong> for exactly <strong>${tusd8(price)}</strong>. Delivery fee ${tusd8(fee)}. Refunds go to ${escape(getAddress(refundTo).slice(0, 6))}…${escape(refundTo.slice(-4))}.`));
    $("#copy-link").onclick = async () => {
      await navigator.clipboard.writeText(link);
      $("#copy-link").textContent = "Copied";
    };
    await QRCode.toCanvas($("#link-qr"), link, { width: 168, margin: 2, color: { dark: "#14203a", light: "#ffffff" } });

    if (config.keeper) {
      const r = await fetch(`${config.keeper}/intents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: intentToParam(intent) }) });
      $("#watch").textContent = r.ok ? "The delivery service is watching this address." : `The delivery service didn't accept it: ${(await r.json()).error}`;
    }
  } catch (e) {
    out.className = "note bad";
    out.textContent = plain(e);
  }
}

$("#checkout").value = config.checkout ?? "";
$("#use-wallet").onclick = async () => {
  try {
    const w = await connectWallet();
    $("#refund").value = w.account.address;
  } catch (e) {
    $("#made").hidden = false;
    $("#made").className = "note bad";
    $("#made").textContent = plain(e);
  }
};
$("#maker").addEventListener("submit", makeLink);
example().catch(() => {});
