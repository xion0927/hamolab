import { strFromU8, unzip } from "fflate";
import { parseMusicXml, type MusicXmlResult } from "./musicxml";

interface Fraction {
  numerator: number;
  denominator: number;
}

interface ScoreEvent {
  duration: Fraction;
  pitches: Array<{ midi: number; tpc?: number }>;
  rest: boolean;
}

interface ScoreVoice {
  events: ScoreEvent[];
}

const durationTypes: Record<string, Fraction> = {
  longa: { numerator: 16, denominator: 1 },
  breve: { numerator: 8, denominator: 1 },
  whole: { numerator: 4, denominator: 1 },
  half: { numerator: 2, denominator: 1 },
  quarter: { numerator: 1, denominator: 1 },
  eighth: { numerator: 1, denominator: 2 },
  "16th": { numerator: 1, denominator: 4 },
  "32nd": { numerator: 1, denominator: 8 },
  "64th": { numerator: 1, denominator: 16 },
  "128th": { numerator: 1, denominator: 32 },
  "256th": { numerator: 1, denominator: 64 },
};

const naturalNotes = [
  { step: "C", semitone: 0, tpc: 14 },
  { step: "D", semitone: 2, tpc: 16 },
  { step: "E", semitone: 4, tpc: 18 },
  { step: "F", semitone: 5, tpc: 13 },
  { step: "G", semitone: 7, tpc: 15 },
  { step: "A", semitone: 9, tpc: 17 },
  { step: "B", semitone: 11, tpc: 19 },
] as const;

const sharpSpellings = [
  ["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0],
  ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0],
] as const;

const maxMscxBytes = 25 * 1024 * 1024;
const maxMusicXmlDivisions = 1_000_000;

function children(parent: Element, localName: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === localName);
}

function firstChild(parent: Element, localName: string): Element | undefined {
  return children(parent, localName)[0];
}

function descendants(parent: Element, localName: string): Element[] {
  return Array.from(parent.getElementsByTagName("*"))
    .filter((child) => child.localName === localName);
}

function childText(parent: Element, localName: string): string | undefined {
  return firstChild(parent, localName)?.textContent?.trim() || undefined;
}

function gcd(left: number, right: number): number {
  let a = Math.abs(left);
  let b = Math.abs(right);
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

function lcm(left: number, right: number): number {
  const result = Math.abs((left / gcd(left, right)) * right);
  if (!Number.isSafeInteger(result) || result > maxMusicXmlDivisions) {
    throw new Error("MSCXの音価が複雑すぎるため読み込めません。");
  }
  return result;
}

function fraction(numerator: number, denominator: number): Fraction {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new Error("MSCXに不正な音価が含まれています。");
  }
  const divisor = gcd(numerator, denominator) || 1;
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function multiply(left: Fraction, right: Fraction): Fraction {
  return fraction(
    left.numerator * right.numerator,
    left.denominator * right.denominator,
  );
}

function parseTimeSignature(score: Element): { text: string; beats: string; beatType: number } {
  const time = descendants(score, "TimeSig")[0];
  const beats = childText(time ?? score, "sigN") ?? "4";
  const beatTypeText = childText(time ?? score, "sigD") ?? "4";
  const beatType = Number(beatTypeText);
  if (!/^\d+(?:\s*\+\s*\d+)*$/.test(beats) || !Number.isInteger(beatType) || beatType <= 0) {
    throw new Error("MSCXの拍子を読み取れません。");
  }
  return { text: `${beats.replace(/\s+/g, "")}/${beatType}`, beats, beatType };
}

function measureDuration(timeSignature: { beats: string; beatType: number }): Fraction {
  const beatCount = timeSignature.beats
    .split("+")
    .reduce((sum, beat) => sum + Number(beat), 0);
  return fraction(beatCount * 4, timeSignature.beatType);
}

function getNoteDuration(
  element: Element,
  measureLength: Fraction,
  division: number,
  tuplets: Map<string, Fraction>,
): Fraction {
  const type = childText(element, "durationType");
  let duration = type === "measure" ? measureLength : durationTypes[type ?? ""];
  if (!duration && type) throw new Error(`MSCXの音価「${type}」には対応していません。`);
  if (!duration) {
    const rawTicks = Number(childText(element, "duration"));
    if (!Number.isSafeInteger(rawTicks) || rawTicks <= 0) {
      throw new Error("MSCXの音価を読み取れません。");
    }
    duration = fraction(rawTicks, division);
  }

  const dots = Number(childText(element, "dots") ?? 0);
  if (!Number.isInteger(dots) || dots < 0 || dots > 4) {
    throw new Error("MSCXの付点音価には対応していません。");
  }
  if (dots > 0) {
    duration = multiply(duration, fraction(2 ** (dots + 1) - 1, 2 ** dots));
  }

  const tuplet = firstChild(element, "Tuplet");
  const tupletId = tuplet?.getAttribute("id") ?? tuplet?.textContent?.trim();
  const tupletRatio = tupletId ? tuplets.get(tupletId) : undefined;
  return tupletRatio ? multiply(duration, tupletRatio) : duration;
}

function readTuplets(voice: Element): Map<string, Fraction> {
  const tuplets = new Map<string, Fraction>();
  for (const element of descendants(voice, "Tuplet")) {
    const id = element.getAttribute("id");
    const normal = Number(childText(element, "normalNotes"));
    const actual = Number(childText(element, "actualNotes"));
    if (id && Number.isInteger(normal) && normal > 0 && Number.isInteger(actual) && actual > 0) {
      tuplets.set(id, fraction(normal, actual));
    }
  }
  return tuplets;
}

function readVoice(
  voice: Element,
  measureLength: Fraction,
  division: number,
): ScoreVoice {
  const tuplets = readTuplets(voice);
  const events: ScoreEvent[] = [];
  for (const element of Array.from(voice.children)) {
    if (element.localName !== "Chord" && element.localName !== "Rest") continue;
    if (firstChild(element, "grace")) continue;
    const duration = getNoteDuration(element, measureLength, division, tuplets);
    if (element.localName === "Rest") {
      events.push({ duration, pitches: [], rest: true });
      continue;
    }

    const pitches = children(element, "Note").flatMap((note) => {
      const midi = Number(childText(note, "pitch"));
      if (!Number.isInteger(midi) || midi < 0 || midi > 127) return [];
      const rawTpc = childText(note, "tpc");
      const tpc = rawTpc === undefined ? undefined : Number(rawTpc);
      return [{ midi, ...(tpc !== undefined && Number.isInteger(tpc) ? { tpc } : {}) }];
    });
    if (pitches.length > 0) events.push({ duration, pitches, rest: false });
  }
  return { events };
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function getPitch(midi: number, tpc?: number): { step: string; alter: number; octave: number } {
  const pitchClass = ((midi % 12) + 12) % 12;
  const spelling = tpc === undefined
    ? undefined
    : naturalNotes.flatMap((note) => {
      const difference = tpc - note.tpc;
      if (difference % 7 !== 0) return [];
      const alter = difference / 7;
      if (Math.abs(alter) > 2 || (note.semitone + alter + 12) % 12 !== pitchClass) return [];
      return [{ step: note.step, alter }];
    })[0];
  const [step, alter] = spelling
    ? [spelling.step, spelling.alter]
    : sharpSpellings[pitchClass] ?? ["C", 0];
  return { step, alter, octave: Math.floor(midi / 12) - 1 };
}

function pitchXml(midi: number, tpc?: number): string {
  const pitch = getPitch(midi, tpc);
  const alter = pitch.alter === 0 ? "" : `<alter>${pitch.alter}</alter>`;
  return `<pitch><step>${pitch.step}</step>${alter}<octave>${pitch.octave}</octave></pitch>`;
}

function ticks(duration: Fraction, divisions: number): number {
  const value = duration.numerator * (divisions / duration.denominator);
  if (!Number.isSafeInteger(value)) throw new Error("MSCXの音価を変換できません。");
  return value;
}

function eventXml(event: ScoreEvent, voiceNumber: number, divisions: number): string {
  const duration = ticks(event.duration, divisions);
  if (event.rest) return `<note><rest/><duration>${duration}</duration><voice>${voiceNumber}</voice></note>`;
  return event.pitches.map((pitch, index) =>
    `<note>${index > 0 ? "<chord/>" : ""}${pitchXml(pitch.midi, pitch.tpc)}`
    + `<duration>${duration}</duration><voice>${voiceNumber}</voice></note>`,
  ).join("");
}

function toMusicXml(
  title: string,
  bpm: number,
  fifths: number,
  timeSignature: { text: string; beats: string; beatType: number },
  measureLength: Fraction,
  divisions: number,
  staves: Array<{ name: string; measures: ScoreVoice[][] }>,
): string {
  const partList = staves.map((staff, index) =>
    `<score-part id="P${index + 1}"><part-name>${xmlEscape(staff.name)}</part-name></score-part>`,
  ).join("");
  const parts = staves.map((staff, partIndex) => {
    const measures = staff.measures.map((voices, measureIndex) => {
      const measureTicks = ticks(measureLength, divisions);
      const attributes = `<attributes><divisions>${divisions}</divisions>`
        + `<key><fifths>${fifths}</fifths><mode>major</mode></key>`
        + `<time><beats>${timeSignature.beats}</beats><beat-type>${timeSignature.beatType}</beat-type></time></attributes>`;
      const tempo = partIndex === 0 && measureIndex === 0
        ? `<direction><sound tempo="${bpm}"/></direction>`
        : "";
      const voiceContent = voices.map((voice, voiceIndex) => {
        const backup = voiceIndex > 0 ? `<backup><duration>${measureTicks}</duration></backup>` : "";
        const events = voice.events.length > 0
          ? voice.events.map((event) => eventXml(event, voiceIndex + 1, divisions)).join("")
          : `<note><rest/><duration>${measureTicks}</duration><voice>${voiceIndex + 1}</voice></note>`;
        return `${backup}${events}`;
      }).join("");
      return `<measure number="${measureIndex + 1}">${attributes}${tempo}${voiceContent}</measure>`;
    }).join("");
    return `<part id="P${partIndex + 1}">${measures}</part>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>`
    + `<score-partwise version="3.1"><work><work-title>${xmlEscape(title)}</work-title></work>`
    + `<part-list>${partList}</part-list>${parts}</score-partwise>`;
}

export function parseMuseScoreXml(mscx: string): MusicXmlResult {
  if (typeof DOMParser === "undefined") {
    throw new Error("MuseScoreファイルの解析にはブラウザーが必要です。");
  }
  const document = new DOMParser().parseFromString(mscx, "application/xml");
  if (
    document.documentElement.localName === "parsererror"
    || descendants(document.documentElement, "parsererror").length > 0
  ) {
    throw new Error("MuseScore XMLが正しくありません。");
  }
  if (document.documentElement.localName !== "museScore") {
    throw new Error("MSCX形式のMuseScoreファイルではありません。");
  }
  const score = firstChild(document.documentElement, "Score");
  if (!score) throw new Error("MuseScoreファイルに譜面データがありません。");

  const division = Number(childText(score, "Division") ?? 480);
  if (!Number.isSafeInteger(division) || division <= 0) {
    throw new Error("MuseScoreファイルの音符分解能が不正です。");
  }
  const timeSignature = parseTimeSignature(score);
  const measureLength = measureDuration(timeSignature);
  const keySignatureElement = descendants(score, "KeySig")[0];
  const fifths = Number(
    childText(keySignatureElement ?? score, "concertKey")
      ?? childText(keySignatureElement ?? score, "accidental")
      ?? 0,
  );
  if (!Number.isInteger(fifths) || fifths < -7 || fifths > 7) {
    throw new Error("MuseScoreの調号は未対応の範囲です。");
  }

  const tempoElement = descendants(score, "Tempo")
    .map((element) => Number(childText(element, "tempo")))
    .find((value) => Number.isFinite(value) && value > 0);
  const bpm = tempoElement ? Math.round(tempoElement * 60) : 120;
  const metaTitle = descendants(score, "metaTag")
    .find((element) => element.getAttribute("name") === "workTitle")
    ?.textContent?.trim();
  const titleElement = descendants(score, "Text")
    .find((element) => childText(element, "style")?.toLowerCase() === "title");
  const title = metaTitle
    || childText(titleElement ?? score, "text")
    || "Imported Score";

  const partDefinitions = children(score, "Part");
  const staffNames = new Map<string, string>();
  let nextStaffId = 1;
  for (const part of partDefinitions) {
    const name = childText(part, "trackName")
      ?? childText(firstChild(part, "Instrument") ?? part, "longName")
      ?? `Part ${nextStaffId}`;
    const partStaves = children(part, "Staff").length || 1;
    for (let staffIndex = 0; staffIndex < partStaves; staffIndex += 1) {
      const staffName = partStaves > 1 ? `${name} ${staffIndex + 1}` : name;
      staffNames.set(String(nextStaffId), staffName);
      nextStaffId += 1;
    }
  }

  const staffElements = children(score, "Staff");
  if (staffElements.length === 0) throw new Error("MuseScoreファイルに五線譜がありません。");
  const staves = staffElements.map((staff, staffIndex) => {
    const staffId = staff.getAttribute("id") ?? String(staffIndex + 1);
    const name = staffNames.get(staffId) ?? `Staff ${staffId}`;
    const measureElements = children(staff, "Measure");
    if (measureElements.length === 0) return { name, measures: [] as ScoreVoice[][] };
    const parsedMeasures = measureElements.map((measure) => {
      const voices = children(measure, "voice")
        .map((voice) => readVoice(voice, measureLength, division));
      return voices.length > 0 ? voices : [{ events: [] }];
    });
    const voiceCount = Math.max(1, ...parsedMeasures.map((voices) => voices.length));
    return {
      name,
      measures: parsedMeasures.map((voices) =>
        Array.from({ length: voiceCount }, (_, index) => voices[index] ?? { events: [] }),
      ),
    };
  }).filter((staff) => staff.measures.length > 0);
  if (staves.length === 0) throw new Error("MuseScoreファイルに小節がありません。");

  const durationFractions = [
    measureLength,
    ...staves.flatMap((staff) =>
      staff.measures.flatMap((voices) =>
        voices.flatMap((voice) => voice.events.map((event) => event.duration)),
      ),
    ),
  ];
  const divisions = durationFractions.reduce(
    (current, duration) => lcm(current, duration.denominator),
    1,
  );
  const musicXml = toMusicXml(title, bpm, fifths, timeSignature, measureLength, divisions, staves);
  return parseMusicXml(musicXml);
}

export function parseMuseScoreArchive(data: Uint8Array): Promise<MusicXmlResult> {
  if (data.byteLength === 0) return Promise.reject(new Error("MSCZファイルが空です。"));
  return new Promise((resolve, reject) => {
    let mscxTooLarge = false;
    let mscxTotalBytes = 0;
    try {
      unzip(
        data,
        {
          filter: (file) => {
            if (!file.name.toLowerCase().endsWith(".mscx")) return false;
            const fileSize = file.originalSize ?? 0;
            if (fileSize > maxMscxBytes || mscxTotalBytes + fileSize > maxMscxBytes) {
              mscxTooLarge = true;
              return false;
            }
            mscxTotalBytes += fileSize;
            return true;
          },
        },
        (error, files) => {
          if (error) {
            reject(new Error("MSCZファイルを展開できません。MuseScoreから書き出したファイルか確認してください。"));
            return;
          }
          if (mscxTooLarge) {
            reject(new Error("MSCZ内の譜面データが大きすぎます。"));
            return;
          }
          const names = Object.keys(files).filter((name) => name.toLowerCase().endsWith(".mscx"));
          const scoreName = names.find((name) => name.toLowerCase() === "score.mscx")
            ?? names.find((name) => name.toLowerCase().endsWith("/score.mscx"))
            ?? names.sort()[0];
          const scoreData = scoreName ? files[scoreName] : undefined;
          if (!scoreData) {
            reject(new Error("MSCZ内にMSCX譜面が見つかりません。"));
            return;
          }
          try {
            resolve(parseMuseScoreXml(strFromU8(scoreData)));
          } catch (parseError) {
            reject(parseError);
          }
        },
      );
    } catch (error) {
      reject(error instanceof Error ? error : new Error("MSCZファイルの読み込みに失敗しました。"));
    }
  });
}
