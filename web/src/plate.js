/**
 * The enamel plate: a deposit address shown in readable groups, with what it does underneath.
 * `says` is trusted HTML built by this site from the intent (never from user-typed text).
 */
export function plate(address, saysHtml) {
  const groups = address.slice(2).match(/.{1,4}/g);
  const el = document.createElement("figure");
  el.className = "plate";
  el.innerHTML = `<span class="screws" aria-hidden="true"></span>
    <div class="number" aria-label="Deposit address ${address}"><span>0x</span>${groups.map((g) => `<span>${g}</span>`).join("")}</div>
    <figcaption class="says">${saysHtml}</figcaption>`;
  return el;
}

export const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
