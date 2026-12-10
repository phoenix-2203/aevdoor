# Browser walkthrough against tools/local-stack.sh: make a link, pay it with a plain transfer, watch it
# get delivered; screenshots in ./shots. Usage: tools/local-stack.sh > /tmp/stack.log & then
# python3 web/test/walkthrough.py /tmp/stack.log   (needs playwright and Chrome)
import re, shutil, subprocess, sys, time, os
from playwright.sync_api import sync_playwright

log = open(sys.argv[1] if len(sys.argv) > 1 else "/tmp/stack.log").read()
SITE = re.search(r"^SITE=(.*)$", log, re.M).group(1)
PAYER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"
PAYER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483"
CAST = shutil.which("cast") or os.path.expanduser("~/.foundry/bin/cast")
errors = []
os.makedirs("shots", exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1280, "height": 900})
    pg.on("console", lambda m: m.type == "error" and errors.append(m.text))
    pg.on("pageerror", lambda e: errors.append(str(e)))

    pg.goto(SITE)
    pg.wait_for_function("document.querySelector('#live-line').textContent.includes('Block')", timeout=30000)
    pg.screenshot(path="shots/home.png", full_page=True)

    pg.fill("#what", "Logo design, invoice 0042")
    pg.fill("#price", "2.5")
    pg.fill("#refund", PAYER)
    pg.click("#make-btn")
    pg.wait_for_selector("#made .door", timeout=20000)
    pg.wait_for_function("document.querySelector('#watch') && document.querySelector('#watch').textContent.length > 0", timeout=20000)
    print("watch:", pg.text_content("#watch"))
    link = pg.text_content("#made-link").strip()
    pg.screenshot(path="shots/made.png", full_page=True)

    pg.goto(link)
    pg.wait_for_selector("#steps li", timeout=20000)
    addr = pg.get_attribute("#door .addr", "aria-label").split()[-1]
    print("h1:", pg.text_content("h1"), "| deposit:", addr)
    pg.screenshot(path="shots/pay.png", full_page=True)

    # A plain ERC-20 transfer from outside the site: what any wallet's Send button does.
    rpc = re.search(r"rpc=([^&]+)", SITE).group(1)
    subprocess.run([CAST, "send", TUSD8, "transfer(address,uint256)", addr, "2510000", "--private-key", PAYER_KEY, "--rpc-url", rpc, "--legacy"], check=True, capture_output=True)
    pg.wait_for_function("[...document.querySelectorAll('#steps li')].some(l => l.textContent.startsWith('Paid'))", timeout=60000)
    pg.screenshot(path="shots/paid.png", full_page=True)
    print("steps:", [li.text_content() for li in pg.query_selector_all("#steps li")])

    m = b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    m.on("pageerror", lambda e: errors.append(str(e)))
    m.goto(link)
    m.wait_for_selector("#steps li", timeout=20000)
    m.screenshot(path="shots/pay-mobile.png", full_page=False)
    b.close()

print("console errors:", errors)
