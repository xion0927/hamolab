import { describe, expect, it } from "vitest";
import { analyzeLeadMelody } from "../melodyAnalyzer";

describe("analyzeLeadMelody", () => {
  it("extracts strong beats and pitch classes by measure", () => {
    const summary = analyzeLeadMelody("C E G E | F A c A |", "C");

    expect(summary).toEqual([
      {
        measure: 1,
        strongBeatNotes: ["C", "G"],
        pitchClasses: ["C", "E", "G"],
      },
      {
        measure: 2,
        strongBeatNotes: ["F", "C"],
        pitchClasses: ["F", "A", "C"],
      },
    ]);
  });
});
