import { describe, expect, it } from "vitest";
import {
  countAbcMeasures,
  getMeasureDurations,
  mergeArrangementIntoAbc,
  parseSections,
  writeSectionMarkers,
  generatedArrangementSchema,
  type ArrangementSection,
} from "../sections";

const multiSectionAbc = `X:1
T:Section test
M:4/4
L:1/4
K:C
% [section: Aメロ | mode: homophonic | bars: 1-1 | parts: Top]
% [section: サビ | mode: pad | bars: 2-2 | parts: Top]
V:lead name="Lead" clef=treble
C D E F | G A B c |
V:top name="Top" clef=treble
E F G A | C D E F |`;

describe("section parsing", () => {
  it("accepts the lyric rest marker used for generated ABC", () => {
    expect(generatedArrangementSchema.safeParse({
      chords: [],
      parts: [{ name: "Top", abc: "C D E F |\nw: do re * fa" }],
    }).success).toBe(true);
  });

  it("measures ABC note lengths and validates duration totals independently per bar", () => {
    expect(getMeasureDurations("C2 D2 | E/ F/ G/ A/ |")).toEqual([4, 2]);
    expect(getMeasureDurations("(3CDE |")).toEqual([2]);
  });

  it("infers ranges from section comments placed between Lead measures", () => {
    const abc = `X:1
M:4/4
K:C
V:lead name="Lead"
C D E F |
% [section: サビ | mode: pad]
G A B c |`;

    expect(parseSections(abc).map(({ name, startMeasure, endMeasure, mode }) => ({
      name, startMeasure, endMeasure, mode,
    }))).toEqual([
      { name: "Main", startMeasure: 1, endMeasure: 1, mode: "homophonic" },
      { name: "サビ", startMeasure: 2, endMeasure: 2, mode: "pad" },
    ]);
  });

  it("uses a single Main section for marker-free scores and round-trips section metadata", () => {
    const main = parseSections(`X:1
M:4/4
K:C
V:lead name="Lead"
C D E F | G A B c |`);

    expect(countAbcMeasures(multiSectionAbc)).toBe(2);
    expect(main).toEqual([{
      id: "section-1",
      name: "Main",
      startMeasure: 1,
      endMeasure: 2,
      mode: "homophonic",
      parts: ["Top", "2nd", "3rd", "Bass"],
    }]);

    const sections = parseSections(multiSectionAbc);
    expect(sections.map(({ name, startMeasure, endMeasure, mode, parts }) => ({
      name, startMeasure, endMeasure, mode, parts,
    }))).toEqual([
      { name: "Aメロ", startMeasure: 1, endMeasure: 1, mode: "homophonic", parts: ["Top"] },
      { name: "サビ", startMeasure: 2, endMeasure: 2, mode: "pad", parts: ["Top"] },
    ]);
    expect(parseSections(writeSectionMarkers(multiSectionAbc, sections))).toEqual(sections);
  });

  it("replaces only requested measures and leaves other parts and sections intact", () => {
    const section: ArrangementSection = {
      id: "section-2",
      name: "サビ",
      startMeasure: 2,
      endMeasure: 2,
      mode: "pad",
      parts: ["Top"],
    };
    const merged = mergeArrangementIntoAbc(multiSectionAbc, section, {
      chords: [{ measure: 1, chord: "G" }],
      parts: [{ name: "Top", abc: "D E F G |\nw: oo oo oo oo" }],
    });

    expect(merged).toContain('C D E F | "G" G A B c |');
    expect(merged).toContain("E F G A | D E F G |");
    expect(merged).not.toContain("C D E F | G A B c |\nV:top");
    expect(countAbcMeasures(merged)).toBe(2);
  });

  it("rejects generated measures whose duration differs from the Lead", () => {
    const section: ArrangementSection = {
      id: "section-1",
      name: "Aメロ",
      startMeasure: 1,
      endMeasure: 1,
      mode: "homophonic",
      parts: ["Top"],
    };

    expect(() => mergeArrangementIntoAbc(multiSectionAbc, section, {
      chords: [],
      parts: [{ name: "Top", abc: "C D E |" }],
    })).toThrow("measure durations do not match");
  });

  it("preserves lyrics outside the generated section", () => {
    const abc = multiSectionAbc.replace(
      "E F G A | C D E F |",
      "E F G A | C D E F |\nw: keep these syllables intact",
    );
    const merged = mergeArrangementIntoAbc(abc, {
      id: "section-2",
      name: "サビ",
      startMeasure: 2,
      endMeasure: 2,
      mode: "pad",
      parts: ["Top"],
    }, {
      chords: [],
      parts: [{ name: "Top", abc: "D E F G |\nw: new part syllables" }],
    });

    expect(merged).toContain("w: keep these syllables intact new part syllables");
  });

  it("trims excess generated lyric syllables to fit the selected section", () => {
    const merged = mergeArrangementIntoAbc(multiSectionAbc, {
      id: "section-1",
      name: "Aメロ",
      startMeasure: 1,
      endMeasure: 1,
      mode: "homophonic",
      parts: ["Top"],
    }, {
      chords: [],
      parts: [{ name: "Top", abc: "C D E F |\nw: do re mi fa extra syllables" }],
    });

    expect(merged).toContain("w: do re mi fa * * * *");
    expect(merged).not.toContain("extra");
    expect(countAbcMeasures(merged)).toBe(2);
  });
});
