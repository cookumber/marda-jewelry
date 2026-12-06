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

## Alerts, wishlist, VIP drops, gifts, stats (December 2026)

**Nothing to set up.** When this is merged, Cloudflare redeploys the worker by itself. The new database tables are created automatically the first time they're needed, and the alert keys (VAPID) are made by the worker and kept in the database. No new secrets, no SQL to paste.

Check after the deploy: in the Cloudflare dashboard → Workers & Pages → `marda-club` → Settings → Trigger events, you should see two schedules: `0 6 * * *` and `* * * * *`.

### Alerts (push notifications)
- Members tap the bell (or the card at the top of the club) → **Turn on alerts**. They get a welcome alert straight away.
- **Android:** works in Chrome, installed or not.
- **iPhone (iOS 16.4 or newer):** only after **Share → Add to Home Screen**, then opening Marda from the home screen. The app shows these steps to iPhone users automatically.
- What sends an alert:
  - **New arrivals:** sent about 10 minutes after you stop adding pieces, so adding 5 pieces gives one alert, not five.
  - **Payment confirmed:** as soon as you tap ✅ Confirm payment.
  - **Hold ends soon:** at 9 AM the day before a hold ends (also sent by the bot in Telegram).
  - **Back in stock:** when a sold-out piece someone saved becomes free again (after `/stock`, a released or rejected reservation). Members without app alerts get this from the bot instead.
- Alerts go out at up to 12 a minute (720 an hour) to stay inside the free plan.

### VIP early access (drops)
- Every new piece shows to VIPs straight away and to everyone else 24 hours later. VIPs see an **Early** badge and when it goes public.
- Add `| now` to a caption to show a piece to everyone at once: `Gold Hoops | Fashion Jewelry | now`
- Change the 24 hours with `EARLY_HOURS` in `wrangler.toml` (`0` turns it off).
- Pieces added before this update are visible to everyone as before.

### Wishlist
- Members tap **♡ Save to my wishlist** on any piece, or **Notify me when it's back** on a sold-out one. Saved pieces have their own **♥ Saved** filter.

### Gift reservations
- In **Reserve & pay**, members can tick **🎁 It's a gift** and enter the person's name, phone and an optional note (e.g. gift-wrap).
- Your Telegram message shows `🎁 Gift: Hana (0911…) picks it up`. The pickup code is the reservation number (e.g. #12). The person gives their name and that code at the stand.

### /stats
Send `/stats` to the bot: last 7 days' reservations (paid with a Birr total, waiting, rejected, collected, gifts), new members (and how many came from the stand QR), members waiting for approval, how many have alerts on, the 5 most wished-for pieces, and what's sold out or down to 1-2.

### Stand QR code
`members/print/marda-club-stand-qr.pdf` (A5) and `.png`. It opens `https://club.mardajewelry.com/?join=stand`, which shows a "Welcome to Marda" sign-up screen, and the bot tells you "scanned the stand QR" on each sign-up. **Scan it with your phone before printing** to make sure club.mardajewelry.com opens. To change the text, edit `members/print/poster.html`.

### Photos
- Every photo shows as a centred square with a small Marda monogram in the corner. Members swipe left and right through a piece's photos (it loops from the last back to the first); the numbers and arrows (on computers) still work.
- Best results: **square photos, about 1200 × 1200**, with the piece in the middle. Telegram sends the bot photos at up to 1280 px, which is plenty. Anything that isn't square gets its edges trimmed.

### Bot pieces on mardajewelry.com
- Pieces you add through the bot now also show on the public website, **never with a price** (and never stock numbers). They appear once the VIP head start is over (straight away with `| now`), and the newest 8 go in "Just arrived".
- Add `| club` to a caption to keep a piece in Marda Club only. `/club 12` takes #12 off the website, `/site 12` puts it back. VIP-only pieces never go on the website.
- Changes reach the website within about 5 minutes. A piece's category is matched by words such as "fashion", "silver", "umbrella", "perfume", "mascara", "scarf" or "bandana" (the `aliases` in `assets/js/products.js`); anything else goes under Accessories.
- The website reads this from `clubApi` in `assets/js/products.js`. Change it to `https://club.mardajewelry.com` once that address works.

### Keeping the app fresh
- Pull down at the top of the collection to refresh it.
- The collection also refreshes by itself when a member comes back to the app after a minute or more.
- When a new version of the club is deployed, the app picks it up the next time it is opened and reloads once (never while a piece is open).

### Editing a piece from the bot
Easiest: send `/edit` (or tap **✏️ Edit this piece** under the "Added #12" message), pick the piece, tap what to change (Price, Name, Category, Description, Stock, Photos, Hide/Show, website on/off) and reply with the new value. For photos you can **replace** them all or **add** more; send one photo or several together as an album. `/cancel` stops an edit.

Or type it directly, with the piece's number from `/list`:
- `/price 12 1200` changes the price (shown as "1,200 Birr", members only). `/price 12 none` removes it.
- `/rename 12 Moon Pearl Set` renames it.
- `/cat 12 Silver` changes the category. On the website, the category decides which section it appears in.
- `/note 12 925 sterling silver` adds a short description.

Changes show in the club right away and on the website within about 5 minutes. Reservations already made keep the amount they were made with.
