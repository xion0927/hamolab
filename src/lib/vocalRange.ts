export interface MemberRange {
  memberName: string;
  minMidi: number;
  maxMidi: number;
}

export interface AbcVoice {
  id: string;
  name: string;
  index: number;
}

export interface AbcNote {
  voiceId: string;
  voiceName: string;
  voiceIndex: number;
  measure: number;
  noteIndex: number;
  midi: number;
  pitchName: string;
}

export interface RangeViolation extends AbcNote {
  boundary: "upper" | "lower";
  exceedBy: number;
  boundaryMidi: number;
}

export const standardMemberRanges: Readonly<Record<string, MemberRange>> = {
  Lead: { memberName: "", minMidi: 48, maxMidi: 77 },
  Top: { memberName: "", minMidi: 55, maxMidi: 79 },
  "2nd": { memberName: "", minMidi: 52, maxMidi: 76 },
  "3rd": { memberName: "", minMidi: 48, maxMidi: 72 },
  Bass: { memberName: "", minMidi: 40, maxMidi: 60 },
  VP: { memberName: "", minMidi: 36, maxMidi: 72 },
};

const naturalPitches: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const sharpOrder = ["F", "C", "G", "D", "A", "E", "B"];
const flatOrder = ["B", "E", "A", "D", "G", "C", "F"];
const majorFifths: Record<string, number> = {
  Cb: -7,
  Gb: -6,
  Db: -5,
  Ab: -4,
  Eb: -3,
  Bb: -2,
  F: -1,
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  "F#": 6,
  "C#": 7,
};
const minorFifths: Record<string, number> = {
  Ab: -7, Eb: -6, Bb: -5, F: -4, C: -3, G: -2, D: -1,
  A: 0, E: 1, B: 2, "F#": 3, "C#": 4, "G#": 5, "D#": 6, "A#": 7,
};

function keyAccidentals(key: string): Map<string, number> {
  const accidentalByLetter = new Map<string, number>();
  const isMinor = key.trim().endsWith("m");
  const normalized = key.trim().replace(/m$/, "");
  const fifths = isMinor ? minorFifths[normalized] : majorFifths[normalized];
  if (fifths === undefined) return accidentalByLetter;
  if (fifths > 0) {
    sharpOrder.slice(0, fifths).forEach((letter) => accidentalByLetter.set(letter, 1));
  } else {
    flatOrder.slice(0, Math.abs(fifths)).forEach((letter) => accidentalByLetter.set(letter, -1));
  }
  return accidentalByLetter;
}

function parseAccidental(value: string): number | undefined {
  if (value === "^") return 1;
  if (value === "_") return -1;
  if (value === "^^") return 2;
  if (value === "__") return -2;
  if (value === "=") return 0;
  return undefined;
}

export function midiToPitchName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function getDefaultMemberRange(voiceName: string, voiceId = ""): MemberRange {
  const identity = `${voiceName} ${voiceId}`.toLowerCase();
  let presetName: string | undefined;
  if (/\b(lead|melody)\b/.test(identity)) presetName = "Lead";
  else if (/\b(top|soprano)\b/.test(identity)) presetName = "Top";
  else if (/\b(2nd|second|alto)\b/.test(identity)) presetName = "2nd";
  else if (/\b(3rd|third|baritone)\b/.test(identity)) presetName = "3rd";
  else if (/\bbass\b/.test(identity)) presetName = "Bass";
  else if (/\b(vp|vocal percussion)\b/.test(identity)) presetName = "VP";
  const preset = presetName ? standardMemberRanges[presetName] : undefined;
  return preset ? { ...preset } : { memberName: "", minMidi: 48, maxMidi: 72 };
}

export function getAbcVoices(abc: string): AbcVoice[] {
  const voices: AbcVoice[] = [];
  const voiceIndexes = new Map<string, number>();
  const lines = abc.split(/\r?\n/);

  for (const line of lines) {
    const match = /^\s*V:([^\s]+)(.*)$/.exec(line);
    if (!match) continue;

    const id = match[1];
    if (!id) continue;
    const nameMatch = /\bname\s*=\s*"([^"]+)"/.exec(match[2] ?? "");
    const name = nameMatch?.[1] ?? id;
    const existingIndex = voiceIndexes.get(id);
    if (existingIndex !== undefined) {
      voices[existingIndex] = { id, name, index: existingIndex };
    } else {
      const index = voices.length;
      voiceIndexes.set(id, index);
      voices.push({ id, name, index });
    }
  }

  if (voices.length === 0) return [{ id: "1", name: "Lead", index: 0 }];
  return voices;
}

export function parseAbcNotes(abc: string): AbcNote[] {
  const voices = getAbcVoices(abc);
  const voiceById = new Map(voices.map((voice) => [voice.id, voice]));
  const notes: AbcNote[] = [];
  const voiceMeasureNoteIndexes = new Map<string, number>();
  const accidentalStates = new Map<string, Map<string, number>>();
  const measureByVoice = new Map(voices.map((voice) => [voice.id, 1]));
  let activeVoice = voices[0] ?? { id: "1", name: "Lead", index: 0 };
  let accidentalState = new Map<string, number>();
  let key = "C";
  let measure = measureByVoice.get(activeVoice.id) ?? 1;
  accidentalStates.set(activeVoice.id, accidentalState);

  const pushNote = (
    letterToken: string,
    accidentalToken: string,
    octaveMarks: string,
    noteIndex: number,
  ) => {
    const letter = letterToken.toUpperCase();
    const explicitAccidental = parseAccidental(accidentalToken);
    const octave = (letterToken === letter ? 4 : 5)
      + [...octaveMarks].filter((mark) => mark === "'").length
      - [...octaveMarks].filter((mark) => mark === ",").length;
    const accidentalKey = `${letter}${octave}`;
    const effectiveAccidental = explicitAccidental
      ?? accidentalState.get(accidentalKey)
      ?? keyAccidentals(key).get(letter)
      ?? 0;
    if (explicitAccidental !== undefined) accidentalState.set(accidentalKey, explicitAccidental);

    const midi = 12 * (octave + 1) + (naturalPitches[letter] ?? 0) + effectiveAccidental;
    notes.push({
      voiceId: activeVoice.id,
      voiceName: activeVoice.name,
      voiceIndex: activeVoice.index,
      measure,
      noteIndex,
      midi,
      pitchName: midiToPitchName(midi),
    });
  };

  for (const line of abc.split(/\r?\n/)) {
    const trimmed = line.trim();
    const voiceMatch = /^V:([^\s]+)/.exec(trimmed);
    if (voiceMatch?.[1]) {
      accidentalStates.set(activeVoice.id, accidentalState);
      activeVoice = voiceById.get(voiceMatch[1]) ?? activeVoice;
      accidentalState = accidentalStates.get(activeVoice.id) ?? new Map<string, number>();
      accidentalStates.set(activeVoice.id, accidentalState);
      measure = measureByVoice.get(activeVoice.id) ?? 1;
      continue;
    }
    const keyMatch = /^K:\s*([A-Ga-g](?:#|b)?m?|none)\b/i.exec(trimmed);
    if (keyMatch?.[1]) {
      key = keyMatch[1][0]?.toUpperCase() === keyMatch[1][0]
        ? keyMatch[1]
        : `${keyMatch[1][0]?.toUpperCase()}${keyMatch[1].slice(1)}`;
      accidentalStates.forEach((state) => state.clear());
      continue;
    }
    if (/^(?:X|T|C|M|L|Q|P|W|w|N|R|I|U|H|O|Z|%%):/.test(trimmed)) continue;

    const body = line.split("%", 1)[0] ?? "";
    let position = 0;
    let pendingAccidental = "";
    let pendingNoteIndex: number | undefined;
    let inChord = false;
    let inQuote = false;
    let chordNotes: Array<{ letter: string; accidental: string; octave: string }> = [];
    let inDecoration = false;

    while (position < body.length) {
      const character = body[position] ?? "";
      if (character === '"' && !inChord) {
        inQuote = !inQuote;
        position += 1;
        continue;
      }
      if (inQuote) {
        position += 1;
        continue;
      }
      if (character === "!" || character === "+") {
        inDecoration = !inDecoration;
        position += 1;
        continue;
      }
      if (inDecoration) {
        position += 1;
        continue;
      }
      if (character === "[") {
        if (body.slice(position, position + 2) === "[|") {
          measure += 1;
          measureByVoice.set(activeVoice.id, measure);
          accidentalState.clear();
          voiceMeasureNoteIndexes.set(activeVoice.id, 0);
          position += 2;
          continue;
        }
        const barNumber = /^\[(\d+)\]/.exec(body.slice(position));
        if (barNumber) {
          position += barNumber[0].length;
          continue;
        }
        inChord = true;
        chordNotes = [];
        pendingNoteIndex = undefined;
        position += 1;
        continue;
      }
      if (character === "]" && inChord) {
        const noteIndex = voiceMeasureNoteIndexes.get(activeVoice.id) ?? 0;
        chordNotes.forEach((note) => pushNote(note.letter, note.accidental, note.octave, noteIndex));
        voiceMeasureNoteIndexes.set(activeVoice.id, noteIndex + 1);
        inChord = false;
        pendingAccidental = "";
        pendingNoteIndex = noteIndex;
        position += 1;
        continue;
      }
      if (character === "|" || character === ":") {
        const barMatch = /^(?::\|:?|\|+:?|\|\])/.exec(body.slice(position));
        if (barMatch) {
          measure += 1;
          measureByVoice.set(activeVoice.id, measure);
          accidentalState.clear();
          voiceMeasureNoteIndexes.set(activeVoice.id, 0);
          pendingAccidental = "";
          pendingNoteIndex = undefined;
          position += barMatch[0].length;
          continue;
        }
      }
      if (character === "^" || character === "_") {
        const pair = body.slice(position, position + 2);
        pendingAccidental = pair === "^^" || pair === "__" ? pair : character;
        position += pendingAccidental.length;
        continue;
      }
      if (character === "=") {
        pendingAccidental = "=";
        position += 1;
        continue;
      }
      if (/[A-Ga-g]/.test(character)) {
        const letter = character;
        position += 1;
        let octave = "";
        while (body[position] === "'" || body[position] === ",") {
          octave += body[position];
          position += 1;
        }
        if (inChord) {
          chordNotes.push({ letter, accidental: pendingAccidental, octave });
          pendingAccidental = "";
        } else {
          let noteIndex = voiceMeasureNoteIndexes.get(activeVoice.id) ?? 0;
          if (pendingNoteIndex !== undefined) {
            noteIndex = pendingNoteIndex + 1;
            voiceMeasureNoteIndexes.set(activeVoice.id, noteIndex);
            pendingNoteIndex = undefined;
          } else {
            voiceMeasureNoteIndexes.set(activeVoice.id, noteIndex + 1);
          }
          pushNote(letter, pendingAccidental, octave, noteIndex);
          pendingAccidental = "";
        }
        continue;
      }
      if (/[zZxX]/.test(character)) {
        if (!inChord) {
          const noteIndex = voiceMeasureNoteIndexes.get(activeVoice.id) ?? 0;
          voiceMeasureNoteIndexes.set(activeVoice.id, noteIndex + 1);
        }
        pendingAccidental = "";
      }
      position += 1;
    }
  }

  return notes;
}

export function findRangeViolations(
  abc: string,
  ranges: Readonly<Record<string, MemberRange>>,
): RangeViolation[] {
  return parseAbcNotes(abc).reduce<RangeViolation[]>((violations, note) => {
    const range = ranges[note.voiceId]
      ?? ranges[note.voiceName]
      ?? getDefaultMemberRange(note.voiceName, note.voiceId);

    if (note.midi < range.minMidi) {
      violations.push({
        ...note,
        boundary: "lower",
        exceedBy: range.minMidi - note.midi,
        boundaryMidi: range.minMidi,
      });
    } else if (note.midi > range.maxMidi) {
      violations.push({
        ...note,
        boundary: "upper",
        exceedBy: note.midi - range.maxMidi,
        boundaryMidi: range.maxMidi,
      });
    }
    return violations;
  }, []);
}
