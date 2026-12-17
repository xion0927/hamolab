import { z } from "zod";

export const arrangementModes = ["pad", "rhythmic", "homophonic"] as const;
export const arrangementPartNames = ["Top", "2nd", "3rd", "Bass"] as const;

export type ArrangementMode = (typeof arrangementModes)[number];
export type ArrangementPartName = (typeof arrangementPartNames)[number];

export interface ArrangementSection {
  id: string;
  name: string;
  startMeasure: number;
  endMeasure: number;
  mode: ArrangementMode;
  parts: ArrangementPartName[];
}

export interface GeneratedArrangement {
  chords: Array<{ measure: number; chord: string; secondaryChord?: string }>;
  parts: Array<{ name: ArrangementPartName; abc: string }>;
}

export const generatedArrangementSchema = z.object({
  chords: z.array(z.object({
    measure: z.number().int().min(1),
    chord: z.string().regex(/^[A-G](?:#|b)?[A-Za-z0-9+#b/()-]{0,16}$/),
    secondaryChord: z.string().regex(/^[A-G](?:#|b)?[A-Za-z0-9+#b/()-]{0,16}$/).optional(),
  }).strict()).max(64),
  parts: z.array(z.object({
    name: z.enum(arrangementPartNames),
    abc: z.string().min(1).max(12000).regex(
      /^[A-Ga-gzZxX^_=,.'0-9/|\[\]:!()+\-{}\s]*(?:\nw:\s*[A-Za-z\s\-.,'*]*)?$/,
    ).refine((abc) => /^\s*w:/m.test(abc), "Each generated part must include a w: lyric line."),
  }).strict()).min(1).max(4),
}).strict();

interface VoiceBlock {
  id: string;
  name: string;
  lines: string[];
}

interface SectionMarker {
  value: string;
  measuresBefore: number;
}

const markerPattern = /^\s*%\s*\[section:\s*(.*?)\s*\]\s*$/;
const barPattern = /(?::\|:?|\|+:?|\|\])/g;
const defaultParts = [...arrangementPartNames];

function isArrangementMode(value: string | undefined): value is ArrangementMode {
  return arrangementModes.some((mode) => mode === value);
}

function isArrangementPart(value: string): value is ArrangementPartName {
  return arrangementPartNames.some((part) => part === value);
}

function parseVoiceBlocks(lines: string[]): { header: string[]; voices: VoiceBlock[] } {
  const starts: number[] = [];
  lines.forEach((line, index) => {
    if (/^\s*V:[^\s]+/.test(line)) starts.push(index);
  });
  if (starts.length === 0) return { header: lines, voices: [] };

  const voices = starts.map((start, index): VoiceBlock => {
    const header = lines[start] ?? "";
    const voiceMatch = /^\s*V:([^\s]+)(.*)$/.exec(header);
    const id = voiceMatch?.[1] ?? `voice${index + 1}`;
    const voiceOptions = voiceMatch?.[2] ?? "";
    const name = /\bname\s*=\s*"([^"]+)"/.exec(voiceOptions)?.[1] ?? id;
    const end = starts[index + 1] ?? lines.length;
    return { id, name, lines: lines.slice(start, end) };
  });
  return { header: lines.slice(0, starts[0] ?? 0), voices };
}

function voiceMusicText(voice: VoiceBlock): string {
  return voice.lines
    .slice(1)
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed !== ""
        && !trimmed.startsWith("%")
        && !/^(?:[A-Z]:|w:)/.test(trimmed);
    })
    .join(" ");
}

function hasNotes(text: string): boolean {
  return text.replace(barPattern, "").trim().length > 0;
}

export function splitMeasureText(text: string): string[] {
  const measures: string[] = [];
  let current = "";
  let position = 0;
  for (const match of text.matchAll(barPattern)) {
    const index = match.index;
    const bar = match[0];
    if (index === undefined) continue;
    current += text.slice(position, index);
    if (hasNotes(current)) {
      measures.push(`${current}${bar}`.trim());
      current = "";
    } else {
      current += bar;
    }
    position = index + bar.length;
  }
  current += text.slice(position);
  if (hasNotes(current)) measures.push(current.trim());
  return measures;
}

function durationFactor(suffix: string): number {
  if (!suffix) return 1;
  const parsed = /^(\d+)?(\/+)?(\d+)?$/.exec(suffix);
  if (!parsed) return 1;
  const numerator = Number(parsed[1] ?? 1);
  const slashCount = parsed[2]?.length ?? 0;
  const denominator = parsed[3]
    ? Number(parsed[3])
    : slashCount > 0
      ? 2 ** slashCount
      : 1;
  return numerator / denominator;
}

function measureDuration(text: string): number {
  const source = text
    .replace(/"[^"]*"/g, "")
    .replace(/![^!]*!/g, "")
    .replace(/\+[^+]*\+/g, "")
    .replace(/\[(?:\d+|&)\]/g, "")
    .replace(barPattern, "")
    .replace(/\s+/g, "");
  let total = 0;
  let tupletFactor = 1;
  let tupletNotesRemaining = 0;
  for (const match of source.matchAll(/(?:\((\d+)(?::(\d+))?(?::(\d+))?)|(\[[^\]]+\](?:\d+\/\d+|\d+|\/+\d*)?|(?:\^{1,2}|_{1,2}|=)?[A-Ga-gzZxX][,']*(?:\d+\/\d+|\d+|\/+\d*)?)/g)) {
    const token = match[0];
    if (match[1]) {
      const count = Number(match[1]);
      const defaultTupletTime: Readonly<Record<number, number>> = {
        2: 3, 3: 2, 4: 3, 5: 2, 6: 2, 7: 2, 8: 3, 9: 2,
      };
      const inTimeOf = Number(match[2] ?? defaultTupletTime[count] ?? count);
      tupletFactor = inTimeOf / count;
      tupletNotesRemaining = Number(match[3] ?? count);
      continue;
    }

    let suffix = "";
    if (token.startsWith("[")) {
      suffix = token.slice(token.indexOf("]") + 1);
    } else {
      const pitch = /(?:\^{1,2}|_{1,2}|=)?[A-Ga-gzZxX][,']*/.exec(token);
      suffix = pitch ? token.slice(pitch[0].length) : "";
    }
    total += durationFactor(suffix) * (tupletNotesRemaining > 0 ? tupletFactor : 1);
    if (tupletNotesRemaining > 0) {
      tupletNotesRemaining -= 1;
      if (tupletNotesRemaining === 0) tupletFactor = 1;
    }
  }
  return total;
}

export function getMeasureDurations(abcMusic: string): number[] {
  return splitMeasureText(abcMusic).map(measureDuration);
}

export function countAbcMeasures(abc: string): number {
  const { voices } = parseVoiceBlocks(abc.split(/\r?\n/));
  const source = voices[0] ? voiceMusicText(voices[0]) : abc
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:%|[A-Z]:|w:)/.test(line))
    .join(" ");
  return Math.max(1, splitMeasureText(source).length);
}

function parseMarker(
  value: string,
  index: number,
  totalMeasures: number,
  inferredRange?: { startMeasure: number; endMeasure: number },
): ArrangementSection {
  const [rawName = "", ...fields] = value.split("|").map((field) => field.trim());
  const options = new Map<string, string>();
  fields.forEach((field) => {
    const separator = field.indexOf(":");
    if (separator > 0) options.set(field.slice(0, separator).trim(), field.slice(separator + 1).trim());
  });
  const bars = /^(\d+)\s*-\s*(\d+)$/.exec(options.get("bars") ?? "");
  const parsedStart = bars?.[1]
    ? Number(bars[1])
    : inferredRange?.startMeasure ?? 1;
  const parsedEnd = bars?.[2]
    ? Number(bars[2])
    : inferredRange?.endMeasure ?? totalMeasures;
  const startMeasure = Math.min(totalMeasures, Math.max(1, parsedStart));
  const endMeasure = Math.min(totalMeasures, Math.max(startMeasure, parsedEnd));
  const parts = (options.get("parts") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(isArrangementPart);
  const mode = options.get("mode");
  return {
    id: `section-${index + 1}`,
    name: rawName || `Section ${index + 1}`,
    startMeasure: Number.isInteger(startMeasure) && startMeasure > 0 ? startMeasure : 1,
    endMeasure: Number.isInteger(endMeasure) && endMeasure >= startMeasure
      ? endMeasure
      : totalMeasures,
    mode: isArrangementMode(mode) ? mode : "homophonic",
    parts: options.has("parts") ? parts : [...defaultParts],
  };
}

export function parseSections(abc: string): ArrangementSection[] {
  const totalMeasures = countAbcMeasures(abc);
  const markers: SectionMarker[] = [];
  let firstVoiceId: string | undefined;
  let currentVoiceId: string | undefined;
  let firstVoiceMusic = "";
  for (const line of abc.split(/\r?\n/)) {
    const marker = markerPattern.exec(line);
    if (marker?.[1] !== undefined) {
      markers.push({
        value: marker[1],
        measuresBefore: splitMeasureText(firstVoiceMusic).length,
      });
      continue;
    }
    const voice = /^\s*V:([^\s]+)/.exec(line);
    if (voice?.[1]) {
      currentVoiceId = voice[1];
      firstVoiceId ??= voice[1];
    } else if (currentVoiceId === firstVoiceId && !/^\s*(?:%|[A-Z]:|w:)/.test(line)) {
      firstVoiceMusic += ` ${line}`;
    }
  }
  if (markers.length === 0) {
    return [{
      id: "section-1",
      name: "Main",
      startMeasure: 1,
      endMeasure: totalMeasures,
      mode: "homophonic",
      parts: [...defaultParts],
    }];
  }
  const allMarkersAtStart = markers.every((marker) => marker.measuresBefore === 0)
    && markers.every((marker) => !/\bbars\s*:/.test(marker.value));
  const parsedSections = markers.map((marker, index) => {
    if (/\bbars\s*:/.test(marker.value)) {
      return parseMarker(marker.value, index, totalMeasures);
    }
    const startMeasure = allMarkersAtStart
      ? Math.floor(index * totalMeasures / markers.length) + 1
      : Math.min(totalMeasures, marker.measuresBefore + 1);
    const nextMarker = markers[index + 1];
    const endMeasure = allMarkersAtStart
      ? Math.max(startMeasure, Math.floor((index + 1) * totalMeasures / markers.length))
      : Math.max(startMeasure, Math.min(totalMeasures, nextMarker?.measuresBefore ?? totalMeasures));
    return parseMarker(marker.value, index, totalMeasures, { startMeasure, endMeasure });
  });
  const firstSection = parsedSections[0];
  if (firstSection && firstSection.startMeasure > 1) {
    parsedSections.unshift({
      id: "section-1",
      name: "Main",
      startMeasure: 1,
      endMeasure: firstSection.startMeasure - 1,
      mode: "homophonic",
      parts: [...defaultParts],
    });
  }
  return parsedSections.map((section, index) => ({ ...section, id: `section-${index + 1}` }));
}

export function writeSectionMarkers(abc: string, sections: readonly ArrangementSection[]): string {
  const lines = abc.split(/\r?\n/).filter((line) => !markerPattern.test(line));
  const markerLines = sections.map((section) => (
    `% [section: ${section.name.replace(/[|\]\r\n]/g, " ").trim() || "Section"}`
    + ` | mode: ${section.mode}`
    + ` | bars: ${section.startMeasure}-${section.endMeasure}`
    + ` | parts: ${section.parts.join(",")}]`
  ));
  const firstVoice = lines.findIndex((line) => /^\s*V:[^\s]+/.test(line));
  const insertAt = firstVoice >= 0 ? firstVoice : lines.length;
  lines.splice(insertAt, 0, ...markerLines);
  return lines.join("\n");
}

export function extractVoiceMeasureRange(
  abc: string,
  voiceName: string,
  startMeasure: number,
  endMeasure: number,
): string {
  const { voices } = parseVoiceBlocks(abc.split(/\r?\n/));
  const voice = voices.find((candidate) =>
    candidate.name.toLowerCase() === voiceName.toLowerCase()
      || candidate.id.toLowerCase() === voiceName.toLowerCase(),
  );
  if (!voice) throw new Error(`ABC voice "${voiceName}" was not found.`);
  return splitMeasureText(voiceMusicText(voice))
    .slice(startMeasure - 1, endMeasure)
    .join(" ");
}

function measureRest(abc: string): string {
  const meter = /^M:\s*(\d+)\s*\/\s*(\d+)/m.exec(abc);
  const unit = /^L:\s*(\d+)\s*\/\s*(\d+)/m.exec(abc);
  const numerator = Number(meter?.[1] ?? 4);
  const denominator = Number(meter?.[2] ?? 4);
  const unitNumerator = Number(unit?.[1] ?? 1);
  const unitDenominator = Number(unit?.[2] ?? 8);
  const duration = Math.max(1, Math.round(
    numerator * unitDenominator / (denominator * unitNumerator),
  ));
  return `z${duration} |`;
}

function generatedMusic(abc: string): { music: string; lyrics: string[] } {
  const lines = abc.split(/\r?\n/);
  return {
    music: lines
      .filter((line) => line.trim() && !/^\s*(?:w:|%|[A-Z]:)/.test(line))
      .join(" "),
    lyrics: lines.filter((line) => /^\s*w:/.test(line)),
  };
}

function measureLyricSlots(measure: string): number {
  const music = measure
    .replace(/"[^"]*"/g, "")
    .replace(/![^!]*!/g, "")
    .replace(/\+[^+]*\+/g, "");
  const notePattern = /\[[^\]]+\](?:\d+\/\d+|\d+|\/+\d*)?|(?:\^{1,2}|_{1,2}|=)?[A-Ga-gzZxX][,']*(?:\d+\/\d+|\d+|\/+\d*)?/g;
  return [...music.matchAll(notePattern)].length;
}

function lyricTokens(line: string): string[] {
  return (line.replace(/^\s*w:\s*/, "").match(/[^\s|]+/g) ?? []);
}

function mergeLyricLines(
  existingLines: string[],
  generatedLines: string[],
  originalMeasures: string[],
  nextMeasures: string[],
  startMeasure: number,
  endMeasure: number,
): string[] {
  const oldSlots = originalMeasures.map(measureLyricSlots);
  const newSlots = nextMeasures.map(measureLyricSlots);
  const slotStart = oldSlots.slice(0, startMeasure - 1).reduce((sum, count) => sum + count, 0);
  const slotEnd = oldSlots.slice(0, endMeasure).reduce((sum, count) => sum + count, 0);
  const sectionSlotCount = newSlots
    .slice(startMeasure - 1, endMeasure)
    .reduce((sum, count) => sum + count, 0);
  const existingTokens = existingLines.map(lyricTokens);
  const generatedTokens = generatedLines
    .flatMap(lyricTokens)
    .slice(0, sectionSlotCount);
  const rowCount = Math.max(1, existingTokens.length);
  const totalOldSlots = oldSlots.reduce((sum, count) => sum + count, 0);
  const totalNewSlots = newSlots.reduce((sum, count) => sum + count, 0);

  return Array.from({ length: rowCount }, (_, rowIndex) => {
    const old = existingTokens[rowIndex] ?? Array.from({ length: totalOldSlots }, () => "*");
    while (old.length < totalOldSlots) old.push("*");
    const sectionLyrics = rowIndex === 0 ? [...generatedTokens] : [];
    while (sectionLyrics.length < sectionSlotCount) sectionLyrics.push("*");
    const merged = [
      ...old.slice(0, slotStart),
      ...sectionLyrics,
      ...old.slice(slotEnd),
    ];
    while (merged.length < totalNewSlots) merged.push("*");
    if (merged.length > totalNewSlots) {
      throw new Error("Existing lyric syllables do not match the score's note count.");
    }
    return `w: ${merged.join(" ")}`;
  });
}

function replaceVoiceMeasures(
  voice: VoiceBlock,
  startMeasure: number,
  endMeasure: number,
  replacements: string[],
  totalMeasures: number,
  fallbackRest: string,
  lyrics?: string[],
): VoiceBlock {
  const oldMusicLines = voice.lines.slice(1).filter((line) => {
    const trimmed = line.trim();
    return trimmed !== ""
      && !trimmed.startsWith("%")
      && !/^(?:[A-Z]:|w:)/.test(trimmed);
  });
  const oldMeasures = splitMeasureText(oldMusicLines.join(" "));
  while (oldMeasures.length < totalMeasures) oldMeasures.push(fallbackRest);
  const nextMeasures = [...oldMeasures];
  nextMeasures.splice(startMeasure - 1, endMeasure - startMeasure + 1, ...replacements);

  const insertionIndex = voice.lines.findIndex((line) => {
    const trimmed = line.trim();
    return trimmed !== ""
      && !trimmed.startsWith("%")
      && !/^(?:[A-Z]:|w:)/.test(trimmed);
  });
  const preserved = voice.lines.slice(1).filter((line) => {
    const trimmed = line.trim();
    return trimmed === ""
      || trimmed.startsWith("%")
      || /^(?:[A-Z]:|w:)/.test(trimmed) && !/^w:/.test(trimmed);
  });
  const firstGeneratedLine = nextMeasures.join(" ");
  const existingLyrics = voice.lines.filter((line) => /^\s*w:/.test(line));
  const lyricLines = lyrics === undefined
    ? existingLyrics
    : mergeLyricLines(
        existingLyrics,
        lyrics,
        oldMeasures,
        nextMeasures,
        startMeasure,
        endMeasure,
      );
  const body = [...preserved];
  if (insertionIndex >= 0 || firstGeneratedLine) {
    body.push(firstGeneratedLine);
    body.push(...lyricLines);
  }
  return { ...voice, lines: [voice.lines[0] ?? `V:${voice.id}`, ...body] };
}

export function appendAbcMeasure(abc: string): string {
  const lines = abc.split(/\r?\n/);
  const { header, voices } = parseVoiceBlocks(lines);
  if (voices.length === 0) throw new Error("Cannot add a measure without ABC voices.");
  const totalMeasures = countAbcMeasures(abc);
  const fallbackRest = measureRest(abc);
  const extendedVoices = voices.map((voice) => {
    const measures = splitMeasureText(voiceMusicText(voice));
    const lastMeasure = measures[measures.length - 1] ?? fallbackRest;
    return replaceVoiceMeasures(
      voice,
      totalMeasures + 1,
      totalMeasures,
      [lastMeasure],
      totalMeasures,
      fallbackRest,
    );
  });
  return [...header, ...extendedVoices.flatMap((voice) => voice.lines)].join("\n");
}

function addChordLabels(
  voice: VoiceBlock,
  chords: GeneratedArrangement["chords"],
  section: ArrangementSection,
  totalMeasures: number,
  fallbackRest: string,
): VoiceBlock {
  const measures = splitMeasureText(voiceMusicText(voice));
  while (measures.length < totalMeasures) measures.push(fallbackRest);
  const nextMeasures = [...measures];
  for (const item of chords) {
    const absoluteMeasure = section.startMeasure + item.measure - 1;
    if (absoluteMeasure < section.startMeasure || absoluteMeasure > section.endMeasure) continue;
    const index = absoluteMeasure - 1;
    const chordLabel = [item.chord, item.secondaryChord]
      .filter((chord): chord is string => Boolean(chord))
      .map((chord) => `"${chord.replace(/["\\]/g, "")}"`)
      .join(" ");
    const measure = nextMeasures[index] ?? "";
    nextMeasures[index] = measure.replace(/^(\s*(?:\|:)?\s*)/, `$1${chordLabel} `);
  }
  return replaceVoiceMeasures(
    voice,
    1,
    totalMeasures,
    nextMeasures,
    totalMeasures,
    fallbackRest,
  );
}

function voiceIdentifier(name: ArrangementPartName): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "") || "part";
}

export function mergeArrangementIntoAbc(
  abc: string,
  section: ArrangementSection,
  arrangement: GeneratedArrangement,
): string {
  const lines = abc.split(/\r?\n/);
  const { header, voices } = parseVoiceBlocks(lines);
  if (voices.length === 0) throw new Error("Cannot merge generated parts without ABC voices.");
  const totalMeasures = countAbcMeasures(abc);
  if (section.startMeasure < 1 || section.endMeasure > totalMeasures) {
    throw new Error("The selected section is outside the score's measure range.");
  }
  const expectedMeasureCount = section.endMeasure - section.startMeasure + 1;
  const fallbackRest = measureRest(abc);
  const nextVoices = [...voices];
  const leadVoice = voices.find((voice) =>
    /\b(lead|melody)\b/i.test(`${voice.name} ${voice.id}`),
  ) ?? voices[0];
  if (!leadVoice) throw new Error("Cannot locate the Lead voice for duration validation.");
  const leadDurations = splitMeasureText(voiceMusicText(leadVoice))
    .slice(section.startMeasure - 1, section.endMeasure)
    .map(measureDuration);

  for (const generated of arrangement.parts) {
    const generatedContent = generatedMusic(generated.abc);
    const generatedMeasures = splitMeasureText(generatedContent.music);
    if (generatedMeasures.length !== expectedMeasureCount) {
      throw new Error(
        `${generated.name} has ${generatedMeasures.length} measures; ${expectedMeasureCount} are required.`,
      );
    }
    const generatedDurations = generatedMeasures.map(measureDuration);
    if (generatedDurations.some((duration, index) =>
      Math.abs(duration - (leadDurations[index] ?? Number.NaN)) > 1e-8,
    )) {
      throw new Error(`${generated.name} measure durations do not match the Lead.`);
    }
    let voiceIndex = nextVoices.findIndex((voice) =>
      voice.name.toLowerCase() === generated.name.toLowerCase()
        || voice.id.toLowerCase() === generated.name.toLowerCase(),
    );
    if (voiceIndex < 0) {
      const id = voiceIdentifier(generated.name);
      nextVoices.push({
        id,
        name: generated.name,
        lines: [`V:${id} name="${generated.name}" clef=${generated.name === "Bass" ? "bass" : "treble"}`],
      });
      voiceIndex = nextVoices.length - 1;
    }
    const voice = nextVoices[voiceIndex];
    if (!voice) throw new Error(`Unable to resolve voice "${generated.name}".`);
    nextVoices[voiceIndex] = replaceVoiceMeasures(
      voice,
      section.startMeasure,
      section.endMeasure,
      generatedMeasures,
      totalMeasures,
      fallbackRest,
      generatedContent.lyrics,
    );
  }

  const leadIndex = nextVoices.findIndex((voice) =>
    /\b(lead|melody)\b/i.test(`${voice.name} ${voice.id}`),
  );
  const chordVoiceIndex = leadIndex >= 0 ? leadIndex : 0;
  const chordVoice = nextVoices[chordVoiceIndex];
  if (chordVoice && arrangement.chords.length > 0) {
    nextVoices[chordVoiceIndex] = addChordLabels(
      chordVoice,
      arrangement.chords,
      section,
      totalMeasures,
      fallbackRest,
    );
  }

  return [...header, ...nextVoices.flatMap((voice) => voice.lines)].join("\n");
}
