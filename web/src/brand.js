/** The Aevdoor mark: an A that is also the door. The payment enters at the crossbar (gold) and
 *  leaves as two paths, delivered (green) and returned (amber). */
export const MARK = `<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false"><path d="M8 34 20 6 32 34" fill="none" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" style="stroke:var(--d-line)"/><path d="M1.5 24h26.2" stroke-width="2.4" stroke-linecap="round" style="stroke:var(--d-gold)"/><path d="m27.7 24 10.8-6.5" stroke-width="2.4" stroke-linecap="round" style="stroke:var(--go)"/><path d="m27.7 24 10.8 6.5" stroke-width="2.4" stroke-linecap="round" style="stroke:var(--back)"/></svg>`;

const SUN = `<svg class="sun" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="3.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 1.8v2.2M10 16v2.2M1.8 10H4M16 10h2.2M4.2 4.2l1.6 1.6M14.2 14.2l1.6 1.6M4.2 15.8l1.6-1.6M14.2 5.8l1.6-1.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const MOON = `<svg class="moon" viewBox="0 0 20 20" aria-hidden="true"><path d="M16.5 12.6A7 7 0 0 1 7.4 3.5a7 7 0 1 0 9.1 9.1Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

/** Light and dark: follows the device until the person picks one, then remembers it in this browser. */
export function setupTheme() {
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  const stored = () => { try { return localStorage.getItem("aevdoor-theme"); } catch { return null; } };
  const apply = (t) => {
    root.dataset.theme = t;
    meta?.setAttribute("content", t === "light" ? "#f4f6fa" : "#0a0f1f");
    document.querySelectorAll("[data-theme-toggle]").forEach((b) => {
      b.setAttribute("aria-label", t === "light" ? "Switch to dark mode" : "Switch to light mode");
      b.title = b.getAttribute("aria-label");
    });
  };
  document.querySelectorAll("[data-theme-toggle]").forEach((b) => {
    b.innerHTML = SUN + MOON;
    b.addEventListener("click", () => {
      const t = root.dataset.theme === "light" ? "dark" : "light";
      try { localStorage.setItem("aevdoor-theme", t); } catch {}
      apply(t);
    });
  });
  matchMedia("(prefers-color-scheme: light)").addEventListener?.("change", (e) => { if (!stored()) apply(e.matches ? "light" : "dark"); });
  apply(root.dataset.theme || "dark");
}
