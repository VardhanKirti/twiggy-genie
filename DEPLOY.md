# Deploying Twiggy Genie on one small server (about 30 minutes)

One virtual machine runs everything with Docker: database, API, website and an HTTPS proxy (Caddy). The website, the API and the MCP endpoint all live at **one address**, `https://YOUR-DOMAIN`, and the MCP endpoint is `https://YOUR-DOMAIN/mcp`.

## 1. Get a server
Any Linux VM with Ubuntu 22.04 or 24.04, at least 1 GB RAM (2 GB is comfortable) and a public IP. Examples: Hetzner Cloud (about 4 EUR a month), Oracle Cloud "Always Free", or any VPS you already have. Check each provider's current terms. In its firewall / security rules allow inbound **TCP 22, 80 and 443**.

## 2. Get a free address (HTTPS needs a name)
1. Go to duckdns.org, sign in, and create a subdomain, for example `twiggy-genie` (becomes `twiggy-genie.duckdns.org`).
2. Set its "current ip" to your server's public IP.

## 3. Install Docker on the server
```bash
ssh <user>@<server-ip>
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker
```

## 4. Get the code and configure it
```bash
git clone https://github.com/VardhanKirti/twiggy-genie.git
cd twiggy-genie
cp .env.example .env
nano .env
```
Set these lines in `.env` (letters and digits only in the password):
```
DOMAIN=twiggy-genie.duckdns.org
POSTGRES_PASSWORD=choose-a-long-random-password
SIM_SPEED=30
GROQ_API_KEY=...
GEMINI_API_KEY=...
OPENROUTER_API_KEY=...
KILO_API_KEY=...
```
The four keys are only for the Genie chat; everything else works without them. Never commit `.env`.

## 5. Start it
```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f api
```
The first start builds the images (several minutes), migrates the database and loads the 120 restaurants and 3,000 dishes. Stop watching the logs with Ctrl+C once you see `twiggy api ready`. Caddy gets the HTTPS certificate on the first request; this can take up to a minute.

## 6. Smoke test (no AI, no quota used)
From your own PowerShell, replacing the address:
```powershell
$API = "https://twiggy-genie.duckdns.org"
Invoke-RestMethod "$API/ready"
$t = (Invoke-RestMethod -Method Post "$API/api/eval/token" -ContentType "application/json" -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
$h = @{ Authorization = "Bearer $t"; Accept = "application/json, text/event-stream" }
(Invoke-RestMethod -Method Post "$API/mcp" -Headers $h -ContentType "application/json" -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}').result.tools.name
```
You should see the eight required tools. Then open the address in a browser: sign up, change your diet on **Profile** (a green "Saved" message appears), add a dish, preview and place an order, and open its tracking page.

## 7. Finish
Put the web URL, `https://YOUR-DOMAIN/mcp` and the token instructions in the README, then `git push`.

## Everyday commands
```bash
docker compose -f docker-compose.prod.yml logs -f api      # watch the API
docker compose -f docker-compose.prod.yml restart api      # restart after editing .env
git pull && docker compose -f docker-compose.prod.yml up -d --build   # update to the latest code
```
Data lives in a Docker volume and survives restarts and updates.

## If something is wrong
- **Browser warns about the certificate:** DNS has not pointed at the server yet, or ports 80/443 are blocked. Check the firewall and `docker compose -f docker-compose.prod.yml logs caddy`.
- **"CSRF check failed" on save or order:** `DOMAIN` in `.env` does not match the address you open. Fix it and restart the `api` container.
- **Genie says its AI models are at their limits:** free-tier quota. Browsing, cart, checkout and the MCP endpoint are unaffected.

## Alternative: Render
`render.yaml` is a Blueprint for Render (two services plus an external database such as Neon). It is optional and untested against a live account.
