import { z } from "zod";

export const songSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  bpm: z.number().int().min(30).max(300),
  abc_content: z.string(),
  member_ranges: z.record(
    z.string(),
    z.object({
      memberName: z.string(),
      minMidi: z.number().int().min(0).max(127),
      maxMidi: z.number().int().min(0).max(127),
    }).refine((range) => range.minMidi <= range.maxMidi),
  ).optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export const songListSchema = z.array(songSchema);
export type Song = z.infer<typeof songSchema>;

export const sampleAbc = `X:1
T:Sunday Morning
M:4/4
L:1/4
Q:1/4=120
K:C
V:lead name="Lead" clef=treble
E G A G | E D C2 |
V:chorus1 name="Chorus 1" clef=treble
C E F E | C B, C2 |
V:chorus2 name="Chorus 2" clef=treble
G, C D C | G, G, E2 |
V:bass name="Bass" clef=bass
C,2 G,2 | A,2 G,2 |`;

export const sampleSong: Song = {
  id: "sample",
  title: "Sunday Morning",
  bpm: 120,
  abc_content: sampleAbc,
};
