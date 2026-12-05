# Marda Club: members-only collection

Free to run: Cloudflare free plan (Workers, D1 database, KV storage) plus a Telegram bot. No credit card needed.

## How it works for customers
1. They open `club.mardajewelry.com` and tap **Continue with Telegram**.
2. The Marda bot asks them to share their phone number (Telegram confirms it's their own).
3. You get a message from the bot with **Approve / Approve as VIP / Reject**.
4. Once approved, the app opens by itself. They can tap Share → **Add to Home Screen** to install it.

Protections: up to 2 devices per customer (a 3rd needs your OK), photos only load for approved members and show the viewer's phone number across them, and anyone opening more than 120 photos in 10 minutes is paused automatically with an alert to you.

## Adding pieces (from your phone)
Send a photo to the bot with a caption:

    Woven Crescent Hoops | Fashion Jewelry | 850 Birr | vip

Price and `vip` are optional. To give a piece several photos, select them together in Telegram (an album) and add the caption once. Other commands: `/list`, `/hide 12`, `/show 12`, `/pending`, `/vip +2519…`, `/help`.

## One-time setup (about 15 minutes)
1. **Telegram bot:** in Telegram, message **@BotFather**, send `/newbot`, name it (e.g. *Marda Club*, username `MardaClubBot`). Keep the token it gives you private.
2. **Cloudflare:** create a free account at dash.cloudflare.com.
3. **Database + storage:** in the dashboard create a D1 database named `marda-club` and a KV namespace named `marda-club-photos`. Copy their IDs into `wrangler.toml` (in the repository root).
   Then open the D1 database → Console, paste the contents of `schema-console.sql` (one line, no comments: the console ignores multi-line input with comments), and run it.
4. **Deploy:** Workers & Pages → Create → Import a repository → pick `marda-jewelry`, leave the root directory empty (the config is in the repository root). Deploy.
5. **Secrets:** in the worker's Settings → Variables, add `BOT_TOKEN` (from BotFather), `WEBHOOK_SECRET` (any long random text) and set `BOT_USERNAME`.
6. **Connect the bot:** open `https://<your-worker-url>/setup?key=<WEBHOOK_SECRET>` once. Then message your bot `/whoami`, and add the number it replies with as `ADMIN_CHAT_ID`.
7. **Subdomain:** in the worker's Settings → Domains & Routes, add `club.mardajewelry.com` and follow the record it shows for Namecheap.

## Local testing
    npm install
    npx wrangler d1 execute marda-club --local --file=schema.sql
    npx wrangler dev
`.dev.vars` with `TG_LOG=1` logs bot messages instead of sending them.

## Reservations and stock
- Members tap **Reserve & pay**, pay to the Telebirr number in `wrangler.toml` (`PAY_TELEBIRR`, and optional `PAY_BANKS`), then send the transaction number and a screenshot.
- You get the screenshot in Telegram with **Confirm payment / Reject**. Always check the transaction in your own Telebirr or bank app first.
- Confirmed items are held for `HOLD_DAYS` (7). The bot reminds you each morning about holds that ran out, with **Collected / Release item** buttons. Collected lowers the stock by one.
- Stock: add `| stock 5` to a caption (default 1). `/stock 12 5` sets it, `/sold 12` records a sale at the stand, `/list` shows what's free.

## Second manager

The owner (ADMIN_CHAT_ID) can add helpers who get every alert and can use every bot command:

1. The helper opens @MardaJewelryBot, taps Start and shares their phone number.
2. The owner sends `/addadmin +2519XXXXXXXX`.

`/admins` lists managers, `/removeadmin +2519XXXXXXXX` removes one. Only the owner can add or remove.
When one manager taps a button, the others get a short note saying who did what.
