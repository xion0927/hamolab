import { z } from "zod";

export interface MusicXmlVoice {
  id: string;
  name: string;
}

export interface MusicXmlResult {
  title: string;
  bpm: number;
  timeSignature: string;
  keySignature: string;
  voices: MusicXmlVoice[];
  abcContent: string;
}

interface Pitch {
  step: string;
  alter: number;
  octave: number;
}

interface TimedNote {
  start: number;
  duration: number;
  pitch?: Pitch;
  rest: boolean;
  tieStart: boolean;
}

interface MeasureSegment {
  length: number;
  notes: TimedNote[];
}

interface VoiceTrack {
  sourceId: string;
  partName: string;
  segments: Array<MeasureSegment | undefined>;
}

const majorKeys = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const minorKeys = ["Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"];
const minorFifths: Record<string, number> = {
  Ab: -7, Eb: -6, Bb: -5, F: -4, C: -3, G: -2, D: -1,
  A: 0, E: 1, B: 2, "F#": 3, "C#": 4, "G#": 5, "D#": 6, "A#": 7,
};
const sharpOrder = ["F", "C", "G", "D", "A", "E", "B"];
const flatOrder = ["B", "E", "A", "D", "G", "C", "F"];
const naturalSemitones: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const musicXmlResultSchema = z.object({
  title: z.string().min(1),
  bpm: z.number().int().min(30).max(300),
  timeSignature: z.string().min(1),
  keySignature: z.string().min(1),
  voices: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })).min(1),
  abcContent: z.string().min(1),
});

function childElements(parent: Element, localName: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === localName);
}

function firstChild(parent: Element, localName: string): Element | undefined {
  return childElements(parent, localName)[0];
}

function descendants(parent: Element, localName: string): Element[] {
  return Array.from(parent.getElementsByTagName("*"))
    .filter((child) => child.localName === localName);
}

function childText(parent: Element, localName: string): string | undefined {
  return firstChild(parent, localName)?.textContent?.trim() || undefined;
}

function parsePositiveInteger(value: string | undefined, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`MusicXML ${label} must be a positive integer.`);
  }
  return parsed;
}

function gcd(left: number, right: number): number {
  let a = Math.abs(left);
  let b = Math.abs(right);
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

function lcm(left: number, right: number): number {
  return (left / gcd(left, right)) * right;
}

function toTicks(value: number, scale: number): number {
  const ticks = value * scale;
  const rounded = Math.round(ticks);
  if (!Number.isSafeInteger(rounded) || Math.abs(ticks - rounded) > 1e-7) {
    throw new Error("MusicXML contains a duration that cannot be represented exactly.");
  }
  return rounded;
}

function getKeySignature(fifths: number, mode: string): string {
  if (fifths < -7 || fifths > 7) throw new Error("MusicXML key signature is outside the supported range.");
  const index = fifths + 7;
  if (mode.toLowerCase() === "minor") return minorKeys[index] ?? "Am";
  if (mode.toLowerCase() === "major" || mode === "") return majorKeys[index] ?? "C";
  const tonic = majorKeys[index] ?? "C";
  const modeName: Record<string, string> = {
    dorian: "Dor",
    phrygian: "Phr",
    lydian: "Lyd",
    mixolydian: "Mix",
    aeolian: "m",
    locrian: "Loc",
  };
  return `${tonic}${modeName[mode.toLowerCase()] ?? ""}`;
}

function signatureAccidentals(keySignature: string): Map<string, number> {
  const accidentals = new Map<string, number>();
  const tonic = /^([A-G](?:#|b)?)/.exec(keySignature)?.[1] ?? "C";
  const normalizedFifths = keySignature.endsWith("m")
    ? minorFifths[tonic] ?? 0
    : majorKeys.indexOf(tonic) < 0 ? 0 : majorKeys.indexOf(tonic) - 7;
  if (normalizedFifths > 0) {
    sharpOrder.slice(0, normalizedFifths).forEach((step) => accidentals.set(step, 1));
  } else if (normalizedFifths < 0) {
    flatOrder.slice(0, Math.abs(normalizedFifths)).forEach((step) => accidentals.set(step, -1));
  }
  return accidentals;
}

function abcPitch(pitch: Pitch, keyAccidentals: Map<string, number>): string {
  const keyAlter = keyAccidentals.get(pitch.step) ?? 0;
  let accidental = "";
  if (pitch.alter !== keyAlter) {
    if (pitch.alter === 2) accidental = "^^";
    else if (pitch.alter === 1) accidental = "^";
    else if (pitch.alter === 0) accidental = "=";
    else if (pitch.alter === -1) accidental = "_";
    else if (pitch.alter === -2) accidental = "__";
    else throw new Error("MusicXML quarter-tone or nonstandard accidentals are not supported.");
  }

  const noteLetter = pitch.octave >= 5 ? pitch.step.toLowerCase() : pitch.step;
  const marks = pitch.octave >= 5
    ? "'".repeat(Math.max(0, pitch.octave - 5))
    : ",".repeat(Math.max(0, 4 - pitch.octave));
  return `${accidental}${noteLetter}${marks}`;
}

function durationToken(ticks: number, baseTicks: number): string {
  const count = ticks / baseTicks;
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error("MusicXML contains an unsupported note duration.");
  }
  return count === 1 ? "" : String(count);
}

function escapeAbcText(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/"/g, "'");
}

export function parseMusicXml(xml: string): MusicXmlResult {
  if (typeof DOMParser === "undefined") {
    throw new Error("MusicXML parsing requires a browser DOMParser.");
  }
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (descendants(document.documentElement, "parsererror").length > 0
    || document.documentElement.localName === "parsererror") {
    throw new Error("MusicXML is not valid XML.");
  }

  const root = document.documentElement;
  if (root.localName !== "score-partwise") {
    throw new Error("Only MusicXML score-partwise documents are supported.");
  }

  const title = childText(firstChild(root, "work") ?? root, "work-title")
    ?? childText(root, "movement-title")
    ?? "Imported Score";
  const partNames = new Map<string, string>();
  const partList = firstChild(root, "part-list");
  if (partList) {
    for (const scorePart of childElements(partList, "score-part")) {
      const id = scorePart.getAttribute("id");
      if (id) partNames.set(id, childText(scorePart, "part-name") ?? id);
    }
  }

  const allSounds = descendants(root, "sound");
  const tempoText = allSounds
    .map((sound) => sound.getAttribute("tempo"))
    .find((value) => value !== null);
  const bpm = tempoText ? Number(tempoText) : 120;
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300) {
    throw new Error("MusicXML tempo must be a whole number between 30 and 300 BPM.");
  }

  let timeSignature = "4/4";
  let keySignature = "C";
  let foundTime = false;
  let foundKey = false;
  for (const attributes of descendants(root, "attributes")) {
    if (!foundTime) {
      const time = firstChild(attributes, "time");
      const beats = childText(time ?? attributes, "beats");
      const beatType = childText(time ?? attributes, "beat-type");
      if (beats && beatType) {
        timeSignature = `${beats.replace(/\s+/g, "")}/${beatType}`;
        foundTime = true;
      }
    }
    if (!foundKey) {
      const key = firstChild(attributes, "key");
      const fifthsText = childText(key ?? attributes, "fifths");
      if (fifthsText !== undefined) {
        const fifths = Number(fifthsText);
        if (!Number.isInteger(fifths)) throw new Error("MusicXML key signature is invalid.");
        keySignature = getKeySignature(fifths, childText(key ?? attributes, "mode") ?? "major");
        foundKey = true;
      }
    }
    if (foundTime && foundKey) break;
  }

  const timeMatch = /^(\d+(?:\+\d+)*)\/(\d+)$/.exec(timeSignature);
  const quarterNotesPerMeasure = timeMatch
    ? timeMatch[1]!.split("+").reduce((sum, beat) => sum + Number(beat), 0) * 4 / Number(timeMatch[2])
    : 4;

  const voiceTracks: VoiceTrack[] = [];
  const divisionsSeen = [1];
  const parts = childElements(root, "part");
  if (parts.length === 0) throw new Error("MusicXML contains no parts.");

  for (const [partIndex, part] of parts.entries()) {
    const partId = part.getAttribute("id") ?? `P${partIndex + 1}`;
    const partName = partNames.get(partId) ?? partId;
    const voiceTracksBySourceId = new Map<string, VoiceTrack>();
    const partMeasureLengths: number[] = [];
    let divisions = 1;
    const measures = childElements(part, "measure");

    for (const [measureIndex, measure] of measures.entries()) {
      const notesByVoice = new Map<string, TimedNote[]>();
      const previousStartByVoice = new Map<string, number>();
      let cursor = 0;
      let measureEnd = 0;

      for (const child of Array.from(measure.children)) {
        if (child.localName === "attributes") {
          const divisionsText = childText(child, "divisions");
          if (divisionsText) {
            divisions = parsePositiveInteger(divisionsText, "divisions");
            divisionsSeen.push(divisions);
          }
          continue;
        }
        if (child.localName === "backup" || child.localName === "forward") {
          const duration = parsePositiveInteger(childText(child, "duration"), "duration") / divisions;
          cursor += child.localName === "backup" ? -duration : duration;
          if (cursor < -1e-7) throw new Error("MusicXML backup moves before the start of a measure.");
          cursor = Math.max(0, cursor);
          measureEnd = Math.max(measureEnd, cursor);
          continue;
        }
        if (child.localName !== "note" || firstChild(child, "grace")) continue;

        const durationValue = childText(child, "duration");
        if (!durationValue) throw new Error("MusicXML note is missing its duration.");
        const duration = parsePositiveInteger(durationValue, "duration") / divisions;
        const sourceVoiceId = childText(child, "voice") ?? "1";
        const isChordTone = firstChild(child, "chord") !== undefined;
        const start = isChordTone ? previousStartByVoice.get(sourceVoiceId) ?? cursor : cursor;
        const rest = firstChild(child, "rest") !== undefined;
        const pitchElement = firstChild(child, "pitch");
        let pitch: Pitch | undefined;
        if (!rest) {
          if (!pitchElement) throw new Error("MusicXML note is missing its pitch.");
          const step = childText(pitchElement, "step")?.toUpperCase();
          const octaveText = childText(pitchElement, "octave");
          const octave = Number(octaveText);
          const alterText = childText(pitchElement, "alter");
          const alter = alterText === undefined ? 0 : Number(alterText);
          if (!step || naturalSemitones[step] === undefined || !Number.isInteger(octave) || !Number.isInteger(alter)) {
            throw new Error("MusicXML note contains an invalid pitch.");
          }
          pitch = { step, alter, octave };
        }
        const tieStart = [...descendants(child, "tie"), ...descendants(child, "tied")]
          .some((tie) => tie.getAttribute("type") === "start");
        const timedNote: TimedNote = { start, duration, pitch, rest, tieStart };
        const events = notesByVoice.get(sourceVoiceId) ?? [];
        events.push(timedNote);
        notesByVoice.set(sourceVoiceId, events);
        previousStartByVoice.set(sourceVoiceId, start);
        if (!isChordTone) cursor += duration;
        measureEnd = Math.max(measureEnd, start + duration, cursor);
      }

      const isImplicit = measure.getAttribute("implicit") === "yes";
      const measureLength = isImplicit
        ? measureEnd
        : Math.max(measureEnd, quarterNotesPerMeasure);
      partMeasureLengths.push(measureLength);
      const sourceVoiceIds = new Set([
        ...voiceTracksBySourceId.keys(),
        ...notesByVoice.keys(),
      ]);

      for (const sourceVoiceId of sourceVoiceIds) {
        let track = voiceTracksBySourceId.get(sourceVoiceId);
        if (!track) {
          track = {
            sourceId: sourceVoiceId,
            partName,
            segments: Array.from({ length: measureIndex }, () => undefined),
          };
          voiceTracksBySourceId.set(sourceVoiceId, track);
        }
        const events = notesByVoice.get(sourceVoiceId) ?? [];
        track.segments.push({ length: measureLength, notes: events });
      }
    }

    const sourceVoiceIds = [...voiceTracksBySourceId.keys()];
    for (const track of voiceTracksBySourceId.values()) {
      for (let index = 0; index < measures.length; index += 1) {
        if (!track.segments[index]) {
          track.segments[index] = {
            length: partMeasureLengths[index] ?? 0,
            notes: [],
          };
        }
      }
      if (sourceVoiceIds.length > 1) track.partName = `${partName} ${track.sourceId}`;
      voiceTracks.push(track);
    }
  }

  if (voiceTracks.length === 0) throw new Error("MusicXML contains no playable notes.");

  let scale = 1;
  for (const divisions of divisionsSeen) {
    scale = lcm(scale, divisions);
    if (!Number.isSafeInteger(scale) || scale > 65536) {
      throw new Error("MusicXML divisions are too complex to convert safely.");
    }
  }

  const lengths: number[] = [scale];
  const tickTracks = voiceTracks.map((track) => ({
    ...track,
    segments: track.segments.map((segment) => {
      if (!segment) return { length: 0, events: [] as Array<{ start: number; duration: number; note: TimedNote }> };
      const length = toTicks(segment.length, scale);
      const events = segment.notes.map((note) => ({
        start: toTicks(note.start, scale),
        duration: toTicks(note.duration, scale),
        note,
      }));
      lengths.push(length);
      events.forEach((event) => {
        lengths.push(event.duration);
        lengths.push(event.start);
      });
      return { length, events };
    }),
  }));
  const baseTicks = lengths.filter((value) => value > 0).reduce(gcd);
  const denominator = 4 * scale / baseTicks;
  if (!Number.isInteger(denominator)) {
    throw new Error("MusicXML durations cannot be expressed as an ABC note unit.");
  }
  const keyAccidentalMap = signatureAccidentals(keySignature);

  const voiceContents = tickTracks.map((track, voiceIndex) => {
    const id = String(voiceIndex + 1);
    const voiceName = track.partName.replace(/"/g, "'");
    const measures = track.segments.map((segment) => {
      const events = [...segment.events].sort((left, right) => left.start - right.start);
      const tokens: string[] = [];
      let cursor = 0;
      let eventIndex = 0;
      while (eventIndex < events.length) {
        const start = events[eventIndex]?.start ?? cursor;
        const simultaneous = [];
        while (eventIndex < events.length && events[eventIndex]?.start === start) {
          const event = events[eventIndex];
          if (event) simultaneous.push(event);
          eventIndex += 1;
        }
        if (start > cursor) tokens.push(`z${durationToken(start - cursor, baseTicks)}`);
        const duration = Math.max(...simultaneous.map((event) => event.duration));
        const pitches = simultaneous.filter((event) => event.note.pitch);
        if (pitches.length === 0) {
          tokens.push(`z${durationToken(duration, baseTicks)}`);
        } else {
          const noteTokens = pitches.map((event) => {
            const pitch = event.note.pitch;
            return pitch ? abcPitch(pitch, keyAccidentalMap) : "";
          });
          const noteBody = noteTokens.length > 1 ? `[${noteTokens.join("")}]` : noteTokens[0] ?? "";
          const hasTie = simultaneous.some((event) => event.note.tieStart);
          tokens.push(`${noteBody}${durationToken(duration, baseTicks)}${hasTie ? "-" : ""}`);
        }
        cursor = Math.max(cursor, start + duration);
      }
      if (segment.length > cursor) tokens.push(`z${durationToken(segment.length - cursor, baseTicks)}`);
      return `${tokens.join(" ") || "z"} |`;
    });
    return { id, name: voiceName, content: `V:${id} name="${voiceName}"\n${measures.join("\n")}` };
  });

  const abcContent = [
    "X:1",
    `T:${escapeAbcText(title)}`,
    `M:${timeSignature}`,
    `L:1/${denominator}`,
    `Q:1/4=${bpm}`,
    `K:${keySignature}`,
    ...voiceContents.map((voice) => voice.content),
  ].join("\n");

  return musicXmlResultSchema.parse({
    title,
    bpm,
    timeSignature,
    keySignature,
    voices: voiceContents.map(({ id, name }) => ({ id, name })),
    abcContent,
  });
}
