# NEELAXMI Telegram Webhook Proxy

This proxy addresses Telegram's `302 Found` webhook error when Google Apps Script's
ContentService redirects its response. It does not replace the existing bot logic.

## Files
- `api/telegram.js` — validates Telegram's secret header, forwards the update to Apps Script,
  follows Google's redirect, and returns HTTP 200 to Telegram.
- `vercel.json` — function duration configuration.

## Setup

### 1. Update the existing Apps Script
Use the patched `Code.gs` supplied in the ChatGPT ZIP package (do not put Code.gs in this
proxy repository). In the existing Apps Script project:
1. Replace the code with the patched file and save.
2. Deploy → Manage deployments → Edit → select **New version** → Deploy.
   Keep the existing Web App deployment URL and set access to **Anyone**.
3. Run `rotateProxySecrets()` once.
4. Project Settings → Script Properties: privately copy the newly generated
   `WEBHOOK_SECRET` and `TELEGRAM_WEBHOOK_SECRET`.

### 2. Configure Vercel
Import this GitHub repository into Vercel and deploy it.

In Vercel → Project → Settings → Environment Variables, add for **Production**:

- `GAS_WEBHOOK_URL` = existing Apps Script `/exec` URL plus
  `?secret=` and the NEW `WEBHOOK_SECRET`.
- `TELEGRAM_WEBHOOK_SECRET` = the NEW `TELEGRAM_WEBHOOK_SECRET` from Apps Script.

Example format only (do not use these placeholder values):
`https://script.google.com/macros/s/DEPLOYMENT_ID/exec?secret=NEW_WEBHOOK_SECRET`

Redeploy after adding environment variables.

### 3. Register Telegram on Vercel
Copy the deployed Vercel endpoint, usually:
`https://YOUR-PROJECT.vercel.app/api/telegram`

In Apps Script → Project Settings → Script Properties add:
- `TELEGRAM_PROXY_URL` = the Vercel endpoint above.

Then run `setWebhook()` in Apps Script, followed by `getWebhookInfo()`.
The Telegram webhook URL should now be the Vercel endpoint and new deliveries should not
show the old 302 error. Send `/start` to the bot.

## Notes
- `setWebhook()` clears pending Telegram updates, matching the original project's behaviour.
- If Vercel logs show "Unexpected Apps Script response", verify that `GAS_WEBHOOK_URL`
  contains the current deployed `/exec` URL and the new `WEBHOOK_SECRET`, and that the
  Apps Script web app is deployed with access **Anyone**.
- If you rotate a secret, update the corresponding Vercel environment variable and redeploy.
- Never commit BotFather tokens, Gemini API keys, webhook secrets, or other credentials.
- Vercel Hobby usage and function-duration limits apply; check current Vercel plan limits.

