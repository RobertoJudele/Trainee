import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "fs";
import { join } from "path";
import { globSync } from "glob";

// Every list of trainers shown to someone must hide other accounts' mock
// trainers, which only Trainer.listedFor(viewer) does. A bare
// Trainer.scope("active") is the listing that forgot it: a mock would show up on
// the map, in search or in a count for everyone.
describe("no unscoped trainer listing", () => {
  it('only models/trainer.ts uses scope("active"); everything else uses Trainer.listedFor(viewer)', () => {
    const root = join(__dirname, "..");
    const files = globSync("**/*.ts", {
      cwd: root,
      ignore: ["tests/**", "models/trainer.ts"],
      absolute: true,
    });

    // Comments may mention it (db.ts explains the merge strategy with it).
    const code = (f: string) =>
      readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const offenders = files
      .filter((f) => /scope\(\s*["']active["']\s*\)/.test(code(f)))
      .map((f) => f.slice(root.length + 1));

    expect(offenders).toEqual([]);
  });
});
