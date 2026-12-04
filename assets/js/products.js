/* =====================================================================
   MARDA JEWELRY — SITE CONTENT
   This is the only file you need to edit to update the website.

   HOW TO ADD A PRODUCT PHOTO
   1. Put the photo in the matching folder, e.g.
        assets/img/products/silver/moon-necklace.jpg
      (square photos look best; around 1200 x 1200 px, under 500 KB)
   2. Add a line to that category's "items" list below:
        { name: "Moon Necklace", photo: "silver/moon-necklace.jpg", note: "925 sterling silver" },
   3. Commit / upload. The site updates in about a minute.

   Items with no photo show an elegant gold placeholder.
   There are deliberately NO prices anywhere on this site.
   ===================================================================== */

window.MARDA_SITE = {
  phone: "+251911101071",          // used for tap-to-call
  phoneDisplay: "+251 911 101 071",
  whatsapp: "",                     // e.g. "251911101071" (no +). Leave "" to hide.
  telegram: "",                     // e.g. "mardajewelry". Leave "" to hide.
  instagram: "",                    // e.g. "mardajewelry" (handle without @). Leave "" to show "coming soon".
  tiktok: "",                       // e.g. "mardajewelry" (handle without @)
  address: "Mulugeta Zeleke Building, Ground Floor",
  area: "Megenagna, Addis Ababa",
  mapQuery: "Mulugeta Zeleke Building, Megenagna, Addis Ababa",
  hours: ""                         // e.g. "Mon – Sat · 9:00 AM – 8:00 PM". Leave "" to hide.
};

window.MARDA_CATEGORIES = [
  {
    id: "silver",
    name: "Silver Jewelry",
    tagline: "Necklaces, rings, bracelets and earrings in real silver.",
    icon: "ring",
    items: [
      { name: "Necklaces" },
      { name: "Rings" },
      { name: "Bracelets" },
      { name: "Earrings" }
    ]
  },
  {
    id: "imitation",
    name: "Imitation Jewelry",
    tagline: "Statement looks for every outfit and occasion.",
    icon: "earring",
    items: [
      { name: "Statement Necklaces" },
      { name: "Hoops & Drops" },
      { name: "Bangles" },
      { name: "Sets" }
    ]
  },
  {
    id: "umbrellas",
    name: "UV Umbrellas",
    tagline: "Sun-protective umbrellas that look as good as they work.",
    icon: "umbrella",
    items: [
      { name: "Compact UV Umbrellas" },
      { name: "Patterned Umbrellas" }
    ]
  },
  {
    id: "perfumes",
    name: "Perfumes",
    tagline: "Signature scents to finish the look.",
    icon: "perfume",
    items: [
      { name: "Floral" },
      { name: "Oriental & Oud" },
      { name: "Fresh" }
    ]
  },
  {
    id: "mascara",
    name: "Mascara & Beauty",
    tagline: "Lash-lifting mascara and beauty essentials.",
    icon: "mascara",
    items: [
      { name: "Volume Mascara" },
      { name: "Lengthening Mascara" }
    ]
  },
  {
    id: "scarves",
    name: "Scarves",
    tagline: "Soft, elegant scarves in every season's colors.",
    icon: "scarf",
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
    items: [
      { name: "Hair Accessories" },
      { name: "Little Gifts" }
    ]
  }
];
