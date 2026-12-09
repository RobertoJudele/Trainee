import { describe, it, expect } from "@jest/globals";
import { summarizePrices } from "../utils/priceSummary";

// Mirrors the app's summarizePrices (frontend/src/lib/trainerPage.ts): the web
// page and the app must quote a trainer the same price.
describe("summarizePrices", () => {
  it("takes the price from the packages, not the old session rate", () => {
    const summary = summarizePrices(200, [{ name: "O ședință", price: "120.00", sessionCount: 1 }]);
    expect(summary?.lowest).toBe(120);
    expect(summary?.showFrom).toBe(false);
  });

  it("reads «de la» when the packages differ per session", () => {
    const summary = summarizePrices(null, [
      { name: "O ședință", price: 120, sessionCount: 1 },
      { name: "Pachet 10", price: 1000, sessionCount: 10 },
    ]);
    expect(summary?.lowest).toBe(100);
    expect(summary?.showFrom).toBe(true);
    expect(summary?.options.map((o) => o.perSession)).toEqual([120, 100]);
  });

  it("falls back to the session rate when there are no packages", () => {
    const summary = summarizePrices("150", []);
    expect(summary?.lowest).toBe(150);
    expect(summary?.options).toEqual([
      { kind: "single", sessions: 1, total: 150, perSession: 150 },
    ]);
  });

  it("skips packages with no price or no sessions", () => {
    const summary = summarizePrices(null, [
      { name: "Gol", price: 0, sessionCount: 1 },
      { name: "Fără ședințe", price: 100, sessionCount: 0 },
      { name: "O ședință", price: 90, sessionCount: 1 },
    ]);
    expect(summary?.options).toHaveLength(1);
    expect(summary?.lowest).toBe(90);
  });

  it("returns null when nothing is priced", () => {
    expect(summarizePrices(null, [])).toBeNull();
    expect(summarizePrices(0, [])).toBeNull();
  });
});
