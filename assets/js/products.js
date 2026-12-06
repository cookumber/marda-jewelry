/* =====================================================================
   MARDA JEWELRY — SITE CONTENT
   This is the only file you need to edit to update the website.

   HOW TO ADD A PRODUCT PHOTO
   1. Put the photo in the matching folder, e.g.
        assets/img/products/silver/moon-necklace.jpg
      (square photos look best; around 1200 x 1200 px, under 500 KB)
   2. Add a line to that category's "items" list below:
        { name: "Moon Necklace", photo: "silver/moon-necklace.jpg", note: "925 sterling silver" },
      Several photos of one piece? Use "photos" instead (the first is the cover):
        { name: "Moon Necklace", photos: ["silver/moon-1.jpg", "silver/moon-2.jpg"] },
      Add  featured: true  to show a piece in the "Just arrived" strip at the top.
   3. Commit / upload. The site updates in about a minute.

   PIECES ADDED THROUGH THE MARDA BOT appear on the site by themselves, after
   the VIP head start, without a price. Add "| club" to a caption, or send
   /club 12 to the bot, to keep a piece in Marda Club only.

   Items with no photo show an elegant gold placeholder.
   There are deliberately NO prices anywhere on this site.
   ===================================================================== */

window.MARDA_SITE = {
  phone: "+251911101071",          // used for tap-to-call
  phoneDisplay: "+251 911 101 071",
  whatsapp: "",                     // e.g. "251911101071" (no +). Leave "" to hide.
  telegram: "mardajewelry",                     // e.g. "mardajewelry". Leave "" to hide.
  instagram: "marda.jewelry",                    // e.g. "mardajewelry" (handle without @). Leave "" to show "coming soon".
  tiktok: "marda.jewelry.co",                       // e.g. "mardajewelry" (handle without @)
  address: "Mulugeta Zeleke Building, Ground Floor",
  area: "Megenagna, Addis Ababa",
  mapQuery: "Mulugeta Zeleke Building, Megenagna, Addis Ababa",
  clubApi: "https://marda-club.cookumber.workers.dev", // pieces added through the Marda bot show up here automatically (never with a price)
  membersUrl: "https://marda-club.cookumber.workers.dev/", // Marda Club. Switch to "https://club.mardajewelry.com/" once that address works.
  hours: ""                         // e.g. "Mon – Sat · 9:00 AM – 8:00 PM". Leave "" to hide.
};

window.MARDA_CATEGORIES = [
  {
    id: "imitation",
    name: "Fashion Jewelry",
    tagline: "Gold-tone statement pieces for every outfit and occasion.",
    icon: "earring",
    aliases: ["fashion", "imitation", "gold", "earring", "necklace", "bracelet", "pendant", "hoop"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Woven Crescent Hoops", note: "Chunky gold-tone basket-weave half hoops", featured: true,
        photos: ["imitation/woven-crescent-hoops-1.jpg", "imitation/woven-crescent-hoops-2.jpg", "imitation/woven-crescent-hoops-3.jpg", "imitation/woven-crescent-hoops-4.jpg", "imitation/woven-crescent-hoops-5.jpg"] },
      { name: "Ethiopian Cross Earrings", note: "Gold-tone filigree Ethiopian cross studs", featured: true,
        photos: ["imitation/ethiopian-cross-earrings-1.jpg", "imitation/ethiopian-cross-earrings-2.jpg"] },
      { name: "Sunburst Dome Studs", note: "Layered gold-tone sunburst with a polished dome", featured: true,
        photos: ["imitation/sunburst-dome-studs-1.jpg", "imitation/sunburst-dome-studs-2.jpg", "imitation/sunburst-dome-studs-3.jpg"] },
      { name: "Hamsa Beaded Bracelet Stack", note: "Stackable beaded set with hamsa charm and tassel. Turquoise or pastel.", featured: true,
        photos: ["imitation/hamsa-bracelet-stack-1.jpg", "imitation/hamsa-bracelet-stack-2.jpg", "imitation/hamsa-bracelet-stack-3.jpg", "imitation/hamsa-bracelet-stack-4.jpg", "imitation/hamsa-bracelet-stack-5.jpg"] },
      { name: "Pearl Clover Drop Earrings", note: "Mother-of-pearl clover with a pearl drop, gold-tone", featured: true, photo: "imitation/pearl-clover-drop.jpg" },
      { name: "Onyx Pearl Flower Studs", note: "Black crystal centre ringed with pearls", featured: true,
        photos: ["imitation/onyx-pearl-flower-1.jpg", "imitation/onyx-pearl-flower-2.jpg"] },
      { name: "Pearl Starburst Studs", note: "Gold-tone burst tipped with tiny pearls", featured: true, photo: "imitation/pearl-starburst.jpg" },
      { name: "Champagne Pearl Crystal Bar Earrings", note: "Champagne pearl under a baguette crystal, gold-tone", photo: "imitation/champagne-pearl-bar.jpg" },
      { name: "Silver Pearl Crystal Bar Earrings", note: "White pearl under a baguette crystal, silver-tone", photo: "imitation/silver-pearl-bar.jpg" },
      { name: "Silver Loop Pearl Drop Earrings", note: "Sculpted silver-tone loop holding a pearl", photo: "imitation/silver-loop-pearl.jpg" },
      { name: "Pavé Square Studs", note: "Gold-tone squares set with sparkling crystals", photo: "imitation/pave-square-studs.jpg" },
      { name: "Open Square Crystal Studs", note: "Open-square studs edged in crystals", photo: "imitation/open-square-crystal-studs.jpg" },
      { name: "Gold Cross Pendant", note: "Clean, polished gold-tone cross", photo: "imitation/gold-cross-pendant.jpg" }
    ]
  },
  {
    id: "silver",
    name: "Silver Jewelry",
    tagline: "Necklaces, rings, bracelets and earrings in real silver.",
    icon: "ring",
    aliases: ["silver", "925"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Necklaces" },
      { name: "Rings" },
      { name: "Bracelets" },
      { name: "Earrings" }
    ]
  },
  {
    id: "umbrellas",
    name: "UV Umbrellas",
    tagline: "Sun-protective umbrellas that look as good as they work.",
    icon: "umbrella",
    aliases: ["umbrella"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Three-Fold LED Umbrella", note: "Automatic, double-rib frame with built-in LED" },
      { name: "Wood-Handle Automatic Umbrella", note: "Folding, windproof 8-rib frame with a J-hook handle in wood or black", featured: true,
        photos: ["umbrellas/wood-handle-umbrella-1.jpg", "umbrellas/wood-handle-umbrella-2.jpg", "umbrellas/wood-handle-umbrella-3.jpg", "umbrellas/wood-handle-umbrella-4.jpg"] },
      { name: "UV Gloves & Arm Sleeves", note: "Cotton sun protection for hands and arms" }
    ]
  },
  {
    id: "perfumes",
    name: "Perfumes",
    tagline: "Signature scents to finish the look.",
    icon: "perfume",
    aliases: ["perfume", "fragrance", "scent"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Floral" },
      { name: "Oriental & Oud" },
      { name: "Fresh" }
    ]
  },
  {
    id: "mascara",
    name: "Beauty & Care",
    tagline: "Mascara, concealer and little beauty helpers.",
    icon: "mascara",
    aliases: ["mascara", "makeup", "make-up", "beauty", "concealer", "lip"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Mascara" },
      { name: "PRO.conceal HD Concealer", note: "High-definition liquid concealer & colour corrector in many shades, 10 g", featured: true,
        photos: ["mascara/pro-conceal-1.jpg", "mascara/pro-conceal-2.jpg", "mascara/pro-conceal-3.jpg", "mascara/pro-conceal-4.jpg"] },
      { name: "Mini Travel Bottle Set", note: "For carrying your cosmetics on the go" },
      { name: "Root Comb Applicator Bottle", note: "120 ml, for hair oils and treatments" },
      { name: "2-in-1 Bath Brush & Loofah", note: "Soft bristles on one side, loofah on the other" }
    ]
  },
  {
    id: "scarves",
    name: "Scarves",
    tagline: "Soft, elegant scarves in every season's colors.",
    icon: "scarf",
    aliases: ["scarf", "scarves", "shawl"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Silk-feel Scarves" },
      { name: "Everyday Scarves" }
    ]
  },
  {
    id: "bandanas",
    name: "Bandanas",
    tagline: "Playful prints for hair, neck or bag.",
    icon: "bandana",
    aliases: ["bandana"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Printed Bandanas" },
      { name: "Solid Bandanas" }
    ]
  },
  {
    id: "accessories",
    name: "Girly Accessories",
    tagline: "Hair clips, little gifts and everything in between.",
    icon: "bow",
    aliases: ["accessor", "keychain", "bag", "hair"],   // words in a bot caption category that put a piece here
    items: [
      { name: "Pom-Pom Buddy Keychains", note: "Fluffy bag charms with googly eyes and little legs, in lots of colors", featured: true,
        photos: ["accessories/pom-pom-buddy-keychain-1.jpg", "accessories/pom-pom-buddy-keychain-2.jpg", "accessories/pom-pom-buddy-keychain-3.jpg"] },
      { name: "Caterpillar Bag Charm", note: "Furry, funny and impossible not to smile at" },
      { name: "Mango Plush Keychain", note: "Fruit pom-pom key chain" },
      { name: "Hair Accessories" }
    ]
  }
];
