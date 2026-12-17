import { getMeasureDurations, splitMeasureText } from "./sections";
import {
  getDefaultMemberRange,
  parseAbcNotes,
  standardMemberRanges,
  type MemberRange,
} from "./vocalRange";

export type VoicingPartName = "Top" | "2nd" | "3rd" | "Bass";
export type RhythmPreset = "whole" | "half_split" | "syncopated" | "backbeat" | "breath_end";

export interface ParsedChord {
  rootPitchClass: number;
  pitchClasses: number[];
  bassPitchClass: number;
}

export interface ArrangementBlueprintMeasure {
  chord: string;
  secondaryChord?: string;
  rhythmPreset: RhythmPreset;
  syllables: string[];
  bassSyllables: string[];
}

export interface VoiceChordProgressionOptions {
  measures: readonly ArrangementBlueprintMeasure[];
  parts: readonly {
    name: VoicingPartName;
    minMidi: number;
    maxMidi: number;
  }[];
  leadAbc: string;
  keySignature: string;
  timeSignature: string;
  noteLength: string;
  mode: "pad" | "rhythmic" | "homophonic";
}

export interface RenderedArrangement {
  chords: Array<{ measure: number; chord: string; secondaryChord?: string }>;
  parts: Array<{ name: VoicingPartName; abc: string }>;
}

const pitchClasses: Readonly<Record<string, number>> = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, Fb: 4,
  "E#": 5, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8,
  A: 9, "A#": 10, Bb: 10, B: 11, Cb: 11,
};

const chordIntervals: {
  major: number[];
  minor: number[];
  seventh: number[];
  majorSeventh: number[];
  minorSeventh: number[];
  minorMajorSeventh: number[];
  diminished: number[];
  halfDiminished: number[];
  augmented: number[];
  suspended: number[];
  suspendedSecond: number[];
  addNine: number[];
  sixth: number[];
} = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  seventh: [0, 4, 7, 10],
  majorSeventh: [0, 4, 7, 11],
  minorSeventh: [0, 3, 7, 10],
  minorMajorSeventh: [0, 3, 7, 11],
  diminished: [0, 3, 6],
  halfDiminished: [0, 3, 6, 10],
  augmented: [0, 4, 8],
  suspended: [0, 5, 7],
  suspendedSecond: [0, 2, 7],
  addNine: [0, 2, 4, 7],
  sixth: [0, 4, 7, 9],
};

function normalizedPitchClass(note: string): number | undefined {
  const found = pitchClasses[note];
  return found;
}

export function pitchNameToMidi(note: string): number | undefined {
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(note.trim());
  if (!match?.[1] || !match[3]) return undefined;
  const pitchClass = normalizedPitchClass(`${match[1]}${match[2] ?? ""}`);
  if (pitchClass === undefined) return undefined;
  const octave = Number(match[3]) - (match[1] === "C" && match[2] === "b" ? 1 : 0);
  return 12 * (octave + 1) + pitchClass;
}

export function parseChordSymbol(symbol: string): ParsedChord {
  const cleaned = symbol.trim().replace(/\s+/g, "");
  const match = /^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/.exec(cleaned);
  const rootPitchClass = normalizedPitchClass(match?.[1] ?? "") ?? 0;
  const rawQuality = match?.[2] ?? "";
  const quality = rawQuality.toLowerCase();
  let intervals = chordIntervals.major ?? [0, 4, 7];

  if (/^(?:mmaj7|minmaj7|m\(maj7\))$/.test(quality)) intervals = chordIntervals.minorMajorSeventh;
  else if (/^(?:m7b5|ø|ø7)$/.test(quality)) intervals = chordIntervals.halfDiminished;
  else if (/^(?:maj7|m7|7|m|min|min7|minor|minor7)$/.test(quality)) {
    if (quality === "maj7" || rawQuality === "M7") intervals = chordIntervals.majorSeventh;
    else if (quality === "m7" || quality === "min7" || quality === "minor7") intervals = chordIntervals.minorSeventh;
    else if (quality === "m" || quality === "min" || quality === "minor") {
      intervals = rawQuality === "M" ? chordIntervals.major : chordIntervals.minor;
    }
    else intervals = chordIntervals.seventh;
  } else if (/^(?:dim7|°7)$/.test(quality)) intervals = [0, 3, 6, 9];
  else if (/^(?:dim|°)$/.test(quality)) intervals = chordIntervals.diminished;
  else if (/^(?:aug|\+)$/.test(quality)) intervals = chordIntervals.augmented;
  else if (/^(?:sus4|sus)$/.test(quality)) intervals = chordIntervals.suspended;
  else if (/^sus2$/.test(quality)) intervals = chordIntervals.suspendedSecond;
  else if (/^(?:add9|add2)$/.test(quality)) intervals = chordIntervals.addNine;
  else if (/^(?:6|maj6)$/.test(quality)) intervals = chordIntervals.sixth;
  else if (/^(?:m6|min6)$/.test(quality)) intervals = [0, 3, 7, 9];
  else if (rawQuality === "M" || quality === "maj" || quality === "major" || quality === "") {
    intervals = chordIntervals.major;
  }

  const bassPitchClass = normalizedPitchClass(match?.[3] ?? "") ?? rootPitchClass;
  return {
    rootPitchClass,
    pitchClasses: [...new Set(intervals.map((interval) => (rootPitchClass + interval) % 12))],
    bassPitchClass,
  };
}

function chordToneMidi(
  chord: ParsedChord,
  range: MemberRange,
  bass: boolean,
): number[] {
  const classes = bass ? [chord.bassPitchClass] : chord.pitchClasses;
  const candidates: number[] = [];
  for (let midi = range.minMidi; midi <= range.maxMidi; midi += 1) {
    if (classes.includes(midi % 12)) candidates.push(midi);
  }
  if (candidates.length > 0) return candidates;

  const nearestChordTone = Array.from({ length: 12 }, (_, pitchClass) => pitchClass)
    .filter((pitchClass) => chord.pitchClasses.includes(pitchClass))
    .flatMap((pitchClass) => {
      const closest = Math.round((range.minMidi - pitchClass) / 12) * 12 + pitchClass;
      return [closest - 12, closest, closest + 12];
    })
    .sort((left, right) =>
      Math.min(Math.abs(left - range.minMidi), Math.abs(left - range.maxMidi))
      - Math.min(Math.abs(right - range.minMidi), Math.abs(right - range.maxMidi)),
    )[0];
  const clamped = Math.max(range.minMidi, Math.min(range.maxMidi, nearestChordTone ?? range.minMidi));
  return [clamped];
}

function chooseVoicing(
  chords: readonly ParsedChord[],
  ranges: Readonly<Record<VoicingPartName, MemberRange>>,
  previous: Readonly<Partial<Record<VoicingPartName, number>>>,
  leadNotes: readonly number[],
): Record<VoicingPartName, number> {
  const order: readonly VoicingPartName[] = ["Bass", "3rd", "2nd", "Top"];
  const primaryChord = chords[0] ?? parseChordSymbol("C");
  const bassCandidates = chordToneMidi(primaryChord, ranges.Bass, true);
  const candidates = {
    Bass: bassCandidates,
    "3rd": chordToneMidi(primaryChord, ranges["3rd"], false),
    "2nd": chordToneMidi(primaryChord, ranges["2nd"], false),
    Top: chordToneMidi(primaryChord, ranges.Top, false),
  } satisfies Record<VoicingPartName, number[]>;

  let best: Record<VoicingPartName, number> | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const bass of candidates.Bass) {
    for (const third of candidates["3rd"]) {
      for (const second of candidates["2nd"]) {
        for (const top of candidates.Top) {
          const selection = { Bass: bass, "3rd": third, "2nd": second, Top: top };
          let score = 0;
          const ordered = bass < third && third < second && second < top;
          if (!ordered) continue;

          const upperNotes = [third, second, top];
          const upperClasses = upperNotes.map((midi) => midi % 12);
          if (new Set(upperClasses).size !== 3) continue;

          const rootPitchClass = primaryChord.rootPitchClass;
          const majorThird = (rootPitchClass + 4) % 12;
          const minorThird = (rootPitchClass + 3) % 12;
          const chordThird = primaryChord.pitchClasses.includes(majorThird)
            ? majorThird
            : minorThird;
          if (!upperClasses.includes(chordThird)) score += 300_000;
          else score -= 18_000;

          const seventh = (rootPitchClass + 10) % 12;
          const majorSeventh = (rootPitchClass + 11) % 12;
          const hasSeventh = primaryChord.pitchClasses.includes(seventh)
            || primaryChord.pitchClasses.includes(majorSeventh);
          if (hasSeventh) {
            const seventhClass = primaryChord.pitchClasses.includes(seventh) ? seventh : majorSeventh;
            if (upperClasses.includes(chordThird) && upperClasses.includes(seventhClass)) score -= 25_000;
            else score += 80_000;
          }

          const intervals = [third - bass, second - third, top - second];
          const thirdToSecond = intervals[1] ?? 99;
          const secondToTop = intervals[2] ?? 99;
          const closeThirdSecond = thirdToSecond >= 3 && thirdToSecond <= 5;
          const closeTopThird = secondToTop >= 3 && secondToTop <= 5;
          if (closeThirdSecond) score -= 5_000;
          if (closeTopThird) score -= 5_000;
          if (top - third <= 12) score -= 8_000;
          else score += (top - third - 12) * 500;

          if (third - bass < 7 && third <= 53) score += 35_000;

          for (const midi of [third, second, top]) {
            const distanceToLead = leadNotes.map((lead) => Math.abs(midi - lead));
            if (distanceToLead.some((distance) => distance === 1 || distance === 13)) score += 120_000;
            if (
              (midi === top || midi === second)
              && distanceToLead.some((distance) => distance === 2)
            ) score += 12_000;
          }

          for (const name of ["3rd", "2nd", "Top"] as const) {
            const midi = selection[name];
            const prior = previous[name];
            if (prior !== undefined) {
              const distance = Math.abs(midi - prior);
              score += distance;
              if (distance > 7) score += (distance - 7) * 20;
            }
          }

          const priorBass = previous.Bass;
          if (priorBass !== undefined) {
            const distance = Math.abs(bass - priorBass);
            score += distance;
            if (distance > 7) score += (distance - 7) * 20;
          }

          if (previous["3rd"] !== undefined && previous["2nd"] !== undefined && previous.Top !== undefined) {
            for (const [voice, current] of [
              ["3rd", third],
              ["2nd", second],
              ["Top", top],
            ] as const) {
              const prior = previous[voice];
              if (prior === undefined) continue;
              const priorOther = voice === "3rd"
                ? previous["2nd"]
                : voice === "2nd"
                  ? previous.Top
                  : previous["3rd"];
              if (priorOther !== undefined) {
                const priorInterval = (prior - priorOther + 12) % 12;
                const currentOther = voice === "3rd"
                  ? second
                  : voice === "2nd"
                    ? top
                    : third;
                const currentInterval = (current - currentOther + 12) % 12;
                void priorInterval;
                if ((currentInterval === 0 || currentInterval === 7)
                  && ((prior < current && priorOther < currentOther) || (prior > current && priorOther > currentOther))) {
                  score += 18_000;
                }
              }
            }
          }

          const noDuplicate = new Set([bass, third, second, top]).size === 4;
          if (!noDuplicate) score += 40_000;
          if (score < bestScore) {
            bestScore = score;
            best = selection;
          }
        }
      }
    }
  }

  if (best) return best;
  return Object.fromEntries(order.map((name) => [
    name,
    Math.max(ranges[name].minMidi, Math.min(ranges[name].maxMidi, 60)),
  ])) as Record<VoicingPartName, number>;
}

interface RhythmSlot {
  proportion: number;
  rest: boolean;
}

function rhythmSlots(preset: RhythmPreset, hasSecondary: boolean): RhythmSlot[] {
  if (hasSecondary) return [{ proportion: 0.5, rest: false }, { proportion: 0.5, rest: false }];
  switch (preset) {
    case "half_split":
      return [{ proportion: 0.5, rest: false }, { proportion: 0.5, rest: false }];
    case "syncopated":
      return [
        { proportion: 0.375, rest: false },
        { proportion: 0.125, rest: false },
        { proportion: 0.25, rest: false },
        { proportion: 0.25, rest: false },
      ];
    case "backbeat":
      return [
        { proportion: 0.25, rest: false },
        { proportion: 0.5, rest: false },
        { proportion: 0.25, rest: false },
      ];
    case "breath_end":
      return [{ proportion: 0.75, rest: false }, { proportion: 0.25, rest: true }];
    case "whole":
    default:
      return [{ proportion: 1, rest: false }];
  }
}

function durationSuffix(duration: number): string {
  if (Math.abs(duration - 1) < 1e-8) return "";
  for (let denominator = 1; denominator <= 4096; denominator *= 2) {
    const numerator = Math.round(duration * denominator);
    if (numerator > 0 && Math.abs(numerator / denominator - duration) < 1e-8) {
      return denominator === 1 ? String(numerator) : numerator === 1 ? `/${denominator}` : `${numerator}/${denominator}`;
    }
  }
  throw new Error(`Cannot represent ABC note duration: ${duration}`);
}

const majorFifths: Readonly<Record<string, number>> = {
  Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1, C: 0,
  G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7,
};
const sharpOrder = ["F", "C", "G", "D", "A", "E", "B"];
const flatOrder = ["B", "E", "A", "D", "G", "C", "F"];

function keyAlterations(key: string): Readonly<Record<string, number>> {
  const normalized = key.trim().replace(/m$/, "");
  const isMinor = key.trim().endsWith("m");
  const minorKeyToRelativeMajor: Readonly<Record<string, string>> = {
    Am: "C", Em: "G", Bm: "D", "F#m": "A", "C#m": "E", "G#m": "B",
    "D#m": "F#", "A#m": "C#", Dm: "F", Gm: "Bb", Cm: "Eb", Fm: "Ab", Bbm: "Db", Ebm: "Gb", Abm: "Cb",
  };
  const fifths = isMinor
    ? majorFifths[minorKeyToRelativeMajor[key.trim()] ?? normalized]
    : majorFifths[normalized];
  const result: Record<string, number> = {};
  if (fifths === undefined) return result;
  if (fifths > 0) sharpOrder.slice(0, fifths).forEach((letter) => { result[letter] = 1; });
  if (fifths < 0) flatOrder.slice(0, -fifths).forEach((letter) => { result[letter] = -1; });
  return result;
}

function noteSpelling(
  midi: number,
  key: string,
  accidentalState?: Map<string, number>,
): string {
  const flatKey = /^(?:F|Bb|Eb|Ab|Db|Gb|Cb|Dm|Gm|Cm|Fm|Bbm|Ebm|Abm)$/.test(key.trim());
  const names = flatKey
    ? ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
    : ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const name = names[((midi % 12) + 12) % 12] ?? "C";
  const letter = name[0] ?? "C";
  const accidental = name.slice(1);
  const octave = Math.floor(midi / 12) - 1;
  const accidentalKey = `${letter}${octave}`;
  const currentAlter = accidentalState?.get(accidentalKey) ?? keyAlterations(key)[letter] ?? 0;
  const desiredAlter = accidental === "#" ? 1 : accidental === "b" ? -1 : 0;
  const difference = desiredAlter - currentAlter;
  const accidentalToken = difference === 0 ? ""
    : desiredAlter === 0 ? "="
      : desiredAlter === 1 ? (currentAlter === -1 ? "^^" : "^")
        : desiredAlter === -1 ? (currentAlter === 1 ? "__" : "_")
          : desiredAlter > 0 ? "^^" : "__";
  accidentalState?.set(accidentalKey, desiredAlter);
  const base = octave >= 5 ? letter.toLowerCase() : letter;
  const marks = octave >= 5 ? "'".repeat(octave - 5) : ",".repeat(Math.max(0, 4 - octave));
  return `${accidentalToken}${base}${marks}`;
}

export function midiToAbc(midi: number, keySignature = "C"): string {
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) {
    throw new Error(`MIDI note is outside the supported range: ${midi}`);
  }
  return noteSpelling(midi, keySignature);
}

function defaultSyllable(mode: VoiceChordProgressionOptions["mode"], part: VoicingPartName, index: number): string {
  if (part === "Bass") return mode === "rhythmic" ? (index % 2 === 0 ? "bom" : "dm") : "oo";
  if (mode === "rhythmic") return ["du", "ba", "du", "ba"][index % 4] ?? "du";
  if (mode === "pad") return index % 2 === 0 ? "oo" : "ah";
  return ["ah", "oh", "ah", "oh"][index % 4] ?? "ah";
}

function safeSyllable(syllable: string | undefined, fallback: string): string {
  if (!syllable || syllable === "*") return fallback;
  return /^[A-Za-z][A-Za-z'-]{0,15}$/.test(syllable) ? syllable : fallback;
}

export function renderPartToAbc(
  name: VoicingPartName,
  notesByMeasure: readonly {
    primary: number;
    secondary?: number;
    duration: number;
    blueprint: ArrangementBlueprintMeasure;
  }[],
  options: Pick<VoiceChordProgressionOptions, "keySignature" | "mode">,
): string {
  const measures: string[] = [];
  const lyrics: string[] = [];
  for (const item of notesByMeasure) {
    const slots = rhythmSlots(item.blueprint.rhythmPreset, item.secondary !== undefined);
    const accidentalState = new Map<string, number>();
    const tokens: string[] = [];
    const lyricTokens: string[] = [];
    slots.forEach((slot, index) => {
      const duration = item.duration * slot.proportion;
      const suffix = durationSuffix(duration);
      const syllables = name === "Bass" ? item.blueprint.bassSyllables : item.blueprint.syllables;
      if (slot.rest || syllables[index] === "*") {
        tokens.push(`z${suffix}`);
        lyricTokens.push("*");
        return;
      }
      const midi = item.secondary !== undefined && index > 0 ? item.secondary : item.primary;
      tokens.push(`${noteSpelling(midi, options.keySignature, accidentalState)}${suffix}`);
      lyricTokens.push(safeSyllable(syllables[index], defaultSyllable(options.mode, name, index)));
    });
    measures.push(`${tokens.join(" ")} |`);
    lyrics.push(...lyricTokens);
  }
  return `${measures.join(" ")}\nw: ${lyrics.join(" ")}`;
}

function leadMeasureEvents(measureText: string): Array<{ isRest: boolean; duration: number }> {
  const source = measureText
    .replace(/"[^"]*"/g, "")
    .replace(/![^!]*!/g, "")
    .replace(/\+[^+]*\+/g, "")
    .replace(/\|+/g, "");
  const events: Array<{ isRest: boolean; duration: number }> = [];
  const pattern = /(?:\[[^\]]+\])(?:\d+\/\d+|\d+|\/+\d*)?|(?:\^{1,2}|_{1,2}|=)?[A-Ga-gzZxX][,']*(?:\d+\/\d+|\d+|\/+\d*)?/g;
  for (const match of source.matchAll(pattern)) {
    const token = match[0];
    const pitch = /(?:\^{1,2}|_{1,2}|=)?[A-Ga-gzZxX][,']*/.exec(token);
    const suffix = pitch ? token.slice(pitch[0].length) : token.slice(token.indexOf("]") + 1);
    const parseDuration = (value: string): number => {
      if (!value) return 1;
      const matchDuration = /^(\d+)?(\/+)?(\d+)?$/.exec(value);
      if (!matchDuration) return 1;
      const numerator = Number(matchDuration[1] ?? 1);
      const slashCount = matchDuration[2]?.length ?? 0;
      const denominator = matchDuration[3]
        ? Number(matchDuration[3])
        : slashCount > 0
          ? 2 ** slashCount
          : 1;
      return numerator / denominator;
    };
    const pitchLetter = pitch?.[0] ?? "";
    events.push({
      isRest: /^[zZxX]/.test(pitchLetter.replace(/^[^A-Za-z]*/, "")),
      duration: parseDuration(suffix),
    });
  }
  return events;
}

function nearestChordTone(
  target: number,
  chord: ParsedChord,
  range: MemberRange,
  preferredBelow = false,
): number {
  const candidates: number[] = [];
  for (let midi = range.minMidi; midi <= range.maxMidi; midi += 1) {
    if (chord.pitchClasses.includes(midi % 12)) candidates.push(midi);
  }
  if (candidates.length === 0) return Math.max(range.minMidi, Math.min(range.maxMidi, target));
  candidates.sort((left, right) => {
    const leftBelow = left <= target ? 0 : 1;
    const rightBelow = right <= target ? 0 : 1;
    if (preferredBelow && leftBelow !== rightBelow) return leftBelow - rightBelow;
    return Math.abs(left - target) - Math.abs(right - target);
  });
  return candidates[0] ?? Math.max(range.minMidi, Math.min(range.maxMidi, target));
}

function renderHomophonicPartToAbc(
  name: VoicingPartName,
  leadAbc: string,
  measures: readonly ArrangementBlueprintMeasure[],
  ranges: Readonly<Record<VoicingPartName, MemberRange>>,
  keySignature: string,
): string {
  const leadMeasureTexts = splitMeasureText(leadAbc);
  const leadMeasureNotes = new Map<number, number[]>();
  const parsedLeadNotes = parseAbcNotes(`K:${keySignature}\nV:lead name="Lead"\n${leadAbc}`);
  parsedLeadNotes.forEach((note) => {
    leadMeasureNotes.set(note.measure, [...(leadMeasureNotes.get(note.measure) ?? []), note.midi]);
  });
  const measuresOutput: string[] = [];
  const lyricOutput: string[] = [];

  for (const [measureIndex, measureText] of leadMeasureTexts.entries()) {
    const measureNumber = measureIndex + 1;
    const blueprint = measures[measureIndex] ?? {
      chord: "C",
      rhythmPreset: "whole" as const,
      syllables: [],
      bassSyllables: [],
    };
    const chord = parseChordSymbol(blueprint.secondaryChord ?? blueprint.chord);
    const events = leadMeasureEvents(measureText);
    const accidentalState = new Map<string, number>();
    const noteQueue = [...(leadMeasureNotes.get(measureNumber) ?? [])];
    let noteQueueIndex = 0;
    const tokens: string[] = [];
    const syllables = name === "Bass" ? blueprint.bassSyllables : blueprint.syllables;
    let syllableIndex = 0;
    for (const event of events) {
      const suffix = durationSuffix(event.duration);
      if (event.isRest) {
        tokens.push(`z${suffix}`);
        lyricOutput.push("*");
        continue;
      }
      const leadMidi = noteQueue[noteQueueIndex] ?? 60;
      noteQueueIndex += 1;
      const target = name === "Top"
        ? leadMidi + 4
        : name === "2nd"
          ? leadMidi - 3
          : name === "3rd"
            ? leadMidi - 6
            : chord.bassPitchClass;
      const candidate = name === "Bass"
        ? chordToneMidi(chord, ranges.Bass, true)[0] ?? ranges.Bass.minMidi
        : nearestChordTone(target, chord, ranges[name], name === "3rd");
      tokens.push(`${noteSpelling(candidate, keySignature, accidentalState)}${suffix}`);
      lyricOutput.push(safeSyllable(syllables[syllableIndex], defaultSyllable("homophonic", name, syllableIndex)));
      syllableIndex += 1;
    }
    measuresOutput.push(`${tokens.join(" ")} |`);
  }
  return `${measuresOutput.join(" ")}\nw: ${lyricOutput.join(" ")}`;
}

export function voiceChordProgression(options: VoiceChordProgressionOptions): RenderedArrangement {
  if (options.measures.length === 0) throw new Error("At least one arrangement measure is required.");
  const leadMeasures = getMeasureDurations(options.leadAbc);
  if (leadMeasures.length !== options.measures.length) {
    throw new Error("Blueprint measure count does not match the Lead.");
  }
  if (leadMeasures.some((duration) => !Number.isFinite(duration) || duration <= 0)) {
    throw new Error("Lead contains an invalid measure duration.");
  }

  const requestedRanges = new Map(options.parts.map((part) => [part.name, part]));
  const names: readonly VoicingPartName[] = ["Bass", "3rd", "2nd", "Top"];
  const ranges = Object.fromEntries(names.map((name) => {
    const supplied = requestedRanges.get(name);
    const fallback = standardMemberRanges[name] ?? getDefaultMemberRange(name);
    return [name, supplied
      ? { memberName: "", minMidi: supplied.minMidi, maxMidi: supplied.maxMidi }
      : fallback];
  })) as Record<VoicingPartName, MemberRange>;

  for (const name of names) {
    const range = ranges[name];
    if (!Number.isInteger(range.minMidi) || !Number.isInteger(range.maxMidi) || range.minMidi > range.maxMidi) {
      throw new Error(`Invalid vocal range for ${name}.`);
    }
  }

  const leadNotes = parseAbcNotes(`K:${options.keySignature}\n${options.leadAbc}`);
  const leadByMeasure = new Map<number, number[]>();
  leadNotes.forEach((note) => leadByMeasure.set(
    note.measure,
    [...(leadByMeasure.get(note.measure) ?? []), note.midi],
  ));
  const previous: Partial<Record<VoicingPartName, number>> = {};
  const chosen: Record<VoicingPartName, Array<{ primary: number; secondary?: number }>> = {
    Top: [], "2nd": [], "3rd": [], Bass: [],
  };
  for (const [index, blueprint] of options.measures.entries()) {
    const primaryChord = parseChordSymbol(blueprint.chord);
    const secondaryChord = blueprint.secondaryChord
      ? parseChordSymbol(blueprint.secondaryChord)
      : undefined;
    const melody = leadByMeasure.get(index + 1) ?? [];
    const primaryVoicing = chooseVoicing([primaryChord], ranges, previous, melody);
    const secondaryVoicing = secondaryChord
      ? chooseVoicing([secondaryChord], ranges, primaryVoicing, melody)
      : undefined;
    for (const name of names) {
      chosen[name].push({
        primary: primaryVoicing[name],
        ...(secondaryVoicing ? { secondary: secondaryVoicing[name] } : {}),
      });
      previous[name] = secondaryVoicing?.[name] ?? primaryVoicing[name];
    }
  }

  const partOutput = names.map((name) => ({
    name,
    abc: options.mode === "homophonic"
      ? renderHomophonicPartToAbc(
          name,
          options.leadAbc,
          options.measures,
          ranges,
          options.keySignature,
        )
      : renderPartToAbc(name, chosen[name].map((notes, index) => ({
          ...notes,
          duration: leadMeasures[index] ?? 0,
          blueprint: options.measures[index] ?? {
            chord: "C",
            rhythmPreset: "whole",
            syllables: [],
            bassSyllables: [],
          },
        })), options),
  }));
  return {
    chords: options.measures.map((measure, index) => ({
      measure: index + 1,
      chord: measure.chord,
      ...(measure.secondaryChord ? { secondaryChord: measure.secondaryChord } : {}),
    })),
    parts: partOutput,
  };
}
