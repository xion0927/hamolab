import { parseAbcNotes } from "./vocalRange";
import { splitMeasureText } from "./sections";

export interface MelodyMeasureSummary {
  measure: number;
  strongBeatNotes: string[];
  pitchClasses: string[];
}

const naturalNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const flatNames = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

export function analyzeLeadMelody(
  leadAbc: string,
  keySignature: string,
): MelodyMeasureSummary[] {
  const measureTexts = splitMeasureText(leadAbc);
  const notes = parseAbcNotes(`K:${keySignature}\nV:lead name="Lead"\n${leadAbc}`);
  const useFlats = /^(?:F|Bb|Eb|Ab|Db|Gb|Cb|Dm|Gm|Cm|Fm|Bbm|Ebm|Abm)\b/i.test(keySignature.trim());
  const names = useFlats ? flatNames : naturalNames;

  return measureTexts.map((measureText, measureIndex) => {
    const measureNumber = measureIndex + 1;
    const measureNotes = notes.filter((note) => note.measure === measureNumber);
    const strong = measureNotes.filter((note) => note.noteIndex === 0
      || note.noteIndex === 2
      || (measureNotes.length === 2 && note.noteIndex === 1));
    const strongUnique = [...new Set(strong.map((note) => names[((note.midi % 12) + 12) % 12] ?? "C"))];
    const pitchUnique = [...new Set(measureNotes.map((note) =>
      names[((note.midi % 12) + 12) % 12] ?? "C",
    ))];
    void measureText;
    return {
      measure: measureNumber,
      strongBeatNotes: strongUnique,
      pitchClasses: pitchUnique,
    };
  });
}
