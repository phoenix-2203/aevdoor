# Deploying Aevdoor on a VPS

The contracts are already on Aevum testnet. A VPS runs two things: the **keeper** (delivers deposits
around the clock and relays gasless payments) and the **website**. Caddy puts both on one HTTPS domain.
The website also works from GitHub Pages; it reads the chain directly and talks to the keeper over HTTPS.

## Steps

1. **Domain.** Point a DuckDNS name (for example `aevdoor.duckdns.org`) at the VPS.
2. **Code.** As the user that will run it:
   ```bash
   git clone --recursive https://github.com/phoenix-2203/aevdoor && cd aevdoor
   (cd sdk && npm ci) && (cd keeper && npm ci) && (cd web && npm ci && npm run build)
   ```
   Node 22 or newer.
3. **Keeper settings.** `sudo mkdir -p /etc/aevdoor && sudo cp deploy/keeper.env.example /etc/aevdoor/keeper.env && sudo chmod 600 /etc/aevdoor/keeper.env`,
   then fill in `AEVDOOR`, `FROM_BLOCK` (the deploy block) and `KEEPER_PRIVATE_KEY` (testnet-only wallet).
4. **Run the keeper.** Edit `User`/`WorkingDirectory` in `deploy/aevdoor-keeper.service`, then
   `sudo cp deploy/aevdoor-keeper.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now aevdoor-keeper`.
   Check: `curl -s localhost:8791/health` must return JSON with `"chainId":44005`. If it returns a web page,
   another service already has the port: pick a free one (`ss -ltn`), set `PORT=` in
   `/etc/aevdoor/keeper.env`, restart, and use the same port in the Caddy block.
5. **Website files.** Caddy runs as its own user and usually can't read a home folder (certainly not
   `/root`), so copy the build out: `sudo mkdir -p /var/www/aevdoor && sudo cp -r web/dist/. /var/www/aevdoor/`.
6. **HTTPS.** Save the block from `deploy/Caddyfile.example` as `/etc/caddy/aevdoor.caddy` (adjust the domain
   and port), add `import /etc/caddy/aevdoor.caddy` to `/etc/caddy/Caddyfile` if it doesn't already import
   that file, then `sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && sudo systemctl reload caddy`.
   Check: `curl -s https://<domain>/api/health`.

The live deployment runs at https://aevdoor.duckdns.org with the keeper on port 8795.

## Updating

`git pull && (cd web && npm run build) && sudo cp -r web/dist/. /var/www/aevdoor/ && sudo systemctl restart aevdoor-keeper`. The keeper keeps its
state in `STATE_PATH` and resumes where it stopped.
