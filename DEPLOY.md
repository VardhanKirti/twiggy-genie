# Deploying Twiggy Genie (about 30 minutes)

You need accounts on GitHub, Neon (database) and Render (hosting). Nothing here needs a code change.

1. **Database.** Create a project at neon.tech and copy the connection string (`postgresql://...?sslmode=require`).
2. **Blueprint.** On render.com choose **New > Blueprint**, pick this repo. Render reads `render.yaml` and proposes two services.
3. **Fill the prompts** (in this order; you can edit them later under Environment):

   | Service | Variable | Value |
   |---|---|---|
   | twiggy-api | `DATABASE_URL` | the Neon string |
   | twiggy-api | `PUBLIC_BASE_URL` | `https://twiggy-api.onrender.com` (use the real URL Render shows) |
   | twiggy-api | `WEB_ORIGIN` | `https://twiggy-web.onrender.com` (real URL) |
   | twiggy-api | `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `KILO_API_KEY` | your keys (Genie chat only) |
   | twiggy-web | `API_ORIGIN` | the API's real URL (needed at build time; rebuild if you change it) |

4. **Deploy.** The API migrates and seeds the 120 restaurants and 3,000 dishes on first boot. Wait for `/ready` to return `{"status":"ready"}`.
5. **Smoke test** (no AI, no quota used):
   ```powershell
   $API = "https://twiggy-api.onrender.com"
   Invoke-RestMethod "$API/ready"
   $t = (Invoke-RestMethod -Method Post "$API/api/eval/token" -ContentType "application/json" -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
   $h = @{ Authorization = "Bearer $t"; Accept = "application/json, text/event-stream" }
   (Invoke-RestMethod -Method Post "$API/mcp" -Headers $h -ContentType "application/json" -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}').result.tools.name
   ```
   You should see the eight required tools. Then open the web URL, sign up, change your diet on **Profile** (a green "Saved" message appears), add a dish, preview and place an order, and open its tracking page.
6. **Put the URLs in the README** (web URL, `<api>/mcp`, how to get a token) and push.

If saving a profile or placing an order is ever refused with "CSRF check failed", the browser address is not `WEB_ORIGIN`. Set `WEB_ORIGIN` to exactly what you open in the browser, or add extra addresses to `ALLOWED_ORIGINS` (comma separated).
