# Affiliate Analytics Dashboard

This dashboard displays observed site activity from the analytics collector. The first connected publisher is JEWEL. The site selector also shows the current receipt status for CHARLIE and TITAN.

The collector records consented page views, product-link clicks, quiz activity, advisor opens, and counts of unanswered questions. It accepts the page path and allowlisted product and placement values. It discards query strings at the publisher and stores neither chat text nor visitor identifiers. Each event expires after seven days. These counts are site activity. Amazon Associates reports are the source for Amazon orders, commissions, and payouts.

## Open privately on this Windows account

Run `Open Live Dashboard.ps1` from this checkout after setting up the private settings file. The launcher starts a loopback server and opens the dashboard at `http://127.0.0.1:8796/`. The local reader can see live Cloudflare data without sending its read token to the browser. Rerun the launcher after a restart. The cloud collector continues receiving events while this PC is off.

The existing GitHub Pages dashboard also accepts the collector origin and read-only token. That token stays in the current browser tab's memory.

## Local verification

Use Node 24 or later and run `node --test`. For an isolated development server, use `node local-server.mjs`. Its default URL is `http://127.0.0.1:8787/` and it uses in-memory SQLite. Only send test events to an isolated development collector or database.

## Cloudflare deployment

On a Workers Free account, use the `wrangler.toml` template to create an ignored `wrangler.production.toml` with the actual D1 ID. Apply the migration with `wrangler d1 migrations apply affiliate-analytics --remote --config wrangler.production.toml` and deploy with that same configuration. Set Worker secret `DASHBOARD_TOKEN` to a random 32-byte base64url value. Keep it out of Git. Check the public health endpoint and confirm the report endpoint rejects requests without the read token.

The private Windows launcher reads `%LOCALAPPDATA%\MAXMONEYSIX\AffiliateAnalytics\settings.json`. It expects `workerOrigin` and `encryptedReadToken`. Encrypt the token with PowerShell `ConvertFrom-SecureString` under the same Windows user before writing it. Workers Free and D1 Free limits apply. The dashboard slows polling for larger time ranges.
