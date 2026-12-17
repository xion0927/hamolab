import { describe, expect, it } from "vitest";
import { generatedArrangementSchema, getMeasureDurations } from "../sections";
import { findRangeViolations, parseAbcNotes, type MemberRange } from "../vocalRange";
import {
  midiToAbc,
  parseChordSymbol,
  renderPartToAbc,
  voiceChordProgression,
  type VoicingPartName,
} from "../voicingEngine";

describe("parseChordSymbol", () => {
  it.each([
    ["C", 0, [0, 4, 7], 0],
    ["Am7", 9, [9, 0, 4, 7], 9],
    ["G7", 7, [7, 11, 2, 5], 7],
    ["Fmaj7", 5, [5, 9, 0, 4], 5],
    ["G/B", 7, [7, 11, 2], 11],
  ])("expands %s into pitch classes", (symbol, rootPitchClass, tones, bassPitchClass) => {
    expect(parseChordSymbol(symbol)).toEqual({
      rootPitchClass,
      pitchClasses: tones,
      bassPitchClass,
    });
  });

  it("falls back to a safe major triad for an unknown quality", () => {
    expect(parseChordSymbol("Dmystery")).toEqual({
      rootPitchClass: 2,
      pitchClasses: [2, 6, 9],
      bassPitchClass: 2,
    });
  });

  it("supports major-seventh aliases and common altered triads", () => {
    expect(parseChordSymbol("FM7").pitchClasses).toEqual([5, 9, 0, 4]);
    expect(parseChordSymbol("Dsus4").pitchClasses).toEqual([2, 7, 9]);
    expect(parseChordSymbol("Bdim").pitchClasses).toEqual([11, 2, 5]);
    expect(parseChordSymbol("Caug").pitchClasses).toEqual([0, 4, 8]);
    expect(parseChordSymbol("Cadd9").pitchClasses).toEqual([0, 2, 4, 7]);
  });
});

describe("voiceChordProgression", () => {
  const ranges: Record<VoicingPartName, MemberRange> = {
    Top: { memberName: "", minMidi: 55, maxMidi: 79 },
    "2nd": { memberName: "", minMidi: 52, maxMidi: 76 },
    "3rd": { memberName: "", minMidi: 48, maxMidi: 72 },
    Bass: { memberName: "", minMidi: 40, maxMidi: 60 },
  };
  const progression = [
    { chord: "F", rhythmPreset: "whole" as const, syllables: ["oo"], bassSyllables: ["bom"] },
    { chord: "G", rhythmPreset: "whole" as const, syllables: ["oo"], bassSyllables: ["bom"] },
    { chord: "Em", rhythmPreset: "whole" as const, syllables: ["oo"], bassSyllables: ["bom"] },
    { chord: "Am", rhythmPreset: "whole" as const, syllables: ["oo"], bassSyllables: ["bom"] },
  ];

  it("keeps all voices in range, ordered, and away from lead semitone clashes", () => {
    const result = voiceChordProgression({
      measures: progression,
      parts: Object.entries(ranges).map(([name, range]) => ({
        name: name as VoicingPartName,
        minMidi: range.minMidi,
        maxMidi: range.maxMidi,
      })),
      leadAbc: "C8 | D8 | E8 | A8 |",
      keySignature: "C",
      timeSignature: "4/4",
      noteLength: "1/8",
      mode: "pad",
    });
    const score = [
      "X:1", "M:4/4", "L:1/8", "K:C",
      ...result.parts.flatMap((part) => [
        `V:${part.name.toLowerCase()} name="${part.name}"`,
        part.abc,
      ]),
    ].join("\n");
    const violations = findRangeViolations(score, ranges);

    expect(violations).toEqual([]);
    const notes = parseAbcNotes(score);
    for (let measure = 1; measure <= 4; measure += 1) {
      const byName = Object.fromEntries(
        notes.filter((note) => note.measure === measure)
          .map((note) => [note.voiceName, note.midi]),
      );
      const bass = byName.Bass ?? -1;
      const third = byName["3rd"] ?? -1;
      const second = byName["2nd"] ?? -1;
      const top = byName.Top ?? -1;
      expect(bass).toBeLessThan(third);
      expect(third).toBeLessThan(second);
      expect(second).toBeLessThan(top);
      const leadMidi = [60, 62, 64, 69][measure - 1] ?? 60;
      for (const [lower, upper] of [
        [bass, third],
        [third, second],
        [second, top],
      ] as const) {
        const distance = Math.abs(upper - lower);
        expect(distance === 1 || distance === 13).toBe(false);
      }
      for (const name of ["Top", "2nd", "3rd", "Bass"] as const) {
        const distance = Math.abs((byName[name] ?? -100) - leadMidi);
        expect(distance === 1 || distance === 13).toBe(false);
      }
    }
  });

  it("renders each bar to exactly the Lead duration in 4/4 with L:1/8", () => {
    const result = voiceChordProgression({
      measures: progression,
      parts: Object.entries(ranges).map(([name, range]) => ({
        name: name as VoicingPartName,
        minMidi: range.minMidi,
        maxMidi: range.maxMidi,
      })),
      leadAbc: "C8 | D8 | E8 | A8 |",
      keySignature: "C",
      timeSignature: "4/4",
      noteLength: "1/8",
      mode: "pad",
    });
    expect(generatedArrangementSchema.safeParse(result).success).toBe(true);

    for (const part of result.parts) {
      const music = part.abc.split(/\r?\n/).filter((line) => !line.startsWith("w:")).join(" ");
      expect(getMeasureDurations(music)).toEqual([8, 8, 8, 8]);
    }
  });

  it("clamps only an impossible chord tone into a one-semitone member range", () => {
    const result = voiceChordProgression({
      measures: [{
        chord: "C",
        rhythmPreset: "whole",
        syllables: ["oo"],
        bassSyllables: ["bom"],
      }],
      parts: [{ name: "Top", minMidi: 61, maxMidi: 61 }],
      leadAbc: "C8 |",
      keySignature: "C",
      timeSignature: "4/4",
      noteLength: "1/8",
      mode: "pad",
    });
    const topAbc = `K:C\nV:top name="Top"\n${result.parts.find((part) => part.name === "Top")?.abc ?? ""}`;

    expect(parseAbcNotes(topAbc).map((note) => note.midi)).toEqual([61]);
  });

  it("uses a complete, non-duplicated close upper voicing for a seventh chord", () => {
    const result = voiceChordProgression({
      measures: [{
        chord: "G7",
        rhythmPreset: "whole",
        syllables: ["oo"],
        bassSyllables: ["bom"],
      }],
      parts: Object.entries(ranges).map(([name, range]) => ({
        name: name as VoicingPartName,
        minMidi: range.minMidi,
        maxMidi: range.maxMidi,
      })),
      leadAbc: "D8 |",
      keySignature: "G",
      timeSignature: "4/4",
      noteLength: "1/8",
      mode: "pad",
    });
    const notes = parseAbcNotes([
      "K:G",
      ...result.parts.flatMap((part) => [
        `V:${part.name.toLowerCase()} name="${part.name}"`,
        part.abc,
      ]),
    ].join("\n"));
    const upper = ["3rd", "2nd", "Top"].map((name) =>
      notes.find((note) => note.voiceName === name)?.midi ?? -1,
    );
    const classes = upper.map((midi) => midi % 12);

    expect(new Set(classes).size).toBe(3);
    expect(classes).toContain(11);
    expect(classes).toContain(5);
    expect(Math.abs(upper[2]! - upper[0]!)).toBeLessThanOrEqual(12);
    expect(upper[1]! - upper[0]! >= 3 && upper[1]! - upper[0]! <= 5).toBe(true);
    expect(upper[2]! - upper[1]! >= 3 && upper[2]! - upper[1]! <= 5).toBe(true);
  });

  it("generates homophonic parts that copy Lead note and rest rhythms", () => {
    const result = voiceChordProgression({
      measures: [{
        chord: "C",
        rhythmPreset: "whole",
        syllables: ["doo", "la"],
        bassSyllables: ["bom", "dm"],
      }],
      parts: Object.entries(ranges).map(([name, range]) => ({
        name: name as VoicingPartName,
        minMidi: range.minMidi,
        maxMidi: range.maxMidi,
      })),
      leadAbc: "C2 D2 z4 |",
      keySignature: "C",
      timeSignature: "4/4",
      noteLength: "1/8",
      mode: "homophonic",
    });

    for (const part of result.parts) {
      const music = part.abc.split(/\r?\n/).filter((line) => !line.startsWith("w:")).join(" ");
      expect(getMeasureDurations(music)).toEqual([8]);
      expect(part.abc).toContain("|");
      expect(part.abc).toMatch(/^.*\nw:/);
    }
  });
});

describe("midiToAbc", () => {
  it.each([
    [36, "C,,"],
    [48, "C,"],
    [60, "C"],
    [72, "c"],
  ])("converts MIDI %i to %s", (midi, abc) => {
    expect(midiToAbc(midi)).toBe(abc);
  });

  it("omits key-signature accidentals but emits naturals when required", () => {
    expect(midiToAbc(66, "G")).toBe("F");
    expect(midiToAbc(65, "G")).toBe("=F");
    expect(midiToAbc(66, "C")).toBe("^F");
  });

  it("tracks accidentals within a measure after a natural sign", () => {
    expect(renderPartToAbc("Top", [{
      primary: 66,
      secondary: 65,
      duration: 8,
      blueprint: {
        chord: "G",
        secondaryChord: "F",
        rhythmPreset: "whole",
        syllables: ["oo", "ah"],
        bassSyllables: [],
      },
    }], { keySignature: "G", mode: "pad" })).toContain("F4 =F4 |");
  });

  it("uses key signatures correctly for G and F major", () => {
    expect(midiToAbc(66, "G")).toBe("F");
    expect(midiToAbc(65, "G")).toBe("=F");
    expect(midiToAbc(70, "F")).toBe("B");
    expect(midiToAbc(71, "F")).toBe("=B");
  });

  it("renders Gemini's rest syllable as an equal-duration ABC rest", () => {
    expect(renderPartToAbc("Top", [{
      primary: 60,
      duration: 8,
      blueprint: {
        chord: "C",
        rhythmPreset: "whole",
        syllables: ["*"],
        bassSyllables: ["bom"],
      },
    }], { keySignature: "C", mode: "pad" })).toBe("z8 |\nw: *");
  });
});
