import { describe, expect, it } from "vitest";
import { validateAndRepairAbc } from "../abcValidator";
import { getMeasureDurations } from "../sections";

const commonTime = {
  timeSignature: "4/4",
  noteLength: "1/4",
  measureCount: 1,
};

describe("validateAndRepairAbc", () => {
  it("accepts a measure with the expected duration", () => {
    const result = validateAndRepairAbc("C D E F |\nw: do re mi fa", commonTime);

    expect(result).toEqual({
      ok: true,
      abc: "C D E F |\nw: do re mi fa",
      repaired: false,
      issues: [],
    });
  });

  it("fills a short measure with a rest to match its duration", () => {
    const result = validateAndRepairAbc("C D E |\nw: do re mi", commonTime);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.abc).toContain("C D E z |");
    expect(getMeasureDurations(result.abc.split(/\r?\n/)[0] ?? "")).toEqual([4]);
    expect(result.repaired).toBe(true);
  });

  it("truncates the ending of an overfull measure", () => {
    const result = validateAndRepairAbc("C3 D2 |", commonTime);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.abc).toBe("C3 D |");
    expect(getMeasureDurations(result.abc)).toEqual([4]);
  });

  it("uses the supplied basic note length when calculating meter", () => {
    const result = validateAndRepairAbc("C4 |", {
      timeSignature: "4/4",
      noteLength: "1/8",
      measureCount: 1,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.abc).toBe("C4 z4 |");
    expect(getMeasureDurations(result.abc)).toEqual([8]);
  });

  it("repairs a part with fewer measures by adding full-measure rests", () => {
    const result = validateAndRepairAbc("C D E F |", {
      ...commonTime,
      measureCount: 2,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.abc).toBe("C D E F | z4 |");
    expect(getMeasureDurations(result.abc)).toEqual([4, 4]);
    expect(result.issues[0]).toContain("Measure count");
  });

  it("reports unrepairable ABC syntax for the API retry path", () => {
    expect(validateAndRepairAbc("C & D |", commonTime)).toEqual({
      ok: false,
      errors: ["Unexpected ABC syntax at character 3."],
    });
  });
});
