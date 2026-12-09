/**
 * Server-rendered public trainer page — the link a trainer puts in their
 * Instagram bio, and the app's only indexable surface.
 *
 * Mirrors the app's trainer page (frontend/app/trainers/[id].tsx): photo, name,
 * price second, then about, gyms, client results, credentials, and a contact
 * bar that stays in reach. Same copy, same price rules, same type families.
 *
 * Everything interpolated here is user input: names, bios, city, gym names,
 * package names, captions. It is escaped on the way in, without exception.
 * There is no template engine in this project to do it for us, so `esc` is the
 * only thing between a trainer's bio and stored XSS on a public page.
 */

import { summarizePrices, formatLei, PricedPackage } from "../utils/priceSummary";
import { whatsAppChatUrl } from "../utils/whatsapp";

export interface PublicTransformation {
  beforeImageUrl: string;
  afterImageUrl: string;
  description: string;
}

export interface PublicProfileData {
  slug: string;
  fullName: string;
  /** For "Despre Andrei", "Prețurile le stabilește Andrei" and the WhatsApp greeting. */
  firstName?: string | null;
  photoUrl?: string | null;
  bio?: string | null;
  city?: string | null;
  experienceYears?: number | null;
  rating: number;
  reviewCount: number;
  specializations: string[];
  /** Only the gyms where the trainer is currently available. */
  gyms: { name: string; city?: string | null }[];
  /** Public image URLs in display order; empty or absent hides the section. */
  credentialImages?: string[];
  transformations?: PublicTransformation[];
  /** The pre-packages flat rate. Only used when the trainer has no packages. */
  sessionRate?: number | string | null;
  packages?: PricedPackage[];
  freeFirstSession?: boolean;
  isAvailable?: boolean;
  instagramUrl?: string | null;
  facebookUrl?: string | null;
  /** As the trainer saved it: a bare number or a wa.me / api.whatsapp.com link. */
  whatsappUrl?: string | null;
}

export interface PageOptions {
  /** Absolute base URL, e.g. https://salvio.ro — no trailing slash. */
  baseUrl: string;
  /**
   * Both store listings are rendered rather than one chosen from the
   * User-Agent: this page is served with Cache-Control: public, so a response
   * built for an iPhone would then be handed to an Android visitor. Detecting
   * server-side would need Vary: User-Agent, which throws the cache away.
   */
  appleStoreUrl?: string;
  playStoreUrl?: string;
}

/** HTML-escapes text. Covers the attribute-context characters too. */
export const esc = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/**
 * Only http(s) URLs are allowed through into href/src. Blocks javascript: and
 * data: payloads that a trainer could otherwise store in their social links.
 */
export const safeUrl = (value: unknown): string | null => {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
};

/** Social links are typed by hand ("instagram.com/andrei"), so a missing scheme is added first. */
const socialUrl = (value?: string | null): string | null => {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  return safeUrl(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
};

const truncate = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

/**
 * Romanian puts "de" between a number and its noun from 20 up ("23 de recenzii",
 * "5 recenzii", "101 recenzii"). Same rule as roCount in the app.
 */
const roCount = (n: number, one: string, many: string): string => {
  if (n === 1) return `1 ${one}`;
  const lastTwo = n % 100;
  const needsDe = n >= 20 && (lastTwo === 0 || lastTwo >= 20);
  return `${n} ${needsDe ? "de " : ""}${many}`;
};

type Channel = "WhatsApp" | "Instagram" | "Facebook";

interface ContactOption {
  channel: Channel;
  url: string;
}

/** WhatsApp first: it is the only channel that can carry the greeting. */
const contactOptions = (data: PublicProfileData): ContactOption[] => {
  const greeting = data.firstName
    ? `Bună, ${data.firstName}! Te-am găsit pe Salvio și aș vrea să aflu mai multe despre antrenamente.`
    : "Bună! Te-am găsit pe Salvio și aș vrea să aflu mai multe despre antrenamente.";
  const options: ContactOption[] = [];
  const whatsapp = whatsAppChatUrl(data.whatsappUrl, greeting);
  if (whatsapp) options.push({ channel: "WhatsApp", url: whatsapp });
  const instagram = socialUrl(data.instagramUrl);
  if (instagram) options.push({ channel: "Instagram", url: instagram });
  const facebook = socialUrl(data.facebookUrl);
  if (facebook) options.push({ channel: "Facebook", url: facebook });
  return options;
};

const sectionHead = (title: string): string =>
  `<div class="head"><h2>${esc(title)}</h2><span class="rule"></span></div>`;

const CHECK_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

const priceSection = (data: PublicProfileData): string => {
  const summary = summarizePrices(data.sessionRate, data.packages ?? []);
  if (!summary) return "";
  const headline = `${summary.showFrom ? "de la " : ""}${formatLei(summary.lowest)} lei o ședință`;
  const only = summary.options[0];
  // Rows whenever there is a choice, or when the one price is a pack: "Pachet 10"
  // at 100 lei a session needs its 10 × 100 = 1000 spelled out.
  const showRows = summary.options.length > 1 || only.sessions > 1;
  const rows = showRows
    ? `<ul class="rows price-rows">${summary.options
        .map(
          (option) =>
            `<li><span>${esc(option.kind === "single" ? "O ședință" : option.name)}${
              option.sessions > 1
                ? `<em>${esc(`${option.sessions} × ${formatLei(option.perSession)} lei`)}</em>`
                : ""
            }</span><b>${esc(formatLei(option.total))} lei</b></li>`
        )
        .join("")}</ul>`
    : `<p class="note">Doar ședințe individuale, fără pachete.</p>`;
  return `<section class="price">
      <div class="price-head"><p class="headline">${esc(headline)}</p>${
        data.freeFirstSession ? `<span class="badge">${CHECK_ICON}Prima ședință gratis</span>` : ""
      }</div>
      ${rows}
      ${data.firstName ? `<p class="set-by">Prețurile le stabilește ${esc(data.firstName)}.</p>` : ""}
    </section>`;
};

const aboutSection = (data: PublicProfileData): string => {
  const bio = (data.bio ?? "").trim();
  if (!bio) return "";
  // The first sentence, in the trainer's own voice, reads as a quote.
  const match = bio.match(/^(.{12,140}?[.!?])\s+([\s\S]+)$/);
  const quote = match ? `<p class="quote">„${esc(match[1])}”</p>` : "";
  const rest = match ? match[2] : bio;
  return `<section>${sectionHead(data.firstName ? `Despre ${data.firstName}` : "Despre")}${quote}<p class="text">${esc(rest)}</p></section>`;
};

const gymsSection = (data: PublicProfileData): string => {
  if (data.gyms.length) {
    return `<section>${sectionHead("Unde antrenează")}<ul class="rows gyms">${data.gyms
      .map((g) => `<li><b>${esc(g.name)}</b>${g.city ? `<span>${esc(g.city)}</span>` : ""}</li>`)
      .join("")}</ul></section>`;
  }
  return data.city
    ? `<section>${sectionHead("Unde antrenează")}<p class="text">Antrenează în ${esc(data.city)}</p></section>`
    : "";
};

const resultsSection = (data: PublicProfileData): string => {
  const cards = (data.transformations ?? [])
    .map((t) => ({ before: safeUrl(t.beforeImageUrl), after: safeUrl(t.afterImageUrl), text: t.description }))
    .filter((t): t is { before: string; after: string; text: string } => Boolean(t.before && t.after));
  if (!cards.length) return "";
  const photo = (url: string, label: string) =>
    `<figure><img src="${esc(url)}" alt="${esc(label)}" loading="lazy"><figcaption>${label}</figcaption></figure>`;
  return `<section>${sectionHead("Rezultate clienți")}<div class="results${cards.length === 1 ? " single" : ""}">${cards
    .map(
      (c) =>
        `<article class="result"><div class="pair">${photo(c.before, "Înainte")}${photo(c.after, "După")}</div><p>${esc(c.text)}</p></article>`
    )
    .join("")}</div></section>`;
};

/**
 * Credential photos. Every URL goes through safeUrl: these come from S3 today,
 * but the column is a plain VARCHAR the trainer's uploads write into, so it is
 * treated as untrusted like every other field here.
 */
const credentialsSection = (urls?: string[] | null): string => {
  const safe = (urls ?? []).map(safeUrl).filter((url): url is string => Boolean(url));
  if (!safe.length) return "";
  return `<section>${sectionHead("Certificări și premii")}<div class="grid">${safe
    .map((url) => `<img src="${esc(url)}" alt="Certificare" loading="lazy">`)
    .join("")}</div></section>`;
};

const factsLine = (data: PublicProfileData): string => {
  const years =
    data.experienceYears && data.experienceYears > 0
      ? `${roCount(data.experienceYears, "an", "ani")} experiență`
      : null;
  const reviews =
    data.reviewCount > 0
      ? `${data.rating.toFixed(1).replace(".", ",")} din ${roCount(data.reviewCount, "recenzie", "recenzii")}`
      : "încă fără recenzii pe Salvio";
  return [years, reviews].filter(Boolean).join(" · ");
};

const pageCss = `
:root{--primary:#047857;--primary-dark:#065F46;--text:#0F172A;--muted:#64748B;--body:#334155;--line:#E2E8F0;--line-strong:#CBD5E1;--bg:#F8FAFC;--surface:#FFFFFF;--sunken:#F1F5F9;--badge-bg:#ECFDF5;
--display:"Archivo","Arial Narrow",sans-serif;--ui:"Manrope","Segoe UI",system-ui,sans-serif;--mono:"IBM Plex Mono",ui-monospace,monospace}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:var(--ui);font-weight:500;font-size:16px;line-height:1.5;background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
img{display:block;max-width:100%}
.page{max-width:560px;margin:0 auto;padding-bottom:calc(96px + env(safe-area-inset-bottom,0px))}
.photo{height:clamp(300px,82vw,440px);background:var(--sunken);position:relative;overflow:hidden}
.photo img{width:100%;height:100%;object-fit:cover;object-position:center 25%}
.photo .initials{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:var(--display);font-stretch:75%;font-weight:800;font-size:72px;color:var(--muted)}
main{padding:18px 20px 0}
h1{font-family:var(--display);font-stretch:75%;font-weight:800;text-transform:uppercase;font-size:40px;line-height:44px;overflow-wrap:anywhere}
.pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.pill{background:var(--primary);color:#fff;font-weight:600;font-size:14px;line-height:20px;padding:5px 12px;border-radius:999px}
.facts{font-size:15px;line-height:22px;color:var(--body);margin-top:6px}
.availability{font-size:15px;line-height:22px;font-weight:600;color:var(--primary-dark);margin-top:4px}
.availability.off{color:var(--muted)}
.price{margin-top:20px}
.price-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
.headline{font-weight:700;font-size:24px;line-height:30px}
.badge{display:inline-flex;align-items:center;gap:5px;background:var(--badge-bg);color:var(--primary-dark);font-weight:700;font-size:13px;line-height:18px;padding:5px 10px;border-radius:6px}
.rows{list-style:none}
.rows li{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line)}
.rows li:last-child{border-bottom:1px solid var(--line)}
.price-rows{margin-top:10px}
.price-rows span{font-size:15px;line-height:22px}
.price-rows em{font-style:normal;color:var(--muted)}
.price-rows em::before{content:"  ·  ";white-space:pre}
.price-rows b{font-family:var(--mono);font-weight:600;font-size:15px;white-space:nowrap}
.note{font-size:15px;line-height:22px;color:var(--body);margin-top:6px}
.set-by{font-size:13px;line-height:20px;color:var(--muted);margin-top:8px}
section{margin-top:48px}
section.price{margin-top:20px}
.head{display:flex;align-items:center;gap:12px;margin-bottom:14px}
h2{font-family:var(--display);font-stretch:75%;font-weight:800;text-transform:uppercase;font-size:24px;line-height:28px}
.rule{flex:1;height:2px;background:var(--text)}
.quote{font-weight:600;font-size:20px;line-height:28px;margin-bottom:10px}
.text{color:var(--body);white-space:pre-wrap}
.gyms li{padding:12px 0;display:block}
.gyms b{font-weight:700}
.gyms span{display:block;color:var(--muted);font-size:14px;line-height:20px}
.results{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;margin:0 -20px;padding:0 20px 4px;scrollbar-width:none}
.results::-webkit-scrollbar{display:none}
.result{flex:0 0 86%;scroll-snap-align:center;background:var(--surface);border:1px solid var(--line);border-radius:20px;overflow:hidden}
.results.single .result{flex-basis:100%}
.pair{display:flex;gap:2px;background:var(--line)}
.pair figure{flex:1;position:relative;aspect-ratio:3/4;background:var(--sunken)}
.pair img{width:100%;height:100%;object-fit:cover}
.pair figcaption{position:absolute;left:0;right:0;bottom:0;padding:8px 10px;background:rgba(15,23,42,.6);color:#fff;font-family:var(--mono);font-weight:600;font-size:12px;letter-spacing:.06em;text-transform:uppercase}
.result p{font-size:15px;line-height:22px;padding:14px 16px 16px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.grid img{width:100%;aspect-ratio:1;object-fit:contain;border-radius:14px;background:var(--surface);border:1px solid var(--line)}
.others{display:flex;gap:10px}
.btn{display:flex;align-items:center;justify-content:center;height:52px;padding:0 20px;border-radius:14px;font-weight:700;font-size:16px;text-decoration:none;flex:1;text-align:center}
.btn.primary{background:var(--primary);color:#fff}
.btn.primary:active{background:var(--primary-dark)}
.btn.outline{background:var(--surface);color:var(--text);border:1.5px solid var(--line-strong)}
.foot{text-align:center;color:var(--muted);font-size:13px;line-height:20px;padding:40px 20px 0}
.foot a{color:var(--primary);font-weight:700;text-decoration:none}
.bar{position:fixed;left:0;right:0;bottom:0;background:var(--surface);border-top:1px solid var(--line);box-shadow:0 -4px 16px rgba(15,23,42,.06);padding:12px max(20px,env(safe-area-inset-right,0px)) max(12px,env(safe-area-inset-bottom,0px)) max(20px,env(safe-area-inset-left,0px))}
.bar .btn{max-width:520px;margin:0 auto}
`;

export const renderPublicProfile = (
  data: PublicProfileData,
  options: PageOptions
): string => {
  // Omitted entirely when no public base URL is configured: a relative canonical
  // or og:url is worse than none — crawlers need absolute URLs, and a wrong one
  // tells them the page lives somewhere it doesn't.
  const canonical = options.baseUrl
    ? `${options.baseUrl}/t/${encodeURIComponent(data.slug)}`
    : null;
  const photo = safeUrl(data.photoUrl);
  const appleUrl = safeUrl(options.appleStoreUrl);
  const playUrl = safeUrl(options.playStoreUrl);
  const contacts = contactOptions(data);
  const [primary, ...others] = contacts;

  // Kept short: this is the snippet in search results and link previews.
  const description = truncate(
    data.bio?.trim() ||
      `Antrenor personal${data.city ? ` în ${data.city}` : ""} pe Salvio.`,
    155
  );

  return `<!DOCTYPE html>
<html lang="ro">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(data.fullName)} — Antrenor personal${data.city ? ` în ${esc(data.city)}` : ""} | Salvio</title>
<meta name="description" content="${esc(description)}">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}
<meta property="og:type" content="profile">
<meta property="og:title" content="${esc(data.fullName)} — Antrenor personal">
<meta property="og:description" content="${esc(description)}">
${canonical ? `<meta property="og:url" content="${esc(canonical)}">` : ""}
${photo ? `<meta property="og:image" content="${esc(photo)}">` : ""}
<meta name="twitter:card" content="${photo ? "summary_large_image" : "summary"}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@75,800&family=IBM+Plex+Mono:wght@500;600&family=Manrope:wght@500;600;700&display=swap">
<style>${pageCss}</style>
</head>
<body>
<div class="page">
  <div class="photo">
    ${
      photo
        ? `<img src="${esc(photo)}" alt="${esc(data.fullName)}">`
        : `<div class="initials">${esc(initialsOf(data.fullName))}</div>`
    }
  </div>
  <main>
    <h1>${esc(data.fullName)}</h1>
    ${
      data.specializations.length
        ? `<div class="pills">${data.specializations
            .map((s) => `<span class="pill">${esc(s)}</span>`)
            .join("")}</div>`
        : ""
    }
    <p class="facts">${esc(factsLine(data))}</p>
    ${
      data.isAvailable === undefined
        ? ""
        : data.isAvailable
          ? `<p class="availability">Primește clienți noi</p>`
          : `<p class="availability off">Nu primește clienți noi acum</p>`
    }
    ${priceSection(data)}
    ${aboutSection(data)}
    ${gymsSection(data)}
    ${resultsSection(data)}
    ${credentialsSection(data.credentialImages)}
    ${
      others.length
        ? `<section>${sectionHead("Alte moduri de contact")}<div class="others">${others
            .map(
              (o) =>
                `<a class="btn outline" href="${esc(o.url)}" rel="nofollow noopener">${o.channel}</a>`
            )
            .join("")}</div></section>`
        : ""
    }
  </main>
  <p class="foot">
    ${esc(data.fullName)} își gestionează programul pe <strong>Salvio</strong>.<br>
    Descarcă aplicația:
    ${
      appleUrl || playUrl
        ? [
            appleUrl ? `<a href="${esc(appleUrl)}" rel="nofollow noopener">iPhone</a>` : "",
            playUrl ? `<a href="${esc(playUrl)}" rel="nofollow noopener">Android</a>` : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : "Salvio"
    }
  </p>
</div>
${
  primary
    ? `<div class="bar"><a class="btn primary" href="${esc(primary.url)}" rel="nofollow noopener">Scrie-i pe ${primary.channel}</a></div>`
    : ""
}
</body>
</html>`;
};

const initialsOf = (fullName: string): string =>
  fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";

/** Minimal 404, same type and colours, so a dead link doesn't look broken. */
export const renderNotFound = (options: PageOptions): string => `<!DOCTYPE html>
<html lang="ro">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Profil inexistent | Salvio</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@75,800&family=Manrope:wght@500;700&display=swap">
<style>
body{font-family:"Manrope","Segoe UI",system-ui,sans-serif;font-weight:500;background:#F8FAFC;color:#0F172A;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}
h1{font-family:"Archivo","Arial Narrow",sans-serif;font-stretch:75%;font-weight:800;text-transform:uppercase;font-size:32px;line-height:36px;margin-bottom:8px}
p{color:#64748B;font-size:15px}
a{color:#047857;font-weight:700;text-decoration:none}
</style>
</head>
<body>
<div>
  <h1>Profilul nu există</h1>
  <p>Linkul e greșit sau antrenorul și-a șters profilul.</p>
  ${
    safeUrl(options.appleStoreUrl) || safeUrl(options.playStoreUrl)
      ? `<p>Descarcă Salvio: ${[
          safeUrl(options.appleStoreUrl)
            ? `<a href="${esc(safeUrl(options.appleStoreUrl))}" rel="nofollow noopener">iPhone</a>`
            : "",
          safeUrl(options.playStoreUrl)
            ? `<a href="${esc(safeUrl(options.playStoreUrl))}" rel="nofollow noopener">Android</a>`
            : "",
        ]
          .filter(Boolean)
          .join(" · ")}</p>`
      : ""
  }
</div>
</body>
</html>`;
