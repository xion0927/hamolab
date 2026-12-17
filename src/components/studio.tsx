"use client";

import abcjs from "abcjs";
import {
  CircleStop,
  Check,
  Disc3,
  FileUp,
  LoaderCircle,
  ListMusic,
  Minus,
  Music2,
  Pencil,
  Play,
  Plus,
  Save,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  WandSparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseMusicXml } from "@/lib/musicxml";
import { parseMuseScoreArchive, parseMuseScoreXml } from "@/lib/musescore";
import {
  appendAbcMeasure,
  arrangementModes,
  arrangementPartNames,
  countAbcMeasures,
  extractVoiceMeasureRange,
  generatedArrangementSchema,
  mergeArrangementIntoAbc,
  parseSections,
  writeSectionMarkers,
  type ArrangementSection,
} from "@/lib/sections";
import { sampleSong, songListSchema, songSchema, type Song } from "@/lib/song";
import { getSupabaseClient } from "@/lib/supabase";
import {
  findRangeViolations,
  getAbcVoices,
  getDefaultMemberRange,
  midiToPitchName,
  standardMemberRanges,
  type AbcVoice,
  type MemberRange,
} from "@/lib/vocalRange";
import {
  voiceChordProgression,
  type ArrangementBlueprintMeasure,
} from "@/lib/voicingEngine";

const storageKey = "hamolab.songs.v1";
const parts = [
  { id: "lead", name: "Lead", range: "C4 — G5" },
  { id: "top", name: "C1 / Top", range: "G3 — G5" },
  { id: "second", name: "C2 / 2nd", range: "E3 — E5" },
  { id: "third", name: "C3 / 3rd", range: "C3 — C5" },
  { id: "bass", name: "Bass", range: "C2 — E4" },
] as const;

type SaveState = "saved" | "dirty" | "saving" | "error";
type PartId = (typeof parts)[number]["id"];
type StorageMode = "local" | "supabase";

interface RangeVoiceRow {
  id: string;
  name: string;
}

interface SupabaseErrorDetails {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

function createDefaultRanges(): Record<string, MemberRange> {
  return Object.fromEntries(
    Object.entries(standardMemberRanges).map(([name, range]) => [name, { ...range }]),
  );
}

function presetForVoice(voice: AbcVoice): string | undefined {
  const identity = `${voice.name} ${voice.id}`.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/\b(lead|melody)\b/.test(identity)) return "Lead";
  if (/\b(top|soprano)\b/.test(identity)) return "Top";
  if (/\b(2nd|second|alto)\b/.test(identity)) return "2nd";
  if (/\b(3rd|third|baritone)\b/.test(identity)) return "3rd";
  if (/\bbass\b/.test(identity)) return "Bass";
  if (/\b(vp|vocal percussion)\b/.test(identity)) return "VP";
  return undefined;
}

function buildRangeRows(voices: AbcVoice[]): RangeVoiceRow[] {
  const assignedVoiceIds = new Set<string>();
  const standardRows = Object.keys(standardMemberRanges).map((name) => {
    const voice = voices.find(
      (candidate) => !assignedVoiceIds.has(candidate.id) && presetForVoice(candidate) === name,
    );
    if (voice) assignedVoiceIds.add(voice.id);
    return { id: voice?.id ?? name, name: voice?.name ?? name };
  });
  const extraRows = voices
    .filter((voice) => !assignedVoiceIds.has(voice.id))
    .map((voice) => ({ id: voice.id, name: voice.name }));
  return [...standardRows, ...extraRows];
}

function isMissingMemberRangesColumn(error: SupabaseErrorDetails): boolean {
  const message = [error.message, error.details, error.hint].filter(Boolean).join(" ").toLowerCase();
  return (error.code === "42703" || error.code === "PGRST204")
    && message.includes("member_ranges");
}

function readLocalSongs(): Song[] {
  const stored = window.localStorage.getItem(storageKey);
  if (!stored) return [sampleSong];

  const parsed = songListSchema.safeParse(JSON.parse(stored));
  if (!parsed.success) {
    throw new Error("保存済み楽曲データを読み込めません。ローカル保存を確認してください。");
  }
  return parsed.data.length > 0 ? parsed.data : [sampleSong];
}

function writeLocalSong(song: Song): void {
  const localSongs = readLocalSongs();
  const nextSongs = [song, ...localSongs.filter((existing) => existing.id !== song.id)];
  window.localStorage.setItem(storageKey, JSON.stringify(nextSongs));
}

function removeLocalSong(songId: string): void {
  const stored = window.localStorage.getItem(storageKey);
  if (!stored) return;

  const parsed = songListSchema.safeParse(JSON.parse(stored));
  if (!parsed.success) {
    throw new Error("保存済み楽曲データを読み込めません。ローカル保存を確認してください。");
  }
  const remainingSongs = parsed.data.filter((song) => song.id !== songId);
  if (remainingSongs.length > 0) {
    window.localStorage.setItem(storageKey, JSON.stringify(remainingSongs));
  } else {
    window.localStorage.removeItem(storageKey);
  }
}

interface PersistSongResult {
  song: Song;
  storageMode: StorageMode;
}

async function persistSong(
  song: Song,
  storageMode: StorageMode,
  insertOnly = false,
): Promise<PersistSongResult> {
  const client = getSupabaseClient();
  if (client && storageMode !== "local") {
    const payload = {
      id: song.id,
      title: song.title,
      bpm: song.bpm,
      abc_content: song.abc_content,
      member_ranges: song.member_ranges ?? {},
      updated_at: song.updated_at ?? new Date().toISOString(),
    };
    const result = insertOnly
      ? await client
          .from("songs")
          .insert(payload)
          .select("id,title,bpm,abc_content,member_ranges,created_at,updated_at")
          .single()
      : await client
          .from("songs")
          .upsert(payload, { onConflict: "id" })
          .select("id,title,bpm,abc_content,member_ranges,created_at,updated_at")
          .single();

    if (result.error && isMissingMemberRangesColumn(result.error)) {
      writeLocalSong(song);
      return { song, storageMode: "local" };
    }
    if (result.error) throw new Error(`Supabase 保存失敗: ${result.error.message}`);
    const parsed = songSchema.safeParse(result.data);
    if (!parsed.success) throw new Error("Supabase から不正な楽曲データが返されました。");
    return { song: parsed.data, storageMode: "supabase" };
  }

  writeLocalSong(song);
  return { song, storageMode: "local" };
}

function withTempo(abc: string, bpm: number): string {
  const tempoLine = `Q:1/4=${bpm}`;
  if (/^Q:.*$/m.test(abc)) return abc.replace(/^Q:.*$/m, tempoLine);
  return abc.replace(/^(K:.*)$/m, `$1\n${tempoLine}`);
}

export function Studio() {
  const scoreRef = useRef<HTMLDivElement>(null);
  const scoreFileInputRef = useRef<HTMLInputElement>(null);
  const synthRef = useRef<abcjs.MidiBuffer | null>(null);
  const timingRef = useRef<abcjs.TimingCallbacks | null>(null);
  const arrangementUndoRef = useRef<string | null>(null);
  const [songs, setSongs] = useState<Song[]>([sampleSong]);
  const [activeId, setActiveId] = useState(sampleSong.id);
  const [title, setTitle] = useState(sampleSong.title);
  const [bpm, setBpm] = useState(sampleSong.bpm);
  const [bpmText, setBpmText] = useState(String(sampleSong.bpm));
  const [abcContent, setAbcContent] = useState(sampleSong.abc_content);
  const abcContentRef = useRef(abcContent);
  const [activeSectionId, setActiveSectionId] = useState("section-1");
  const [chordPlansBySection, setChordPlansBySection] = useState<Record<string, string[]>>({});
  const [isGeneratingArrangement, setIsGeneratingArrangement] = useState(false);
  const [canUndoArrangement, setCanUndoArrangement] = useState(false);
  const [memberRanges, setMemberRanges] = useState<Record<string, MemberRange>>(createDefaultRanges);
  const [saveState, setSaveState] = useState<SaveState>("dirty");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingSongs, setIsLoadingSongs] = useState(true);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [savingProjectNameId, setSavingProjectNameId] = useState<string | null>(null);
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [storageMode, setStorageMode] = useState<StorageMode>("supabase");
  const [activeLowerPanel, setActiveLowerPanel] = useState<"mixer" | "ranges">("mixer");
  const [isDraggingScoreFile, setIsDraggingScoreFile] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [renderError, setRenderError] = useState("");
  const [partVolumes, setPartVolumes] = useState<Record<PartId, number>>({
    lead: 82,
    top: 68,
    second: 62,
    third: 58,
    bass: 76,
  });
  const [mutedParts, setMutedParts] = useState<PartId[]>([]);
  const abcVoices = useMemo(() => getAbcVoices(abcContent), [abcContent]);
  const visibleMixerParts = useMemo(
    () => parts.filter((part) => abcVoices.some((voice) => {
      const identity = `${voice.name} ${voice.id}`.toLowerCase();
      if (part.id === "lead") return /\b(lead|melody)\b/.test(identity);
      if (part.id === "top") return /\b(top|soprano|c1|chorus\s*1)\b/.test(identity);
      if (part.id === "second") return /\b(2nd|second|alto|c2|chorus\s*2)\b/.test(identity);
      if (part.id === "third") return /\b(3rd|third|baritone|c3|chorus\s*3)\b/.test(identity);
      return /\bbass\b/.test(identity);
    })),
    [abcVoices],
  );
  const sections = useMemo(() => parseSections(abcContent), [abcContent]);
  const activeSection = sections.find((section) => section.id === activeSectionId) ?? sections[0];
  const rangeRows = useMemo(() => buildRangeRows(abcVoices), [abcVoices]);
  const rangeViolations = useMemo(
    () => findRangeViolations(abcContent, memberRanges),
    [abcContent, memberRanges],
  );

  useEffect(() => {
    abcContentRef.current = abcContent;
  }, [abcContent]);

  const stopPlayback = useCallback(() => {
    timingRef.current?.stop();
    synthRef.current?.stop();
    timingRef.current = null;
    synthRef.current = null;
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    let active = true;
    async function loadSongs() {
      try {
        const client = getSupabaseClient();
        if (client) {
          const { data, error } = await client
            .from("songs")
            .select("id,title,bpm,abc_content,member_ranges,created_at,updated_at")
            .order("updated_at", { ascending: false });
          if (error && isMissingMemberRangesColumn(error)) {
            const localSongs = readLocalSongs();
            if (active) {
              setSongs(localSongs);
              setStorageMode("local");
              setStatusMessage("member_ranges 未適用のため、このブラウザーに保存します");
            }
            return;
          }
          if (error) throw new Error(`Supabase 読み込み失敗: ${error.message}`);
          const parsed = songListSchema.safeParse(data);
          if (!parsed.success) throw new Error("Supabase の楽曲データ形式が正しくありません。");
          if (active) {
            if (parsed.data.length > 0) setSongs(parsed.data);
            setStorageMode("supabase");
            setStatusMessage("Supabase に接続中");
          }
        } else {
          const localSongs = readLocalSongs();
          if (active) {
            setSongs(localSongs);
            setStorageMode("local");
            setStatusMessage("ローカル保存");
          }
        }
      } catch (error) {
        if (active) {
          setStatusMessage(error instanceof Error ? error.message : "楽曲の読み込みに失敗しました。");
        }
      } finally {
        if (active) setIsLoadingSongs(false);
      }
    }

    void loadSongs();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const host = scoreRef.current;
    if (!host) return;

    stopPlayback();
    try {
      host.replaceChildren();
      const tunes = abcjs.renderAbc(host, withTempo(abcContent, bpm), {
        responsive: "resize",
        add_classes: true,
        selectionColor: "#53677f",
      });
      const tune = tunes[0];
      if (!tune) throw new Error("ABC 記法から楽譜を生成できませんでした。");
      timingRef.current = new abcjs.TimingCallbacks(tune, {
        eventCallback: (event) => {
          host.querySelectorAll(".abcjs-note-playing").forEach((note) => {
            note.classList.remove("abcjs-note-playing");
          });
          event?.elements?.flat().forEach((element) => {
            element.classList.add("abcjs-note-playing");
          });
        },
      });
    } catch (error) {
      host.replaceChildren();
      setRenderError(error instanceof Error ? error.message : "楽譜の描画に失敗しました。");
    }

    return () => {
      timingRef.current?.stop();
      synthRef.current?.stop();
    };
  }, [abcContent, bpm, stopPlayback]);

  useEffect(() => {
    const host = scoreRef.current;
    if (!host) return;
    host.querySelectorAll(".abcjs-range-warning").forEach((element) => {
      element.classList.remove("abcjs-range-warning");
    });
    for (const violation of rangeViolations) {
      const selector = `.abcjs-v${violation.voiceIndex}.abcjs-m${violation.measure - 1}.abcjs-n${violation.noteIndex}`;
      host.querySelectorAll(selector).forEach((element) => {
        element.classList.add("abcjs-range-warning");
      });
    }
  }, [rangeViolations]);

  const markDirty = () => setSaveState("dirty");

  const undoArrangement = () => {
    const previousAbc = arrangementUndoRef.current;
    if (!previousAbc) return;
    arrangementUndoRef.current = null;
    setCanUndoArrangement(false);
    setAbcContent(previousAbc);
    setRenderError("");
    setSaveState("dirty");
    setStatusMessage("編曲前の状態に戻しました。");
  };

  const updateSection = (
    sectionId: string,
    patch: Partial<Pick<ArrangementSection, "name" | "startMeasure" | "endMeasure" | "mode" | "parts">>,
  ) => {
    const updated = sections.map((section) =>
      section.id === sectionId ? { ...section, ...patch } : section,
    );
    setAbcContent(writeSectionMarkers(abcContent, updated));
    markDirty();
  };

  const addOrSplitSection = () => {
    if (!activeSection) return;
    let updated = [...sections];
    let newIndex = sections.findIndex((section) => section.id === activeSection.id) + 1;
    if (activeSection.endMeasure - activeSection.startMeasure >= 1) {
      const midpoint = Math.floor((activeSection.startMeasure + activeSection.endMeasure) / 2);
      updated = updated.flatMap((section) => section.id === activeSection.id
        ? [
            { ...section, endMeasure: midpoint },
            {
              ...section,
              id: "",
              name: `${section.name} 2`,
              startMeasure: midpoint + 1,
            },
          ]
        : [section]);
    } else {
      const extendedAbc = appendAbcMeasure(abcContent);
      const nextMeasure = countAbcMeasures(extendedAbc);
      newIndex = updated.length;
      updated.push({
        ...activeSection,
        id: "",
        name: `Section ${sections.length + 1}`,
        startMeasure: nextMeasure,
        endMeasure: nextMeasure,
      });
      setAbcContent(extendedAbc);
    }
    updated = updated.map((section, index) => ({ ...section, id: `section-${index + 1}` }));
    setActiveSectionId(`section-${newIndex + 1}`);
    setAbcContent((current) => writeSectionMarkers(current, updated));
    markDirty();
  };

  const generateArrangement = async (section: ArrangementSection) => {
    if (section.parts.length === 0) {
      setStatusMessage("編曲するパートを1つ以上選択してください。");
      return;
    }
    const sourceAbc = abcContent;
    const leadVoice = abcVoices.find((voice) => /\b(lead|melody)\b/i.test(`${voice.name} ${voice.id}`))
      ?? abcVoices[0];
    if (!leadVoice) {
      setStatusMessage("Lead の ABC ボイスが見つかりません。");
      return;
    }
    let leadAbc: string;
    try {
      leadAbc = extractVoiceMeasureRange(
        sourceAbc,
        leadVoice.name,
        section.startMeasure,
        section.endMeasure,
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Lead の小節を取得できません。");
      return;
    }

    const targetParts = section.parts.map((name) => {
      const voice = abcVoices.find((candidate) =>
        candidate.name.toLowerCase() === name.toLowerCase()
          || candidate.id.toLowerCase() === name.toLowerCase()
          || presetForVoice(candidate) === name,
      );
      const range = memberRanges[voice?.id ?? name]
        ?? memberRanges[voice?.name ?? name]
        ?? getDefaultMemberRange(name, voice?.id);
      return {
        name,
        minNote: midiToPitchName(range.minMidi),
        maxNote: midiToPitchName(range.maxMidi),
      };
    });

    const meter = /^M:\s*([^\s]+)/m.exec(sourceAbc)?.[1] ?? "4/4";
    const noteLength = /^L:\s*(\d+\s*\/\s*\d+)/m.exec(sourceAbc)?.[1]?.replace(/\s/g, "") ?? "1/8";
    const key = /^K:\s*([^\s]+)/m.exec(sourceAbc)?.[1] ?? "C";
    setIsGeneratingArrangement(true);
    setStatusMessage(`${section.name} のアカペラ編曲を生成中…`);
    try {
      const response = await fetch("/api/arrange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadAbc,
          timeSignature: meter,
          noteLength,
          keySignature: key,
          bpm,
          mode: section.mode,
          measureCount: section.endMeasure - section.startMeasure + 1,
          parts: targetParts,
        }),
      });
      const responseBody: unknown = await response.json();
      if (!response.ok) {
        const errorMessage = typeof responseBody === "object"
          && responseBody !== null
          && "error" in responseBody
          && typeof responseBody.error === "string"
          ? responseBody.error
          : "AI編曲に失敗しました。";
        const errorDetails = typeof responseBody === "object"
          && responseBody !== null
          && "details" in responseBody
          && typeof responseBody.details === "string"
          ? ` ${responseBody.details.slice(0, 240)}`
          : "";
        throw new Error(`${errorMessage}${errorDetails}`);
      }
      const parsedArrangement = generatedArrangementSchema.safeParse(responseBody);
      if (!parsedArrangement.success) {
        throw new Error("AI編曲の応答形式が正しくありません。");
      }
      setChordPlansBySection((current) => ({
        ...current,
        [section.id]: parsedArrangement.data.chords.map((item) => item.chord),
      }));
      if (abcContentRef.current !== sourceAbc) {
        throw new Error("生成中に楽譜が変更されたため、結果を反映しませんでした。");
      }
      const mergedAbc = mergeArrangementIntoAbc(sourceAbc, section, parsedArrangement.data);
      arrangementUndoRef.current = sourceAbc;
      setCanUndoArrangement(true);
      setAbcContent(writeSectionMarkers(mergedAbc, sections));
      setRenderError("");
      setActiveLowerPanel("ranges");
      setSaveState("dirty");
      setStatusMessage(`${section.name} の編曲を反映しました。音域警告を確認してください。`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "AI編曲に失敗しました。");
    } finally {
      setIsGeneratingArrangement(false);
    }
  };

  const revoiceFromChords = (section: ArrangementSection) => {
    const chordPlan = chordPlansBySection[section.id]
      ?? Array.from({ length: section.endMeasure - section.startMeasure + 1 }, () => "C");
    if (chordPlan.length !== section.endMeasure - section.startMeasure + 1) {
      setStatusMessage("コード進行の小節数がセクションと一致しません。");
      return;
    }
    const leadVoice = abcVoices.find((voice) =>
      /\b(lead|melody)\b/i.test(`${voice.name} ${voice.id}`),
    ) ?? abcVoices[0];
    if (!leadVoice) {
      setStatusMessage("Lead の ABC ボイスが見つかりません。");
      return;
    }
    try {
      const leadAbc = extractVoiceMeasureRange(
        abcContent,
        leadVoice.name,
        section.startMeasure,
        section.endMeasure,
      );
      const meter = /^M:\s*([^\s]+)/m.exec(abcContent)?.[1] ?? "4/4";
      const noteLength = /^L:\s*(\d+\s*\/\s*\d+)/m.exec(abcContent)?.[1]?.replace(/\s/g, "") ?? "1/8";
      const key = /^K:\s*([^\s]+)/m.exec(abcContent)?.[1] ?? "C";
      const parts = section.parts.map((name) => {
        const voice = abcVoices.find((candidate) =>
          candidate.name.toLowerCase() === name.toLowerCase()
            || candidate.id.toLowerCase() === name.toLowerCase()
            || presetForVoice(candidate) === name,
        );
        const range = memberRanges[voice?.id ?? name]
          ?? memberRanges[voice?.name ?? name]
          ?? getDefaultMemberRange(name, voice?.id);
        return {
          name,
          minMidi: range.minMidi,
          maxMidi: range.maxMidi,
        };
      });
      const measures: ArrangementBlueprintMeasure[] = chordPlan.map((chord) => ({
        chord: chord.trim() || "C",
        rhythmPreset: "whole",
        syllables: ["oo"],
        bassSyllables: ["bom"],
      }));
      const revoiced = voiceChordProgression({
        measures,
        parts,
        leadAbc,
        keySignature: key,
        timeSignature: meter,
        noteLength,
        mode: section.mode,
      });
      arrangementUndoRef.current = abcContent;
      setCanUndoArrangement(true);
      setAbcContent(writeSectionMarkers(
        mergeArrangementIntoAbc(abcContent, section, revoiced),
        sections,
      ));
      setSaveState("dirty");
      setRenderError("");
      setActiveLowerPanel("ranges");
      setStatusMessage(`${section.name} をコード進行から即座に再ボイシングしました。`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "再ボイシングに失敗しました。");
    }
  };

  const selectSong = (song: Song) => {
    stopPlayback();
    arrangementUndoRef.current = null;
    setCanUndoArrangement(false);
    setRenderError("");
    setActiveId(song.id);
    setTitle(song.title);
    setBpm(song.bpm);
    setBpmText(String(song.bpm));
    setAbcContent(song.abc_content);
    setActiveSectionId("section-1");
    setMemberRanges(song.member_ranges ?? createDefaultRanges());
    setSaveState("saved");
    setStatusMessage("");
  };

  const createSong = async () => {
    setSaveState("saving");
    setStatusMessage("プロジェクトを作成中…");
    const now = new Date().toISOString();
    const candidate: Song = {
      id: crypto.randomUUID(),
      title: "Untitled Arrangement",
      bpm: 120,
      abc_content: sampleSong.abc_content.replace(/^T:.*$/m, "T:Untitled Arrangement"),
      member_ranges: createDefaultRanges(),
      updated_at: now,
    };

    try {
      const result = await persistSong(candidate, storageMode, true);
      setStorageMode(result.storageMode);
      setSongs((current) => [
        result.song,
        ...current.filter((song) => song.id !== result.song.id),
      ]);
      stopPlayback();
      arrangementUndoRef.current = null;
      setCanUndoArrangement(false);
      setRenderError("");
      setActiveId(result.song.id);
      setTitle(result.song.title);
      setBpm(result.song.bpm);
      setBpmText(String(result.song.bpm));
      setAbcContent(result.song.abc_content);
      setActiveSectionId("section-1");
      setMemberRanges(result.song.member_ranges ?? createDefaultRanges());
      setSaveState("saved");
      setStatusMessage(
        result.storageMode === "local"
          ? "ローカルに新しいプロジェクトを追加しました"
          : "新しいプロジェクトを作成しました",
      );
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : "プロジェクトの作成に失敗しました。");
    }
  };

  const removeProject = async (song: Song) => {
    if (song.id === sampleSong.id) return;
    if (!window.confirm(`「${song.title}」を削除しますか？この操作は取り消せません。`)) return;

    setDeletingProjectId(song.id);
    setStatusMessage("プロジェクトを削除中…");
    try {
      const client = getSupabaseClient();
      if (client && storageMode !== "local") {
        const { error } = await client.from("songs").delete().eq("id", song.id);
        if (error) throw new Error(`Supabase 削除失敗: ${error.message}`);
      } else {
        removeLocalSong(song.id);
      }

      const remainingSongs = songs.filter((existing) => existing.id !== song.id);
      const visibleSongs = remainingSongs.length > 0 ? remainingSongs : [sampleSong];
      setSongs(visibleSongs);
      if (activeId === song.id) {
        const nextSong = visibleSongs[0];
        if (nextSong) selectSong(nextSong);
      }
      setStatusMessage("プロジェクトを削除しました");
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "プロジェクトの削除に失敗しました。");
    } finally {
      setDeletingProjectId(null);
    }
  };

  const beginProjectRename = (song: Song) => {
    setRenamingProjectId(song.id);
    setProjectNameDraft(song.title);
  };

  const saveProjectName = async (song: Song) => {
    const newTitle = projectNameDraft.trim();
    if (!newTitle) {
      setStatusMessage("プロジェクト名を入力してください。");
      return;
    }
    if (newTitle === song.title) {
      setRenamingProjectId(null);
      setStatusMessage("");
      return;
    }

    setSavingProjectNameId(song.id);
    setStatusMessage("プロジェクト名を保存中…");
    try {
      const result = await persistSong(
        { ...song, title: newTitle, updated_at: new Date().toISOString() },
        storageMode,
      );
      setStorageMode(result.storageMode);
      setSongs((current) =>
        current.map((existing) => existing.id === song.id ? result.song : existing),
      );
      if (activeId === song.id) setTitle(result.song.title);
      setRenamingProjectId(null);
      setStatusMessage("プロジェクト名を変更しました");
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "プロジェクト名の変更に失敗しました。");
    } finally {
      setSavingProjectNameId(null);
    }
  };

  const importScoreFile = async (file: File) => {
    const fileName = file.name.toLowerCase();
    const isMscz = fileName.endsWith(".mscz");
    const isMscx = fileName.endsWith(".mscx");
    const isMusicXml = fileName.endsWith(".musicxml") || fileName.endsWith(".xml");
    if (!isMscz && !isMscx && !isMusicXml) {
      setStatusMessage("MSCZ / MSCX または MusicXML ファイルを選択してください。");
      return;
    }
    const maxFileSize = isMscz ? 50 * 1024 * 1024 : isMscx ? 25 * 1024 * 1024 : 10 * 1024 * 1024;
    if (file.size > maxFileSize) {
      setStatusMessage(`ファイルサイズは${Math.round(maxFileSize / (1024 * 1024))}MB以下にしてください。`);
      return;
    }

    try {
      const imported = isMscz
        ? await parseMuseScoreArchive(new Uint8Array(await file.arrayBuffer()))
        : isMscx
          ? parseMuseScoreXml(await file.text())
          : parseMusicXml(await file.text());
      stopPlayback();
      arrangementUndoRef.current = null;
      setCanUndoArrangement(false);
      setActiveId("new");
      setTitle(imported.title);
      setBpm(imported.bpm);
      setBpmText(String(imported.bpm));
      setAbcContent(imported.abcContent);
      setActiveSectionId("section-1");
      setMemberRanges(createDefaultRanges());
      setRenderError("");
      setSaveState("dirty");
      setActiveLowerPanel("ranges");
      setStatusMessage(
        `${file.name} を読み込みました · ${imported.voices.length}パート / ${imported.timeSignature} / ${imported.keySignature}`,
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "楽譜ファイルの読み込みに失敗しました。");
    } finally {
      if (scoreFileInputRef.current) scoreFileInputRef.current.value = "";
    }
  };

  const handleScoreFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void importScoreFile(file);
  };

  const saveSong = async () => {
    setSaveState("saving");
    setStatusMessage("");
    const now = new Date().toISOString();
    const candidate: Song = {
      id: activeId === "sample" || activeId === "new" ? crypto.randomUUID() : activeId,
      title: title.trim() || "Untitled Arrangement",
      bpm,
      abc_content: abcContent,
      member_ranges: memberRanges,
      updated_at: now,
    };

    try {
      const result = await persistSong(candidate, storageMode);
      const savedSong = result.song;
      setStorageMode(result.storageMode);

      setSongs((current) => [
        savedSong,
        ...current.filter((song) => song.id !== savedSong.id),
      ]);
      setActiveId(savedSong.id);
      setTitle(savedSong.title);
      setSaveState("saved");
      if (result.storageMode === "local") setStatusMessage("このブラウザに保存しました");
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : "保存に失敗しました。");
    }
  };

  const startPlayback = async () => {
    const tune = abcjs.parseOnly(withTempo(abcContent, bpm))[0];
    if (!tune) {
      setStatusMessage("再生できる ABC 記法がありません。");
      return;
    }
    const synth = new abcjs.synth.CreateSynth();
    try {
      const voiceVolumes = Object.values(partVolumes);
      await synth.init({
        visualObj: tune,
        options: {
          qpm: bpm,
          onEnded: () => {
            timingRef.current?.stop();
            timingRef.current = null;
            synthRef.current = null;
            setIsPlaying(false);
          },
          voicesOff: parts.flatMap((part, index) =>
            mutedParts.includes(part.id) ? [index] : [],
          ),
          sequenceCallback: (tracks) =>
            tracks.map((track, index) =>
              track.map((note) => ({
                ...note,
                volume: note.volume * ((voiceVolumes[index] ?? 100) / 100),
              })),
            ),
        },
      });
      await synth.prime();
      synthRef.current = synth;
      timingRef.current?.start();
      synth.start();
      setIsPlaying(true);
      setStatusMessage("");
    } catch (error) {
      synth.stop();
      setIsPlaying(false);
      setStatusMessage(error instanceof Error ? error.message : "音声の初期化に失敗しました。");
    }
  };

  const toggleMute = (partId: PartId) => {
    setMutedParts((current) =>
      current.includes(partId)
        ? current.filter((id) => id !== partId)
        : [...current, partId],
    );
  };

  const saveLabel =
    saveState === "saving"
      ? "保存中"
      : saveState === "saved"
        ? "保存済み"
        : saveState === "error"
          ? "保存エラー"
          : "未保存";

  return (
    <main className="flex h-screen min-h-[600px] flex-col overflow-hidden bg-[#f4f4f2]">
      <header className="flex h-12 shrink-0 items-center gap-4 border-b border-zinc-200 bg-white px-4">
        <div className="flex w-[180px] shrink-0 items-center gap-2 font-mono text-sm font-semibold tracking-tight">
          <Disc3 size={17} strokeWidth={1.7} />
          <span>HamoLab</span>
          <span className="text-[10px] font-normal text-zinc-400">STUDIO 11</span>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <input
            aria-label="曲名"
            className="w-full max-w-[340px] border-0 bg-transparent px-1 text-sm font-medium text-zinc-800 focus:outline-none"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              markDirty();
            }}
          />
          <span className="h-5 w-px bg-zinc-200" />
          <label className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-zinc-500">
            Tempo
            <input
              aria-label="テンポ BPM"
              type="number"
              min={30}
              max={300}
              className="w-14 border-0 bg-transparent text-right font-mono text-sm tabular-nums text-zinc-800 focus:outline-none"
              value={bpmText}
              onBlur={() => setBpmText(String(bpm))}
              onChange={(event) => {
                const nextText = event.target.value;
                const nextBpm = Number(nextText);
                setBpmText(nextText);
                if (Number.isInteger(nextBpm) && nextBpm >= 30 && nextBpm <= 300) {
                  setBpm(nextBpm);
                  setRenderError("");
                  markDirty();
                }
              }}
            />
            <span className="font-mono text-[10px] text-zinc-400">BPM</span>
          </label>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => (isPlaying ? stopPlayback() : void startPlayback())}
            className="flex h-8 items-center gap-1.5 border border-zinc-300 px-2.5 text-xs text-zinc-700 hover:bg-zinc-100"
          >
            {isPlaying ? <CircleStop size={14} /> : <Play size={14} />}
            {isPlaying ? "停止" : "再生"}
          </button>
          <div className="min-w-[66px] text-right font-mono text-[10px] tabular-nums text-zinc-500">
            {saveLabel}
          </div>
          <button
            type="button"
            onClick={() => void saveSong()}
            disabled={
              isLoadingSongs
              || saveState === "saving"
              || savingProjectNameId !== null
              || renamingProjectId !== null
              || deletingProjectId !== null
            }
            className="flex h-8 items-center gap-1.5 bg-[#303f50] px-3 text-xs text-white hover:bg-[#263342] disabled:opacity-50"
          >
            <Save size={13} />
            保存
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside
          className="relative flex w-[380px] shrink-0 flex-col border-r border-zinc-200 bg-[#fafaf9]"
          onDragOver={(event) => {
            event.preventDefault();
            setIsDraggingScoreFile(true);
          }}
          onDragLeave={() => setIsDraggingScoreFile(false)}
          onDrop={(event) => {
            event.preventDefault();
            setIsDraggingScoreFile(false);
            handleScoreFiles(event.dataTransfer.files);
          }}
        >
          {isDraggingScoreFile && (
            <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center border border-dashed border-[#53677f] bg-white/95 font-mono text-xs text-[#53677f]">
              Drop MSCZ, MSCX or MusicXML file to import
            </div>
          )}
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-200 px-4">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-zinc-600">
              <ListMusic size={14} />
              Projects
            </div>
            <button
              type="button"
              onClick={createSong}
              disabled={
                isLoadingSongs
                || saveState === "saving"
                || deletingProjectId !== null
                || savingProjectNameId !== null
                || renamingProjectId !== null
              }
              aria-label="新しい楽曲"
              title="新しい楽曲"
              className="flex h-7 w-7 items-center justify-center border border-zinc-300 text-zinc-600 hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus size={15} />
            </button>
          </div>
          <div className="max-h-36 shrink-0 overflow-auto border-b border-zinc-200 py-1">
            {songs.map((song) => (
              <div
                key={song.id}
                className={`group flex items-center border-l-2 ${
                  activeId === song.id
                    ? "border-[#53677f] bg-white text-zinc-900"
                    : "border-transparent text-zinc-500 hover:bg-white"
                }`}
              >
                {renamingProjectId === song.id ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1 py-1 pl-2 pr-1">
                    <input
                      autoFocus
                      aria-label={`プロジェクト名: ${song.title}`}
                      value={projectNameDraft}
                      disabled={savingProjectNameId === song.id}
                      onChange={(event) => setProjectNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void saveProjectName(song);
                        if (event.key === "Escape") {
                          setRenamingProjectId(null);
                          setStatusMessage("");
                        }
                      }}
                      className="h-7 min-w-0 flex-1 border border-zinc-300 bg-white px-2 text-xs text-zinc-800 outline-none focus:border-[#53677f]"
                    />
                    <button
                      type="button"
                      aria-label="プロジェクト名を保存"
                      title="名前を保存"
                      disabled={savingProjectNameId !== null}
                      onClick={() => void saveProjectName(song)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
                    >
                      {savingProjectNameId === song.id
                        ? <LoaderCircle size={13} className="animate-spin" />
                        : <Check size={14} />}
                    </button>
                    <button
                      type="button"
                      aria-label="名前変更をキャンセル"
                      title="キャンセル"
                      disabled={savingProjectNameId !== null}
                      onClick={() => {
                        setRenamingProjectId(null);
                        setStatusMessage("");
                      }}
                      className="flex h-7 w-7 shrink-0 items-center justify-center text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-50"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => selectSong(song)}
                      disabled={renamingProjectId !== null || savingProjectNameId !== null}
                      className="flex min-w-0 flex-1 items-center justify-between py-2 pl-3 pr-2 text-left text-xs"
                    >
                      <span className="truncate">{song.title}</span>
                      <span className="ml-3 shrink-0 font-mono text-[10px] tabular-nums text-zinc-400">
                        {song.bpm}
                      </span>
                    </button>
                    {song.id !== sampleSong.id && (
                      <>
                        <button
                          type="button"
                          aria-label={`プロジェクト名を変更: ${song.title}`}
                          title="プロジェクト名を変更"
                          disabled={
                            isLoadingSongs
                            || savingProjectNameId !== null
                            || renamingProjectId !== null
                            || deletingProjectId !== null
                            || saveState === "saving"
                          }
                          onClick={() => beginProjectRename(song)}
                          className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center text-zinc-400 opacity-0 hover:bg-zinc-100 hover:text-zinc-700 focus:opacity-100 group-hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          aria-label={`プロジェクトを削除: ${song.title}`}
                          title="プロジェクトを削除"
                          disabled={
                            isLoadingSongs
                            || deletingProjectId !== null
                            || savingProjectNameId !== null
                            || renamingProjectId !== null
                            || saveState === "saving"
                          }
                          onClick={() => void removeProject(song)}
                          className="mr-2 flex h-6 w-6 shrink-0 items-center justify-center text-zinc-400 opacity-0 hover:bg-red-50 hover:text-red-600 focus:opacity-100 group-hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {deletingProjectId === song.id
                            ? <LoaderCircle size={13} className="animate-spin" />
                            : <Trash2 size={13} />}
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            ))}
            {isLoadingSongs && (
              <p className="px-4 py-2 font-mono text-[10px] text-zinc-400">読み込み中…</p>
            )}
          </div>

          <section className="shrink-0 border-b border-zinc-200 bg-white">
            <div className="flex h-9 items-center justify-between border-b border-zinc-200 px-3">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-zinc-600">
                Sections / Arrange
              </div>
              <button
                type="button"
                aria-label="セクション追加または分割"
                title="選択範囲を分割、または小節を追加"
                onClick={addOrSplitSection}
                className="flex h-6 items-center gap-1 border border-zinc-300 px-1.5 text-[10px] text-zinc-600 hover:bg-zinc-50"
              >
                <Plus size={12} />
                追加 / 分割
              </button>
            </div>
            <div className="max-h-56 overflow-auto">
              {sections.map((section) => (
                <div
                  key={section.id}
                  className={`border-b border-zinc-100 px-3 py-2 ${
                    activeSection?.id === section.id ? "bg-[#f7f8f9]" : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActiveSectionId(section.id)}
                    className="mb-1 flex w-full items-center justify-between text-left"
                  >
                    <span className="truncate text-[10px] font-semibold text-zinc-700">
                      {section.name}
                    </span>
                    <span className="ml-2 shrink-0 font-mono text-[9px] tabular-nums text-zinc-400">
                      {section.startMeasure}–{section.endMeasure}
                    </span>
                  </button>
                  {activeSection?.id === section.id && (
                    <div className="space-y-1.5">
                      <div className="grid grid-cols-[minmax(0,1fr)_52px_52px] items-center gap-1">
                        <input
                          aria-label={`${section.name} セクション名`}
                          value={section.name}
                          onChange={(event) => updateSection(section.id, { name: event.target.value })}
                          className="h-6 min-w-0 border border-zinc-300 bg-white px-1.5 text-[10px]"
                        />
                        <input
                          aria-label={`${section.name} 開始小節`}
                          type="number"
                          min={1}
                          max={countAbcMeasures(abcContent)}
                          value={section.startMeasure}
                          onChange={(event) => {
                            const value = Number(event.target.value);
                            if (
                              Number.isInteger(value)
                              && value >= 1
                              && value <= countAbcMeasures(abcContent)
                            ) {
                              updateSection(section.id, {
                                startMeasure: Math.min(value, section.endMeasure),
                              });
                            }
                          }}
                          className="h-6 w-full border border-zinc-300 bg-white px-1 text-right font-mono text-[10px] tabular-nums"
                        />
                        <input
                          aria-label={`${section.name} 終了小節`}
                          type="number"
                          min={section.startMeasure}
                          max={countAbcMeasures(abcContent)}
                          value={section.endMeasure}
                          onChange={(event) => {
                            const value = Number(event.target.value);
                            if (
                              Number.isInteger(value)
                              && value >= section.startMeasure
                              && value <= countAbcMeasures(abcContent)
                            ) {
                              updateSection(section.id, { endMeasure: value });
                            }
                          }}
                          className="h-6 w-full border border-zinc-300 bg-white px-1 text-right font-mono text-[10px] tabular-nums"
                        />
                      </div>
                      <select
                        aria-label={`${section.name} アレンジモード`}
                        value={section.mode}
                        onChange={(event) => {
                          const mode = arrangementModes.find((item) => item === event.target.value);
                          if (mode) updateSection(section.id, { mode });
                        }}
                        className="h-6 w-full border border-zinc-300 bg-white px-1 text-[10px]"
                      >
                        <option value="pad">pad · 白玉パッド</option>
                        <option value="rhythmic">rhythmic · リズミカル刻み</option>
                        <option value="homophonic">homophonic · 字ハモ</option>
                      </select>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[9px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
                            コード進行
                          </span>
                          <button
                            type="button"
                            disabled={section.parts.length === 0}
                            onClick={() => revoiceFromChords(section)}
                            className="h-6 border border-zinc-300 px-2 font-mono text-[9px] text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            コードから再ボイシング
                          </button>
                        </div>
                        <div className="flex gap-1 overflow-x-auto pb-0.5">
                          {Array.from(
                            { length: section.endMeasure - section.startMeasure + 1 },
                            (_, index) => {
                              const absoluteMeasure = section.startMeasure + index;
                              const savedPlan = chordPlansBySection[section.id] ?? [];
                              const chord = savedPlan[index] ?? "C";
                              return (
                                <label
                                  key={`${section.id}-${absoluteMeasure}`}
                                  className="flex shrink-0 items-center gap-1 border border-zinc-200 bg-white px-1.5 py-1"
                                >
                                  <span className="font-mono text-[9px] tabular-nums text-zinc-400">
                                    {absoluteMeasure}
                                  </span>
                                  <input
                                    aria-label={`${section.name} ${absoluteMeasure}小節目のコード`}
                                    value={chord}
                                    onChange={(event) => {
                                      const next = [...(chordPlansBySection[section.id] ?? [])];
                                      while (next.length < section.endMeasure - section.startMeasure + 1) {
                                        next.push("C");
                                      }
                                      next[index] = event.target.value;
                                      setChordPlansBySection((current) => ({
                                        ...current,
                                        [section.id]: next,
                                      }));
                                    }}
                                    className="h-5 w-12 border-0 bg-transparent px-1 font-mono text-[10px] tabular-nums text-zinc-800 outline-none"
                                  />
                                </label>
                              );
                            },
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {arrangementPartNames.map((part) => (
                          <label key={part} className="flex items-center gap-1 text-[9px] text-zinc-600">
                            <input
                              type="checkbox"
                              checked={section.parts.includes(part)}
                              onChange={(event) => {
                                const nextParts = event.target.checked
                                  ? [...section.parts, part]
                                  : section.parts.filter((name) => name !== part);
                                updateSection(section.id, {
                                  parts: arrangementPartNames.filter((name) => nextParts.includes(name)),
                                });
                              }}
                              className="h-3 w-3 accent-[#53677f]"
                            />
                            {part}
                          </label>
                        ))}
                      </div>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          disabled={isGeneratingArrangement || section.parts.length === 0}
                          onClick={() => void generateArrangement(section)}
                          className="flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 bg-[#303f50] text-[10px] text-white hover:bg-[#263342] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {isGeneratingArrangement
                            ? <LoaderCircle size={12} className="animate-spin" />
                            : <WandSparkles size={12} />}
                          {isGeneratingArrangement ? "編曲を生成中…" : "AI編曲を生成"}
                        </button>
                        <button
                          type="button"
                          aria-label="直前の状態に戻す"
                          title="AI編曲を実行する直前の状態に戻す"
                          disabled={!canUndoArrangement || isGeneratingArrangement}
                          onClick={undoArrangement}
                          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap border border-zinc-300 px-2 text-[9px] text-zinc-600 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Undo2 size={12} />
                          直前の状態に戻す
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          <div className="flex h-11 shrink-0 items-center justify-between px-4">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-zinc-600">
              <Music2 size={14} />
              ABC Source
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-zinc-400">UTF-8</span>
              <button
                type="button"
                onClick={() => scoreFileInputRef.current?.click()}
                className="flex h-7 items-center gap-1 border border-zinc-300 px-2 text-[10px] text-zinc-600 hover:bg-white"
                title="MSCZ / MSCX / MusicXML"
              >
                <FileUp size={12} />
                MuseScore / XML読込
              </button>
              <input
                ref={scoreFileInputRef}
                type="file"
                accept=".mscz,.mscx,.musicxml,.xml,application/xml,text/xml"
                className="hidden"
                onChange={(event) => handleScoreFiles(event.currentTarget.files)}
              />
            </div>
          </div>
          <textarea
            aria-label="ABC記法エディタ"
            spellCheck={false}
            value={abcContent}
            onChange={(event) => {
              setAbcContent(event.target.value);
              setRenderError("");
              markDirty();
            }}
            className="min-h-0 flex-1 resize-none border-0 border-t border-zinc-200 bg-[#fafaf9] px-4 py-4 font-mono text-[12px] leading-[1.8] text-zinc-700 outline-none focus:ring-0"
          />
          <div className="flex min-h-8 shrink-0 items-center border-t border-zinc-200 px-4 font-mono text-[10px] text-zinc-400">
            <span>{abcContent.split("\n").length} lines</span>
            <span className="ml-auto">ABC notation</span>
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-200 px-5">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-zinc-600">
              <Music2 size={14} />
              Score Preview
            </div>
            <div className="font-mono text-[10px] tabular-nums text-zinc-400">
              {bpm} BPM <span className="px-1">·</span> {abcVoices.length} voices
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-6">
            <div className="score-paper mx-auto min-h-[280px] max-w-[1100px] border border-zinc-200 bg-white px-8 py-8 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
              {renderError ? (
                <div className="border-l-2 border-red-500 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {renderError}
                </div>
              ) : null}
              <div ref={scoreRef} aria-label="五線譜プレビュー" />
              {!renderError && !abcContent.trim() && (
                <p className="py-12 text-center text-sm text-zinc-400">
                  ABC 記法を入力すると楽譜が表示されます。
                </p>
              )}
            </div>
          </div>

          <section className="flex h-[230px] shrink-0 flex-col border-t border-zinc-200 bg-[#fafaf9]">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-200 px-4">
              <div className="flex h-full items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActiveLowerPanel("mixer")}
                  className={`h-full border-b-2 px-2 text-[11px] font-semibold uppercase tracking-[0.1em] ${
                    activeLowerPanel === "mixer"
                      ? "border-[#53677f] text-zinc-800"
                      : "border-transparent text-zinc-400"
                  }`}
                >
                  Part mixer
                </button>
                <button
                  type="button"
                  onClick={() => setActiveLowerPanel("ranges")}
                  className={`h-full border-b-2 px-2 text-[11px] font-semibold uppercase tracking-[0.1em] ${
                    activeLowerPanel === "ranges"
                      ? "border-[#53677f] text-zinc-800"
                      : "border-transparent text-zinc-400"
                  }`}
                >
                  音域 / 警告 ({rangeViolations.length})
                </button>
              </div>
              <div className="font-mono text-[10px] text-zinc-400">
                {activeLowerPanel === "mixer" ? "OUTPUT · STEREO" : `${rangeRows.length} PARTS`}
              </div>
            </div>
            {activeLowerPanel === "mixer" ? (
              <div
                className="grid min-h-0 flex-1 divide-x divide-zinc-200 overflow-auto"
                style={{ gridTemplateColumns: `repeat(${visibleMixerParts.length || 1}, minmax(180px, 1fr))` }}
              >
                {visibleMixerParts.map((part) => {
                  const isMuted = mutedParts.includes(part.id);
                  return (
                    <div key={part.id} className="px-4 py-3">
                      <div className="mb-2 flex items-center justify-between">
                        <div>
                          <div className="text-xs font-medium text-zinc-800">{part.name}</div>
                          <div className="mt-0.5 font-mono text-[9px] tabular-nums text-zinc-400">
                            {part.range}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={`${part.name}を${isMuted ? "ミュート解除" : "ミュート"}`}
                          aria-pressed={isMuted}
                          onClick={() => toggleMute(part.id)}
                          className={`flex h-7 w-7 items-center justify-center border ${
                            isMuted
                              ? "border-[#53677f] bg-[#53677f] text-white"
                              : "border-zinc-300 text-zinc-500 hover:bg-white"
                          }`}
                        >
                          {isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <Minus size={11} className="shrink-0 text-zinc-400" />
                        <input
                          aria-label={`${part.name}音量`}
                          type="range"
                          min={0}
                          max={100}
                          value={partVolumes[part.id]}
                          onChange={(event) =>
                            setPartVolumes((current) => ({
                              ...current,
                              [part.id]: Number(event.target.value),
                            }))
                          }
                          className="h-1 w-full cursor-pointer accent-[#53677f]"
                        />
                        <Plus size={11} className="shrink-0 text-zinc-400" />
                        <span className="w-7 text-right font-mono text-[10px] tabular-nums text-zinc-500">
                          {partVolumes[part.id]}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto">
                <div className="px-4 py-2">
                  {rangeRows.map((voice) => {
                    const range = memberRanges[voice.id]
                      ?? getDefaultMemberRange(voice.name, voice.id);
                    return (
                      <div
                        key={voice.id}
                        className="grid grid-cols-[minmax(90px,1fr)_minmax(78px,1fr)_82px_82px] items-center gap-x-2 border-b border-zinc-200 py-1"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-medium text-zinc-800">
                            {voice.name}
                          </div>
                          <input
                            aria-label={`${voice.name}メンバー名`}
                            value={range.memberName}
                            placeholder="メンバー名"
                            onChange={(event) => {
                              setMemberRanges((current) => ({
                                ...current,
                                [voice.id]: {
                                  ...range,
                                  memberName: event.target.value,
                                },
                              }));
                              markDirty();
                            }}
                            className="mt-0.5 w-full border-0 bg-transparent p-0 text-[10px] text-zinc-500 placeholder:text-zinc-300 focus:outline-none"
                          />
                        </div>
                        <span className="font-mono text-[9px] uppercase text-zinc-400">
                          Min / Max
                        </span>
                        <select
                          aria-label={`${voice.name}最低音`}
                          value={range.minMidi}
                          onChange={(event) => {
                            const minMidi = Number(event.target.value);
                            setMemberRanges((current) => ({
                              ...current,
                              [voice.id]: { ...range, minMidi },
                            }));
                            markDirty();
                          }}
                          className="h-7 border border-zinc-300 bg-white px-1 font-mono text-[10px] tabular-nums"
                        >
                          {Array.from({ length: 85 }, (_, index) => index + 24)
                            .filter((midi) => midi <= range.maxMidi)
                            .map((midi) => (
                              <option key={midi} value={midi}>{midiToPitchName(midi)}</option>
                            ))}
                        </select>
                        <select
                          aria-label={`${voice.name}最高音`}
                          value={range.maxMidi}
                          onChange={(event) => {
                            const maxMidi = Number(event.target.value);
                            setMemberRanges((current) => ({
                              ...current,
                              [voice.id]: { ...range, maxMidi },
                            }));
                            markDirty();
                          }}
                          className="h-7 border border-zinc-300 bg-white px-1 font-mono text-[10px] tabular-nums"
                        >
                          {Array.from({ length: 85 }, (_, index) => index + 24)
                            .filter((midi) => midi >= range.minMidi)
                            .map((midi) => (
                              <option key={midi} value={midi}>{midiToPitchName(midi)}</option>
                            ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
                <div aria-live="polite" className="border-t border-zinc-200 px-4 py-2">
                  {rangeViolations.length === 0 ? (
                    <p className="font-mono text-[10px] tabular-nums text-emerald-700">
                      全パート音域内（OK）
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {rangeViolations.map((violation, index) => {
                        const limitLabel = violation.boundary === "upper"
                          ? `上限${midiToPitchName(violation.boundaryMidi)}を${violation.exceedBy}半音超過`
                          : `下限${midiToPitchName(violation.boundaryMidi)}を${violation.exceedBy}半音下回る`;
                        return (
                          <li
                            key={`${violation.voiceId}-${violation.measure}-${violation.noteIndex}-${index}`}
                            className="font-mono text-[10px] tabular-nums text-red-600"
                          >
                            {violation.voiceName} / {violation.measure}小節目: {violation.pitchName}
                            （{limitLabel}）
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </section>
          <footer className="flex min-h-8 shrink-0 items-center justify-between border-t border-zinc-200 bg-white px-5 text-[10px] text-zinc-400">
            <span>{statusMessage || "Ready"}</span>
            <span className="font-mono tabular-nums">HamoLab · 11</span>
          </footer>
        </section>
      </div>
    </main>
  );
}
