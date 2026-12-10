/**
 * The glass door: a deposit address in readable groups of four, with what it does underneath.
 * `saysHtml` is trusted HTML built by this site from the intent (never from user-typed text).
 */
export function door(address, saysHtml) {
  const groups = address.slice(2).match(/.{1,4}/g);
  const el = document.createElement("figure");
  el.className = "door";
  el.style.margin = "0";
  el.innerHTML = `<div class="addr" aria-label="Deposit address ${address}"><span class="pre" aria-hidden="true">0x</span><span class="groups" aria-hidden="true">${groups.map((g) => `<span>${g}</span>`).join("")}</span></div>
    ${saysHtml ? `<figcaption class="says">${saysHtml}</figcaption>` : ""}`;
  return el;
}

export const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
