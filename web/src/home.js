import "./style.css";
import QRCode from "qrcode";
import { getAddress, isAddress, keccak256, toHex } from "viem";
import { AEVUM, checkoutIntent, depositAddress, intentToParam, readLanderCodeHash, validateIntent } from "aevdoor";
import { config, overrides } from "./config.js";
import { publicClient, erc20Abi, tusd8, parseTusd8, connectWallet, plain } from "./chain.js";
import { door, escape } from "./door.js";
import { MARK, setupTheme } from "./brand.js";

const $ = (s) => document.querySelector(s);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
document.querySelectorAll("[data-mark]").forEach((el) => el.insertAdjacentHTML("afterbegin", MARK));
setupTheme();
let landerCodeHash;

function linkFor(intent, label) {
  const q = overrides();
  q.set("i", intentToParam(intent));
  if (label) q.set("l", label);
  return new URL(`pay.html?${q}`, location.href).toString();
}

// Order 1 from the live run (tools/live-run.sh, run 1796899477): its pay page shows the real delivery and refund.
const RUN = 1796899477n;
const ORDER_1 = checkoutIntent({
  checkout: "0xa73F4fd8a2E66d8EA14E6A181aB21E96b064F705",
  orderId: keccak256(toHex(`aevdoor-live-order-1-${RUN}`)),
  price: 1_000_000n,
  refundTo: "0xc107Fa271Cb24912Ff8FeA1EDC9e4c7CDF94F9D4",
  keeperFee: 10_000n,
  expiry: RUN + 604_800n,
});
const LIVE = config.aevdoor && config.aevdoor.toLowerCase() === "0xf2fdb8800d428a6d713b03c500c7338c12c82ae8";
const ORDER_1_LINK = LIVE ? linkFor(ORDER_1, "Order 1, from the live run") : null;

// ---------------------------------------------------------------- live facts
async function live() {
  if (!config.aevdoor) return;
  const [block, held] = await Promise.all([
    publicClient.getBlockNumber(),
    publicClient.readContract({ address: AEVUM.token, abi: erc20Abi, functionName: "balanceOf", args: [config.aevdoor] }),
  ]);
  $("#held").textContent = tusd8(held).replace(" tUSD8", "");
  const parts = [`<span class="chain">Aevum testnet</span>`, `<span>Block <b>${block.toLocaleString("en-US")}</b></span>`, `<span>Aevdoor holds <b>${tusd8(held)}</b></span>`];
  if (config.keeper) {
    try {
      const h = await (await fetch(`${config.keeper}/health`, { signal: AbortSignal.timeout(5000) })).json();
      if (h.ok) {
        $("#watching").textContent = h.watching;
        parts.push(`<span>Delivery bot <b>online</b></span>`);
      } else parts.push(`<span>Delivery bot not answering</span>`);
    } catch {
      parts.push(`<span>Delivery bot not answering</span>`);
    }
  }
  $("#live-line").innerHTML = parts.join("");
}

// ---------------------------------------------------------------- simulator (same rules as Aevdoor.land)
const sim = {
  who: { exchange: "An exchange withdrawal", wallet: "Any wallet's Send", agent: "An AI agent" },
  price: 1.0,
  fee: 0.01,
};
function simulate(sent, expired) {
  const due = sim.price + sim.fee;
  if (expired) return { kind: "back", verdict: "All of it back", rows: [["To the checkout", 0], ["Back to the payer", sent], ["To the delivery bot", 0]], why: "The link had expired, so the checkout is never called and everything goes back." };
  if (sent + 1e-9 < due) return { kind: "wait", verdict: "Waiting for the rest", rows: [["Waiting at the address", sent], ["Still needed", due - sent], ["The payer can take it back", sent]], why: `Below ${due.toFixed(2)} it waits. Send the rest to the same address, or the refund address cancels and gets it all back, with no fee.` };
  const back = sent - due;
  return { kind: "go", verdict: "Order paid", rows: [["To the checkout", sim.price], ["Back to the payer", back], ["To the delivery bot", sim.fee]], why: back > 0.004 ? "The checkout takes exactly the price. The extra goes back in the same transaction." : "Exactly right: the checkout is paid and nothing needs to come back." };
}
function renderSim(animate) {
  const sent = Number($("#sim-amt").value);
  const expired = $("#sim-late").checked;
  const who = document.querySelector('#sim input[name="who"]:checked').value;
  $("#sim-amt-out").textContent = `${sent.toFixed(2)} tUSD8`;
  $("#sim-in-label").textContent = sim.who[who];
  $("#sim-in-amt").textContent = `${sent.toFixed(2)} tUSD8`;
  const r = simulate(sent, expired);
  const stage = $(".sim-stage");
  stage.classList.toggle("no-go", r.kind !== "go");
  stage.classList.toggle("no-back", r.kind === "go" && r.rows[1][1] < 0.005);
  stage.classList.toggle("held", r.kind === "wait");
  $("#sim-verdict").textContent = r.verdict;
  $("#sim-verdict").className = r.kind;
  $("#sim-ledger").innerHTML = r.rows
    .map(([k, v], i) => `<div class="${r.kind === "go" ? ["go", "back", ""][i] : r.kind === "back" && i === 1 ? "back" : ""}"><dt>${k}</dt><dd>${v.toFixed(2)}</dd></div>`)
    .join("");
  $("#sim-why").textContent = r.why;
  if (animate) {
    stage.classList.remove("run", "go", "back");
    void stage.getBoundingClientRect();
    stage.classList.add("run", r.kind === "go" ? "go" : "back");
    if (r.kind === "go" && r.rows[1][1] >= 0.005) stage.classList.add("back");
    if (r.kind === "wait") stage.classList.remove("go", "back");
  }
}
$("#sim").addEventListener("input", () => renderSim(false));
$("#sim").addEventListener("submit", (e) => {
  e.preventDefault();
  renderSim(true);
});
renderSim(false);

// ---------------------------------------------------------------- anatomy: the address, worked out live
const KNOWN_LANDER = "0xb12357bb6e524b06609e19e236095de806b75ca84a6efefd8079f93d80d3fb38";
const ORDER_1_ADDR = "0x500f0a143235046336148E633455bD21C8a5EF27";
function markChanged(next, prev) {
  return [...next].map((c, i) => (c.toLowerCase() !== (prev[i] ?? "").toLowerCase() ? `<span class="x">${c}</span>` : c)).join("");
}
if (ORDER_1_LINK) $("#seal-note").innerHTML = `This is order 1's real address on Aevum testnet. <a href="${escape(ORDER_1_LINK)}">Open its pay page</a>.`;
$("#swap-refund").onclick = async () => {
  try {
    landerCodeHash ??= await readLanderCodeHash(publicClient, config.aevdoor).catch(() => KNOWN_LANDER);
  } catch {
    landerCodeHash = KNOWN_LANDER;
  }
  const fake = "0xBAd0000000000000000000000000000000000001";
  const swapped = { ...ORDER_1, refundTo: getAddress(fake) };
  const next = depositAddress({ factory: config.aevdoor || "0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8", intent: swapped, landerCodeHash });
  $("#seal-addr").innerHTML = markChanged(next, ORDER_1_ADDR);
  $("#fact-refund").textContent = short(fake);
  $("#fact-refund-row").classList.add("changed");
  const diff = [...next.slice(2)].filter((c, i) => c.toLowerCase() !== ORDER_1_ADDR.slice(2)[i].toLowerCase()).length;
  $("#seal-note").textContent = `One fact changed, and ${diff} of 40 characters changed with it. A payer, a pay page or an agent comparing addresses would see it at once.`;
  $("#swap-refund").hidden = true;
  $("#reset-refund").hidden = false;
  $("#reset-refund").focus();
};
$("#reset-refund").onclick = () => {
  $("#seal-addr").textContent = ORDER_1_ADDR;
  $("#fact-refund").textContent = "0xc107…F9D4";
  $("#fact-refund-row").classList.remove("changed");
  $("#seal-note").innerHTML = ORDER_1_LINK ? `This is order 1's real address on Aevum testnet. <a href="${escape(ORDER_1_LINK)}">Open its pay page</a>.` : "This is order 1's real address on Aevum testnet.";
  $("#reset-refund").hidden = true;
  $("#swap-refund").hidden = false;
  $("#swap-refund").focus();
};

// ---------------------------------------------------------------- agent: the address check, character by character
{
  const said = "0xfd020d9F82b5Cd2394f6Bd14753b52D030297aD0";
  const real = "0x60A12cA838571277C3A2824E1922B2feC235178D";
  let differ = 0;
  const mark = (a, b) =>
    [...a]
      .map((c, i) => {
        if (i < 2) return `<span class="same">${c}</span>`;
        const d = c.toLowerCase() !== b[i].toLowerCase();
        return d ? `<span class="bad">${c}</span>` : `<span class="same">${c}</span>`;
      })
      .join("");
  for (let i = 2; i < 42; i++) if (said[i].toLowerCase() !== real[i].toLowerCase()) differ++;
  $("#diff-said").innerHTML = mark(said, real);
  $("#diff-real").textContent = real;
  $("#diff-count").textContent = `${differ} of 40 characters differ.`;
}

// ---------------------------------------------------------------- code tabs
{
  const tabs = [...document.querySelectorAll('.tabs [role="tab"]')];
  const select = (t) => {
    tabs.forEach((x) => {
      const on = x === t;
      x.setAttribute("aria-selected", on);
      x.tabIndex = on ? 0 : -1;
      document.getElementById(x.getAttribute("aria-controls")).hidden = !on;
    });
    t.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => select(t));
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") select(tabs[(i + 1) % tabs.length]);
      if (e.key === "ArrowLeft") select(tabs[(i - 1 + tabs.length) % tabs.length]);
    });
  });
}

// ---------------------------------------------------------------- link maker
function fail(input, message) {
  if (input) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
  throw new Error(message);
}

async function makeLink(ev) {
  ev.preventDefault();
  const out = $("#made");
  const btn = $("#make-btn");
  document.querySelectorAll("#maker [aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
  btn.disabled = true;
  btn.textContent = "Working it out…";
  try {
    const label = $("#what").value.trim().slice(0, 80);
    if (!label) fail($("#what"), "Say what the payment is for, so the payer recognises it.");
    let price, fee;
    try { price = parseTusd8($("#price").value); } catch { fail($("#price"), "Enter the price as a number, like 2.50."); }
    if (price <= 0n) fail($("#price"), "Enter a price above zero.");
    try { fee = parseTusd8($("#fee").value || "0"); } catch { $("#maker details").open = true; fail($("#fee"), "Enter the delivery fee as a number, like 0.01, or 0."); }
    if (fee >= price) { $("#maker details").open = true; fail($("#fee"), "The delivery fee has to be less than the price."); }
    const refundTo = $("#refund").value.trim();
    if (!isAddress(refundTo, { strict: false })) fail($("#refund"), "Refunds need a wallet address that starts with 0x and has 40 characters after it.");
    const checkout = $("#checkout").value.trim();
    if (!isAddress(checkout, { strict: false })) { $("#maker details").open = true; fail($("#checkout"), "The checkout must be a contract address that starts with 0x."); }
    if (!config.aevdoor) fail(null, "This site isn't connected to an Aevdoor contract yet.");
    try {
      landerCodeHash ??= await readLanderCodeHash(publicClient, config.aevdoor);
    } catch {
      fail(null, "Can't reach Aevum testnet right now. Check your connection and try again.");
    }

    // Each order id can be paid once on a Checkout, so make it unique to this link.
    const orderId = keccak256(toHex(`${label}|${Date.now()}|${crypto.getRandomValues(new Uint32Array(2)).join("")}`));
    const intent = checkoutIntent({
      checkout: getAddress(checkout),
      orderId,
      price,
      refundTo: getAddress(refundTo),
      keeperFee: fee,
      expiry: BigInt(Math.floor(Date.now() / 1000) + Number($("#days").value) * 86_400),
    });
    const problems = validateIntent(intent, { factory: config.aevdoor, landerCodeHash });
    if (problems.length) fail(null, `The contract would refuse this link: ${problems.join("; ")}.`);

    const address = depositAddress({ factory: config.aevdoor, intent, landerCodeHash });
    const link = linkFor(intent, label);
    out.innerHTML = `
      <div class="made">
        <div>
          <h3 style="margin-bottom:14px">Your link for “${escape(label)}”</h3>
          <div id="made-door"></div>
          <p style="margin:16px 0 12px;color:var(--soft)">Send the link to whoever pays. They send <b>${tusd8(price + fee)}</b> from any wallet or exchange, and the order is paid within seconds.</p>
          <div class="linkbox" id="made-link">${escape(link)}</div>
          <div class="actions" style="margin-top:16px"><button type="button" id="copy-link">Copy link</button><a class="btn ghost" href="${escape(link)}">Open the pay page</a></div>
          <p class="hint" id="watch" style="margin-top:14px"></p>
        </div>
        <div><canvas class="qr" id="link-qr" role="img" aria-label="QR code for the payment link"></canvas><p class="hint" style="margin-top:8px">Scan to open the pay page.</p></div>
      </div>`;
    $("#made-door").append(door(address, `Pays <strong>${escape(label)}</strong> on Checkout ${short(getAddress(checkout))} for exactly <strong>${tusd8(price)}</strong>, plus a ${tusd8(fee)} delivery fee. Anything extra goes back to ${short(getAddress(refundTo))}.`));
    $("#copy-link").onclick = async () => {
      try {
        await navigator.clipboard.writeText(link);
        $("#copy-link").textContent = "Copied";
      } catch {
        $("#copy-link").textContent = "Select the link above to copy it";
      }
    };
    await QRCode.toCanvas($("#link-qr"), link, { width: 184, margin: 1, color: { dark: "#0a0f1f", light: "#ffffff" } });
    $("#made").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });

    if (config.keeper) {
      try {
        const r = await fetch(`${config.keeper}/intents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: intentToParam(intent) }) });
        $("#watch").textContent = r.ok ? "The delivery bot is watching this address and will deliver as soon as it's paid." : `The delivery bot didn't accept it (${(await r.json()).error}). The payer can still deliver it from the pay page.`;
      } catch {
        $("#watch").textContent = "The delivery bot couldn't be reached. The link still works: anyone can deliver from the pay page.";
      }
    }
  } catch (e) {
    out.innerHTML = `<p class="note bad" style="margin-top:22px"><b>Not made yet.</b> ${escape(plain(e))}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Make the link";
  }
}

$("#checkout").value = config.checkout ?? "";
$("#use-wallet").onclick = async () => {
  try {
    const w = await connectWallet();
    $("#refund").value = w.account.address;
    $("#refund").removeAttribute("aria-invalid");
  } catch (e) {
    $("#made").innerHTML = `<p class="note bad" style="margin-top:22px">${escape(plain(e))}</p>`;
  }
};
$("#maker").addEventListener("submit", makeLink);
live().catch(() => {
  $("#live-line").innerHTML = `<span class="chain">Aevum testnet</span><span>Couldn't reach the chain just now. The record below is still accurate.</span>`;
});
