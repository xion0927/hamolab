import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseMuseScoreArchive, parseMuseScoreXml } from "../musescore";

const simpleMuseScore = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.20">
  <Score>
    <Division>480</Division>
    <metaTag name="workTitle">Scale &amp; Song</metaTag>
    <Part id="1"><Staff/><trackName>Lead</trackName></Part>
    <Part id="2"><Staff/><trackName>Bass</trackName></Part>
    <Staff id="1">
      <Measure><voice>
        <KeySig><concertKey>0</concertKey></KeySig>
        <TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>
        <Tempo><tempo>2</tempo></Tempo>
        <Chord><durationType>quarter</durationType><Note><pitch>60</pitch><tpc>14</tpc></Note></Chord>
        <Chord><durationType>quarter</durationType><Note><pitch>62</pitch><tpc>16</tpc></Note></Chord>
        <Chord><durationType>quarter</durationType><Note><pitch>64</pitch><tpc>18</tpc></Note></Chord>
        <Chord><durationType>quarter</durationType><Note><pitch>65</pitch><tpc>13</tpc></Note></Chord>
      </voice></Measure>
    </Staff>
    <Staff id="2">
      <Measure><voice>
        <Rest><durationType>half</durationType><dots>1</dots></Rest>
        <Chord><durationType>eighth</durationType><Note><pitch>43</pitch><tpc>15</tpc></Note></Chord>
        <Rest><durationType>eighth</durationType></Rest>
      </voice></Measure>
    </Staff>
  </Score>
</museScore>`;

describe("parseMuseScoreXml", () => {
  it("converts MuseScore 4 score data to ABC and preserves metadata and voices", () => {
    const result = parseMuseScoreXml(simpleMuseScore);

    expect(result.title).toBe("Scale & Song");
    expect(result.bpm).toBe(120);
    expect(result.timeSignature).toBe("4/4");
    expect(result.voices.map((voice) => voice.name)).toEqual(["Lead", "Bass"]);
    expect(result.abcContent).toContain("V:1 name=\"Lead\"");
    expect(result.abcContent).toContain("V:2 name=\"Bass\"");
    expect(result.abcContent).toContain("C2 D2 E2 F2 |");
    expect(result.abcContent).toContain("z6 G,, z |");
  });

  it("rejects XML that is not a MuseScore document", () => {
    expect(() => parseMuseScoreXml("<score-partwise/>"))
      .toThrow("MSCX形式のMuseScoreファイルではありません。");
  });
});

describe("parseMuseScoreArchive", () => {
  it("extracts score.mscx from a MuseScore ZIP archive", async () => {
    const archive = zipSync({
      "score.mscx": strToU8(simpleMuseScore),
      "META-INF/container.xml": strToU8("<container/>"),
    });

    const result = await parseMuseScoreArchive(archive);

    expect(result.title).toBe("Scale & Song");
    expect(result.voices).toHaveLength(2);
  });

  it("reports archives without an MSCX score", async () => {
    const archive = zipSync({ "readme.txt": strToU8("not a score") });

    await expect(parseMuseScoreArchive(archive))
      .rejects.toThrow("MSCZ内にMSCX譜面が見つかりません。");
  });
});
