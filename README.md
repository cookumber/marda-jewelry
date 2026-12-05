# Marda Jewelry · mardajewelry.com

Showcase website for Marda Jewelry, Mulugeta Zeleke Building, Ground Floor, Megenagna, Addis Ababa.

It is a plain static site (HTML, CSS, JS) hosted free on GitHub Pages. **No prices, no cart, no payments, on purpose:** the site shows the pieces so customers come and buy in person.

## Updating the site

Everything you'd normally change lives in **`assets/js/products.js`**:

- **Contact details:** phone, WhatsApp, Telegram, Instagram, TikTok, opening hours. Empty values are hidden or shown as "coming soon".
- **Categories and items:** each category has a list of `items`.

### Adding a product photo

1. Upload the photo into the category folder, e.g. `assets/img/products/silver/moon-necklace.jpg`.
   Square photos about 1200×1200 px and under 500 KB look and load best.
2. In `products.js`, add it to that category:
   ```js
   { name: "Moon Necklace", photo: "silver/moon-necklace.jpg", note: "925 sterling silver" },
   ```
3. Commit. GitHub Pages republishes in about a minute.

The first item with a photo in each category automatically becomes that category's cover image. Items without a photo show a gold placeholder.

You can do all of this in the browser on github.com: open the folder, click **Add file → Upload files**, then edit `products.js` with the pencil icon.

Category folders: `silver`, `imitation` (Fashion Jewelry), `umbrellas`, `perfumes`, `mascara`, `scarves`, `bandanas`, `accessories`.

## Preview locally

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Domain (Namecheap → GitHub Pages)

In Namecheap: Domain List → mardajewelry.com → Manage → Advanced DNS. Remove any existing parking/URL-redirect records for `@` and `www`, then add:

| Type  | Host | Value                    |
|-------|------|--------------------------|
| A     | @    | 185.199.108.153          |
| A     | @    | 185.199.109.153          |
| A     | @    | 185.199.110.153          |
| A     | @    | 185.199.111.153          |
| CNAME | www  | `cookumber.github.io.` |

Then in the repository's Settings → Pages, confirm the custom domain is `mardajewelry.com` and tick **Enforce HTTPS** once it becomes available.

> After editing `products.js`, `main.js` or `style.css`, bump the `?v=` number on those links in `index.html` so visitors get the new version right away instead of a cached copy.
