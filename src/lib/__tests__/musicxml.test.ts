import { describe, expect, it } from "vitest";
import { parseMusicXml } from "../musicxml";

const musicXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>Test Piece</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Lead</part-name></score-part>
    <score-part id="P2"><part-name>Bass</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <key><fifths>1</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
      </attributes>
      <direction><sound tempo="96"/></direction>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>2</duration><tie type="start"/><voice>1</voice>
      </note>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>2</duration><tie type="stop"/><voice>1</voice>
      </note>
      <note><rest/><duration>2</duration><voice>1</voice></note>
      <note>
        <pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>
        <duration>2</duration><voice>1</voice>
      </note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>2</divisions></attributes>
      <note>
        <pitch><step>C</step><octave>3</octave></pitch>
        <duration>4</duration><voice>1</voice>
      </note>
      <note><rest/><duration>4</duration><voice>1</voice></note>
    </measure>
  </part>
</score-partwise>`;

describe("parseMusicXml", () => {
  it("converts metadata, tied notes, rests, accidentals, and multiple parts", () => {
    const result = parseMusicXml(musicXml);

    expect(result).toMatchObject({
      title: "Test Piece",
      bpm: 96,
      timeSignature: "4/4",
      keySignature: "G",
      voices: [
        { id: "1", name: "Lead" },
        { id: "2", name: "Bass" },
      ],
    });
    expect(result.abcContent).toContain("L:1/4");
    expect(result.abcContent).toContain("Q:1/4=96");
    expect(result.abcContent).toContain("G- G z F |");
    expect(result.abcContent).toContain("C,2 z2 |");
  });

  it("rejects malformed or unsupported XML documents", () => {
    expect(() => parseMusicXml("<not-xml>")).toThrow("not valid XML");
    expect(() => parseMusicXml("<score-timewise/>")).toThrow("score-partwise");
  });
});
