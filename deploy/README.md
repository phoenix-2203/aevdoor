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
   Check: `curl -s localhost:8791/health`.
5. **HTTPS.** Add the block from `deploy/Caddyfile.example` to your Caddyfile (adjust the domain and the
   `root` path) and `sudo caddy reload --config /etc/caddy/Caddyfile`. Check: `curl -s https://<domain>/api/health`.

The port is 8791 so it doesn't clash with another service on 8787.

## Updating

`git pull && (cd web && npm run build) && sudo systemctl restart aevdoor-keeper`. The keeper keeps its
state in `STATE_PATH` and resumes where it stopped.
