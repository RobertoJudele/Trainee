/**
 * The price summary a trainer page shows: "de la 100 lei o ședință" plus one row
 * per package. A copy of summarizePrices in frontend/src/lib/trainerPage.ts,
 * so the public web page quotes the same price as the app. Change both together.
 *
 * Packages are the prices; a single session is a 1-session package. The flat
 * session rate is a leftover trainers can no longer edit, so it only counts when
 * there are no packages at all, matching minSessionPriceExpression in pricing.ts.
 */

export interface PriceOption {
  /** "single" is one session at the session rate; "package" is a pack. */
  kind: "single" | "package";
  name?: string;
  sessions: number;
  total: number;
  perSession: number;
}

export interface PriceSummary {
  /** The lowest price per session a client can actually book. */
  lowest: number;
  /** True when the options differ per session, so the headline reads "de la". */
  showFrom: boolean;
  options: PriceOption[];
}

export interface PricedPackage {
  name: string;
  price: number | string;
  sessionCount: number;
}

const roundLei = (value: number): number => Math.round(value * 100) / 100;

export const summarizePrices = (
  sessionRate: number | string | null | undefined,
  packages: ReadonlyArray<PricedPackage>
): PriceSummary | null => {
  const options: PriceOption[] = [];
  for (const pkg of packages) {
    const total = Number(pkg.price);
    if (!Number.isFinite(total) || total <= 0 || !(pkg.sessionCount > 0)) continue;
    options.push({
      kind: "package",
      name: pkg.name,
      sessions: pkg.sessionCount,
      total: roundLei(total),
      perSession: roundLei(total / pkg.sessionCount),
    });
  }
  if (options.length === 0) {
    const single = Number(sessionRate);
    if (!Number.isFinite(single) || single <= 0) return null;
    options.push({ kind: "single", sessions: 1, total: roundLei(single), perSession: roundLei(single) });
  }
  const lowest = Math.min(...options.map((o) => o.perSession));
  return { lowest, showFrom: options.some((o) => o.perSession > lowest), options };
};

/** "120" or "112,5": lei without trailing zeros, with the Romanian decimal comma. */
export const formatLei = (value: number): string => String(roundLei(value)).replace(".", ",");
