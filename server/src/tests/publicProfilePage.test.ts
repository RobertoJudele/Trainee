import { describe, it, expect } from "@jest/globals";
import {
  esc,
  safeUrl,
  renderPublicProfile,
  PublicProfileData,
} from "../services/publicProfilePage";

const baseData: PublicProfileData = {
  slug: "andrei-popescu",
  fullName: "Andrei Popescu",
  firstName: "Andrei",
  photoUrl: "https://cdn.example.com/a.jpg",
  bio: "Te ajut să îți atingi obiectivele. Lucrez mai ales cu începători.",
  city: "Cluj-Napoca",
  experienceYears: 5,
  rating: 4.8,
  reviewCount: 32,
  specializations: ["Forță", "HIIT"],
  gyms: [{ name: "World Class", city: "Cluj-Napoca" }],
  sessionRate: 200,
  packages: [
    { name: "O ședință", price: 120, sessionCount: 1 },
    { name: "Pachet 10", price: 1000, sessionCount: 10 },
  ],
  freeFirstSession: false,
  isAvailable: true,
  instagramUrl: "https://instagram.com/andrei",
  facebookUrl: null,
  whatsappUrl: "+40721234567",
};

const options = {
  baseUrl: "https://salvio.ro",
  appleStoreUrl: "https://apps.apple.com/app/id6775085258",
  playStoreUrl: "https://play.google.com/store/apps/details?id=com.juroctech.frontend",
};

describe("esc", () => {
  it("escapes the characters that break out of HTML and attributes", () => {
    expect(esc(`<script>`)).toBe("&lt;script&gt;");
    expect(esc(`" onload="x`)).toBe("&quot; onload=&quot;x");
    expect(esc(`'`)).toBe("&#39;");
    expect(esc(`a & b`)).toBe("a &amp; b");
  });

  it("escapes the ampersand first, so entities are not double-decoded", () => {
    expect(esc("&lt;")).toBe("&amp;lt;");
  });

  it("renders null and undefined as empty rather than the literal words", () => {
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
  });
});

describe("safeUrl", () => {
  it("passes http and https through", () => {
    expect(safeUrl("https://instagram.com/andrei")).toBe("https://instagram.com/andrei");
    expect(safeUrl("http://example.com/")).toBe("http://example.com/");
  });

  it("rejects javascript: and data: payloads", () => {
    // A trainer can type anything into their social link fields; these must never
    // reach an href.
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(safeUrl("JaVaScRiPt:alert(1)")).toBeNull();
  });

  it("rejects junk and empties", () => {
    expect(safeUrl("not a url")).toBeNull();
    expect(safeUrl("")).toBeNull();
    expect(safeUrl(null)).toBeNull();
  });
});

describe("renderPublicProfile", () => {
  it("renders the trainer's details the way the app's trainer page does", () => {
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain("Andrei Popescu");
    expect(html).toContain("Forță");
    expect(html).toContain("5 ani experiență");
    expect(html).toContain("4,8 din 32 de recenzii");
    expect(html).toContain("Primește clienți noi");
    expect(html).toContain("Unde antrenează");
    expect(html).toContain("World Class");
  });

  it("loads the Salvio type families", () => {
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain("fonts.googleapis.com/css2?family=Archivo");
    expect(html).toContain("Manrope");
    expect(html).toContain("IBM+Plex+Mono");
  });

  it("sets canonical and Open Graph tags for link previews", () => {
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain('<link rel="canonical" href="https://salvio.ro/t/andrei-popescu">');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('content="https://cdn.example.com/a.jpg"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
  });

  it("offers both stores, since the page is cached and cannot sniff the platform", () => {
    // A response built for an iPhone gets served to the next Android visitor,
    // so one link chosen from the User-Agent would be wrong half the time.
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain("Descarcă aplicația");
    expect(html).toContain("apps.apple.com");
    expect(html).toContain("play.google.com");
  });

  it("renders only the store that is configured", () => {
    const appleOnly = renderPublicProfile(baseData, {
      baseUrl: "https://salvio.ro",
      appleStoreUrl: "https://apps.apple.com/app/id6775085258",
    });
    expect(appleOnly).toContain("apps.apple.com");
    expect(appleOnly).not.toContain("play.google.com");
  });

  it("omits canonical and og:url when no public domain is configured", () => {
    // Before a consumer domain exists PUBLIC_WEB_URL is unset. A relative
    // canonical would point crawlers at the wrong host.
    const html = renderPublicProfile(baseData, { baseUrl: "" });
    expect(html).not.toContain("rel=\"canonical\"");
    expect(html).not.toContain("og:url");
    expect(html).toContain("Andrei Popescu");
  });

  it("escapes a bio containing a script tag", () => {
    const html = renderPublicProfile(
      { ...baseData, bio: "<script>alert('xss')</script>" },
      options
    );
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });

  it("escapes a name that tries to break out of the title attribute", () => {
    const html = renderPublicProfile(
      { ...baseData, fullName: `x" onerror="alert(1)` },
      options
    );
    expect(html).not.toContain(`onerror="alert(1)"`);
    expect(html).toContain("&quot;");
  });

  it("escapes specialization, gym and package names too", () => {
    const html = renderPublicProfile(
      {
        ...baseData,
        specializations: ["<img src=x onerror=alert(1)>"],
        gyms: [{ name: "<b>Gym</b>", city: "<i>Cluj</i>" }],
        packages: [
          { name: "<u>Pachet</u>", price: 1000, sessionCount: 10 },
          { name: "O ședință", price: 120, sessionCount: 1 },
        ],
      },
      options
    );
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>Gym</b>");
    expect(html).not.toContain("<u>Pachet</u>");
    expect(html).toContain("&lt;img");
  });

  it("falls back to initials when there is no photo", () => {
    const html = renderPublicProfile({ ...baseData, photoUrl: null }, options);
    expect(html).toContain(">AP<");
    expect(html).toContain('name="twitter:card" content="summary"');
    expect(html).not.toContain("og:image");
  });

  it("omits empty sections rather than rendering bare headings", () => {
    const html = renderPublicProfile(
      {
        ...baseData,
        bio: null,
        city: null,
        specializations: [],
        gyms: [],
        sessionRate: null,
        packages: [],
        reviewCount: 0,
      },
      options
    );
    expect(html).not.toContain("Despre");
    expect(html).not.toContain("Unde antrenează");
    expect(html).not.toContain("o ședință");
    expect(html).not.toContain("Rezultate clienți");
    expect(html).toContain("încă fără recenzii pe Salvio");
  });

  it("keeps the meta description within a sensible snippet length", () => {
    const html = renderPublicProfile({ ...baseData, bio: "x".repeat(400) }, options);
    const match = html.match(/<meta name="description" content="([^"]*)"/);
    expect(match).not.toBeNull();
    expect(match![1].length).toBeLessThanOrEqual(155);
  });

  it("says when the trainer isn't taking new clients", () => {
    const html = renderPublicProfile({ ...baseData, isAvailable: false }, options);
    expect(html).toContain("Nu primește clienți noi acum");
    expect(html).not.toContain("Primește clienți noi<");
  });

  it("titles the bio with the first name and quotes its first sentence", () => {
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain("Despre Andrei");
    expect(html).toContain("„Te ajut să îți atingi obiectivele.”");
    expect(html).toContain("Lucrez mai ales cu începători.");
  });
});

describe("renderPublicProfile prices", () => {
  it("quotes the packages, not the old session rate", () => {
    // session_rate is a leftover trainers can no longer edit. The app ignores it
    // once there are packages; the web page used to show it anyway.
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain("de la 100 lei o ședință");
    expect(html).toContain("10 × 100 lei");
    expect(html).toContain("1000 lei");
    expect(html).not.toContain("200 lei");
  });

  it("drops «de la» for a single price and says there are no packages", () => {
    const html = renderPublicProfile(
      { ...baseData, packages: [{ name: "O ședință", price: 120, sessionCount: 1 }] },
      options
    );
    expect(html).toContain("120 lei o ședință");
    expect(html).not.toContain("de la 120");
    expect(html).toContain("Doar ședințe individuale, fără pachete.");
  });

  it("falls back to the session rate when there are no packages", () => {
    const html = renderPublicProfile({ ...baseData, packages: [], sessionRate: 150 }, options);
    expect(html).toContain("150 lei o ședință");
  });

  it("writes decimals with a comma", () => {
    const html = renderPublicProfile(
      { ...baseData, packages: [{ name: "Pachet 4", price: 450, sessionCount: 4 }] },
      options
    );
    expect(html).toContain("112,5 lei o ședință");
  });

  it("shows the free first session badge only when the trainer offers it", () => {
    expect(renderPublicProfile({ ...baseData, freeFirstSession: true }, options)).toContain(
      "Prima ședință gratis"
    );
    expect(renderPublicProfile(baseData, options)).not.toContain("Prima ședință gratis");
  });

  it("names who sets the prices", () => {
    expect(renderPublicProfile(baseData, options)).toContain("Prețurile le stabilește Andrei.");
  });
});

describe("renderPublicProfile contact", () => {
  it("opens WhatsApp with the message pre-filled, even from a bare phone number", () => {
    const html = renderPublicProfile(baseData, options);
    expect(html).toContain("Scrie-i pe WhatsApp");
    expect(html).toContain('href="https://wa.me/40721234567?text=Bun%C4%83%2C%20Andrei!');
    expect(html).not.toContain("Contactează-l");
  });

  it("uses Instagram as the main contact when there is no WhatsApp", () => {
    const html = renderPublicProfile({ ...baseData, whatsappUrl: null }, options);
    expect(html).toContain("Scrie-i pe Instagram");
    expect(html).toContain('href="https://instagram.com/andrei"');
  });

  it("lists the other channels under «Alte moduri de contact»", () => {
    const html = renderPublicProfile(
      { ...baseData, facebookUrl: "facebook.com/andrei.popescu" },
      options
    );
    expect(html).toContain("Alte moduri de contact");
    expect(html).toContain('href="https://facebook.com/andrei.popescu"');
  });

  it("drops a javascript: social link instead of rendering it", () => {
    const html = renderPublicProfile(
      { ...baseData, instagramUrl: "javascript:alert(1)", whatsappUrl: null },
      options
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("Scrie-i pe Instagram");
  });
});

describe("renderPublicProfile images", () => {
  it("renders the credential grid", () => {
    const html = renderPublicProfile(
      {
        ...baseData,
        credentialImages: ["https://cdn.example.com/c1.jpg"],
      },
      options
    );
    expect(html).toContain("Certificări și premii");
    expect(html).toContain('src="https://cdn.example.com/c1.jpg"');
  });

  it("omits a section with no usable images and drops non-http urls", () => {
    const html = renderPublicProfile(
      { ...baseData, credentialImages: ["javascript:alert(1)", ""] },
      options
    );
    expect(html).not.toContain("Certificări");
    expect(html).not.toContain("javascript:");
  });

  it("shows client transformations with before and after photos", () => {
    const html = renderPublicProfile(
      {
        ...baseData,
        transformations: [
          {
            beforeImageUrl: "https://cdn.example.com/b1.jpg",
            afterImageUrl: "https://cdn.example.com/a1.jpg",
            description: "−12 kg în 4 luni",
          },
        ],
      },
      options
    );
    expect(html).toContain("Rezultate clienți");
    expect(html).toContain('src="https://cdn.example.com/b1.jpg"');
    expect(html).toContain('src="https://cdn.example.com/a1.jpg"');
    expect(html).toContain("Înainte");
    expect(html).toContain("După");
    expect(html).toContain("−12 kg în 4 luni");
  });

  it("drops a transformation whose photos aren't http(s), and escapes captions", () => {
    const html = renderPublicProfile(
      {
        ...baseData,
        transformations: [
          {
            beforeImageUrl: "javascript:alert(1)",
            afterImageUrl: "https://cdn.example.com/a1.jpg",
            description: "ascuns",
          },
          {
            beforeImageUrl: "https://cdn.example.com/b2.jpg",
            afterImageUrl: "https://cdn.example.com/a2.jpg",
            description: "<script>x</script>",
          },
        ],
      },
      options
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("ascuns");
    expect(html).not.toContain("<script>x");
    expect(html).toContain("&lt;script&gt;x");
  });
});
