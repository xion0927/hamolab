import { describe, expect, it } from "vitest";
import { findRangeViolations, parseAbcNotes, type MemberRange } from "../vocalRange";

describe("findRangeViolations", () => {
  it("reports notes above and below each voice's comfortable range", () => {
    const abc = `X:1
K:C
V:top name="Top"
a |
V:bass name="Bass"
D, |`;
    const ranges: Record<string, MemberRange> = {
      top: { memberName: "Aki", minMidi: 55, maxMidi: 79 },
      bass: { memberName: "Ren", minMidi: 52, maxMidi: 72 },
    };

    expect(findRangeViolations(abc, ranges)).toMatchObject([
      { voiceId: "top", measure: 1, pitchName: "A5", boundary: "upper", exceedBy: 2 },
      { voiceId: "bass", measure: 1, pitchName: "D3", boundary: "lower", exceedBy: 2 },
    ]);
  });

  it("accepts notes exactly at the lower and upper boundaries", () => {
    const abc = `X:1
K:C
V:top name="Top"
G, g |`;
    const ranges = {
      top: { memberName: "", minMidi: 55, maxMidi: 79 },
    };

    expect(parseAbcNotes(abc).map((note) => note.midi)).toEqual([55, 79]);
    expect(findRangeViolations(abc, ranges)).toEqual([]);
  });

  it("does not treat quoted chord labels as melody notes", () => {
    const abc = `X:1
K:C
V:top name="Top"
"C" C E G |`;

    expect(parseAbcNotes(abc).map((note) => note.pitchName)).toEqual(["C4", "E4", "G4"]);
  });

  it("does not parse lyric syllables as notes or range violations", () => {
    const abc = `X:1
K:C
V:top name="Top"
C D E F | c |
w: ah ah ah ah ah`;

    expect(parseAbcNotes(abc).map((note) => note.pitchName)).toEqual([
      "C4", "D4", "E4", "F4", "C5",
    ]);
  });
});
