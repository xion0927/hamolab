interface AbcValidationOptions {
  timeSignature: string;
  noteLength: string;
  measureCount: number;
}

interface AbcValidationSuccess {
  ok: true;
  abc: string;
  repaired: boolean;
  issues: string[];
}

interface AbcValidationFailure {
  ok: false;
  errors: string[];
}

type AbcValidationResult = AbcValidationSuccess | AbcValidationFailure;

interface MusicEvent {
  text: string;
  base: string;
  units: number;
  tupletFactor: number;
  isNote: boolean;
}

interface ParsedMeasures {
  measures: MusicEvent[][];
}

const epsilon = 1e-8;
const barPattern = /^(?::\|:?|\|+:?|\|\]|\[\|)/;
const notePattern =
  /^(?:(?:\^{1,2}|_{1,2}|=)?[A-Ga-gzZxX][,']*|\[[A-Ga-gzZxX^_=,']+\])(?:\d+\/\d+|\d+|\/+\d*)?/;

function parseRatio(value: string): number | undefined {
  const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value);
  const numerator = Number(match?.[1]);
  const denominator = Number(match?.[2]);
  if (!match || numerator <= 0 || denominator <= 0) return undefined;
  return numerator / denominator;
}

function measureLengthInUnits(
  timeSignature: string,
  noteLength: string,
): number | undefined {
  const meter = timeSignature.trim().toUpperCase();
  const meterRatio = meter === "C"
    ? 1
    : meter === "C|"
      ? 1
      : parseRatio(meter);
  const noteRatio = parseRatio(noteLength);
  if (meterRatio === undefined || noteRatio === undefined) return undefined;
  if (meter === "C") return 4 / (noteRatio * 4);
  if (meter === "C|") return 2 / (noteRatio * 2);

  const [numeratorText, denominatorText] = meter.split("/");
  const numerator = Number(numeratorText);
  const denominator = Number(denominatorText);
  return numerator / denominator / noteRatio;
}

function parseDuration(suffix: string): number | undefined {
  if (!suffix) return 1;
  const match = /^(\d+)?(\/+)?(\d+)?$/.exec(suffix);
  if (!match) return undefined;
  const numerator = Number(match[1] ?? 1);
  const slashCount = match[2]?.length ?? 0;
  const denominator = match[3]
    ? Number(match[3])
    : slashCount > 0
      ? 2 ** slashCount
      : 1;
  if (numerator <= 0 || denominator <= 0) return undefined;
  return numerator / denominator;
}

function durationSuffix(duration: number): string | undefined {
  if (Math.abs(duration - 1) <= epsilon) return "";
  for (let denominator = 1; denominator <= 4096; denominator *= 2) {
    const numerator = Math.round(duration * denominator);
    if (numerator > 0 && Math.abs(numerator / denominator - duration) <= epsilon) {
      if (denominator === 1) return String(numerator);
      return numerator === 1 ? `/${denominator}` : `${numerator}/${denominator}`;
    }
  }
  for (let denominator = 3; denominator <= 1024; denominator++) {
    const numerator = Math.round(duration * denominator);
    if (numerator > 0 && Math.abs(numerator / denominator - duration) <= epsilon) {
      return `${numerator}/${denominator}`;
    }
  }
  return undefined;
}

function tokenizeMeasures(music: string): ParsedMeasures | string {
  const measures: MusicEvent[][] = [];
  let events: MusicEvent[] = [];
  let position = 0;
  let tupletFactor = 1;
  let tupletRemaining = 0;

  while (position < music.length) {
    const remainder = music.slice(position);
    const whitespace = /^\s+/.exec(remainder);
    if (whitespace) {
      position += whitespace[0].length;
      continue;
    }

    const bar = barPattern.exec(remainder);
    if (bar) {
      if (tupletRemaining > 0) return "A tuplet is incomplete at a bar line.";
      if (events.length > 0 || measures.length > 0) {
        measures.push(events);
        events = [];
      }
      position += bar[0].length;
      continue;
    }

    const tuplet = /^\((\d+)(?::(\d+))?(?::(\d+))?/.exec(remainder);
    if (tuplet?.[1]) {
      const count = Number(tuplet[1]);
      const defaultInTimeOf: Readonly<Record<number, number>> = {
        2: 3, 3: 2, 4: 3, 5: 2, 6: 2, 7: 2, 8: 3, 9: 2,
      };
      const inTimeOf = Number(tuplet[2] ?? defaultInTimeOf[count] ?? count);
      tupletFactor = inTimeOf / count;
      tupletRemaining = Number(tuplet[3] ?? count);
      if (count < 2 || inTimeOf <= 0 || tupletRemaining < 1) {
        return "A tuplet marker is invalid.";
      }
      events.push({
        text: tuplet[0],
        base: tuplet[0],
        units: 0,
        tupletFactor: 1,
        isNote: false,
      });
      position += tuplet[0].length;
      continue;
    }

    if (remainder.startsWith("(") || remainder.startsWith("-") || remainder.startsWith(")")) {
      const text = remainder[0] ?? "";
      events.push({ text, base: text, units: 0, tupletFactor: 1, isNote: false });
      position += text.length;
      continue;
    }

    const note = notePattern.exec(remainder);
    if (!note) return `Unexpected ABC syntax at character ${position + 1}.`;

    const text = note[0];
    const suffixMatch = /(?:\d+\/\d+|\d+|\/+\d*)$/.exec(text);
    const suffix = suffixMatch?.[0] ?? "";
    const base = text.slice(0, text.length - suffix.length);
    const duration = parseDuration(suffix);
    if (duration === undefined) return `Invalid note duration "${text}".`;

    events.push({
      text,
      base,
      units: duration * (tupletRemaining > 0 ? tupletFactor : 1),
      tupletFactor: tupletRemaining > 0 ? tupletFactor : 1,
      isNote: true,
    });
    if (tupletRemaining > 0) {
      tupletRemaining -= 1;
      if (tupletRemaining === 0) tupletFactor = 1;
    }
    position += text.length;
  }

  if (tupletRemaining > 0) return "A tuplet is incomplete at the end of the ABC.";
  if (events.length > 0) measures.push(events);
  return { measures };
}

function totalDuration(events: MusicEvent[]): number {
  return events.reduce((total, event) => total + event.units, 0);
}

function addRest(events: MusicEvent[], duration: number): boolean {
  const suffix = durationSuffix(duration);
  if (suffix === undefined) return false;
  events.push({
    text: `z${suffix}`,
    base: "z",
    units: duration,
    tupletFactor: 1,
    isNote: true,
  });
  return true;
}

function trimMeasure(events: MusicEvent[], target: number): boolean {
  let excess = totalDuration(events) - target;
  if (excess <= epsilon) return true;

  for (let index = events.length - 1; index >= 0 && excess > epsilon; index--) {
    const event = events[index];
    if (!event || !event.isNote) {
      if (event) events.splice(index, 1);
      continue;
    }
    if (event.units <= excess + epsilon) {
      excess -= event.units;
      events.splice(index, 1);
      continue;
    }

    const remainingUnits = event.units - excess;
    const suffix = durationSuffix(remainingUnits / event.tupletFactor);
    if (suffix === undefined) return false;
    event.text = `${event.base}${suffix}`;
    event.units = remainingUnits;
    excess = 0;
  }

  while (events.length > 0 && !events[events.length - 1]?.isNote) events.pop();
  return excess <= epsilon;
}

function serializeMeasure(events: MusicEvent[]): string {
  return `${events.map((event) => event.text).join(" ")} |`;
}

export function validateAndRepairAbc(
  abc: string,
  options: AbcValidationOptions,
): AbcValidationResult {
  const targetUnits = measureLengthInUnits(options.timeSignature, options.noteLength);
  if (
    targetUnits === undefined
    || !Number.isFinite(targetUnits)
    || targetUnits <= 0
    || !Number.isInteger(options.measureCount)
    || options.measureCount < 1
  ) {
    return { ok: false, errors: ["Time signature, note length, or measure count is invalid."] };
  }

  const lines = abc.split(/\r?\n/);
  const lyrics = lines.filter((line) => /^\s*w:/.test(line));
  const music = lines
    .filter((line) => !/^\s*(?:%|w:)/.test(line))
    .join(" ");
  const parsed = tokenizeMeasures(music);
  if (typeof parsed === "string") return { ok: false, errors: [parsed] };

  const measures = [...parsed.measures];
  const issues: string[] = [];
  if (measures.length !== options.measureCount) {
    issues.push(
      `Measure count was ${measures.length}; adjusted to ${options.measureCount}.`,
    );
    if (measures.length > options.measureCount) {
      measures.length = options.measureCount;
    } else {
      while (measures.length < options.measureCount) {
        measures.push([]);
      }
    }
  }

  for (const [index, measure] of measures.entries()) {
    const duration = totalDuration(measure);
    if (Math.abs(duration - targetUnits) <= epsilon) continue;
    if (measure.some((event) => /^\(\d/.test(event.text))) {
      return {
        ok: false,
        errors: [`Measure ${index + 1} needs duration repair, but tuplets prevent a safe correction.`],
      };
    }

    if (duration < targetUnits) {
      const missing = targetUnits - duration;
      if (!addRest(measure, missing)) {
        return {
          ok: false,
          errors: [`Measure ${index + 1} is short by an unrepresentable duration (${missing}).`],
        };
      }
      issues.push(`Measure ${index + 1} was short; appended a rest.`);
    } else {
      if (!trimMeasure(measure, targetUnits)) {
        return {
          ok: false,
          errors: [`Measure ${index + 1} could not be trimmed to the required duration.`],
        };
      }
      issues.push(`Measure ${index + 1} exceeded the duration; truncated its ending.`);
    }
  }

  const repairedMusic = measures.map(serializeMeasure).join(" ");
  return {
    ok: true,
    abc: [repairedMusic, ...lyrics].filter(Boolean).join("\n"),
    repaired: issues.length > 0,
    issues,
  };
}
