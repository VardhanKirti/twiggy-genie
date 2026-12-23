# Deploying Twiggy Genie

Two ways: **Option A, Render + Neon** (below) or **Option B, one small server** (further down).

## Option A: Render + Neon (about 30 minutes)

You need GitHub, Neon (database) and Render (hosting). The repo's `render.yaml` defines both services.

**1. Database (Neon).** Create a project at neon.tech. In **Connection Details** turn **Pooled connection OFF** and copy the string (`postgresql://...?sslmode=require`). Use the direct, non-pooled string.

**2. Create both services (Render Blueprint).** Render dashboard, **New > Blueprint**, pick the `twiggy-genie` repo. Render shows two services, `twiggy-api` and `twiggy-web`, and asks for the secret values. Fill them with the addresses Render will give them (`https://<service-name>.onrender.com`; if a name is taken Render adds a suffix, and you fix the values in step 4):

| Service | Variable | Value |
|---|---|---|
| twiggy-api | `DATABASE_URL` | the Neon string |
| twiggy-api | `PUBLIC_BASE_URL` | `https://twiggy-api.onrender.com` |
| twiggy-api | `WEB_ORIGIN` | `https://twiggy-web.onrender.com` |
| twiggy-api | `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `KILO_API_KEY` | your keys (Genie chat only) |
| twiggy-web | `API_ORIGIN` | `https://twiggy-api.onrender.com` |

**3. Deploy.** Click **Apply**. The API's first start migrates the database and loads 120 restaurants and 3,000 dishes. It is ready when `https://<api>/ready` returns `{"status":"ready"}`.

**4. Check the real addresses.** Open each service and read its URL at the top. If either differs from what you typed: fix `PUBLIC_BASE_URL` and `WEB_ORIGIN` on the API, and `API_ORIGIN` on the web service, then **Manual Deploy > Clear build cache & deploy** on the web service (`API_ORIGIN` is baked in at build time).

**5. Smoke test (no AI used).** From PowerShell, with your real API address:
```powershell
$API = "https://twiggy-api.onrender.com"
Invoke-RestMethod "$API/ready"
$t = (Invoke-RestMethod -Method Post "$API/api/eval/token" -ContentType "application/json" -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
$h = @{ Authorization = "Bearer $t"; Accept = "application/json, text/event-stream" }
(Invoke-RestMethod -Method Post "$API/mcp" -Headers $h -ContentType "application/json" -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}').result.tools.name
```
You should see the eight required tools. Then open the web address: sign up, change your diet on **Profile** (a green "Saved" appears), add a dish, preview and place an order, and open its tracking page.

**6. Finish.** Put the web URL, `<api>/mcp` and the token instructions in the README, and push.

**Plans and cost.** `render.yaml` asks for the `starter` plan (about 7 USD per service per month) so the API never sleeps. A free instance sleeps after about 15 minutes idle, takes about a minute to wake, and the order simulator pauses while it sleeps. Free instance hours are shared across your whole Render workspace, so check what your existing services already use. If you must use free, make sure to hit `/ready` a few minutes before judging.

**If something is wrong.** `/ready` fails: check `DATABASE_URL` (direct string, ends `sslmode=require`). Web loads but data is missing or API calls fail: `API_ORIGIN` was wrong at build time, rebuild the web service. "CSRF check failed": `WEB_ORIGIN` is not exactly the address in your browser. Genie says its models are at their limits: free-tier quota, everything else still works.

---

## Option B: one small server (Docker + Caddy)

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
