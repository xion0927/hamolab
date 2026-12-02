"use client";

import abcjs from "abcjs";
import {
  CircleStop,
  Disc3,
  FileUp,
  ListMusic,
  Minus,
  Music2,
  Play,
  Plus,
  Save,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseMusicXml } from "@/lib/musicxml";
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

const storageKey = "hamolab.songs.v1";
const parts = [
  { id: "lead", name: "Lead", range: "C4 — G5" },
  { id: "chorus1", name: "Chorus 1", range: "G3 — D5" },
  { id: "chorus2", name: "Chorus 2", range: "C3 — A4" },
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

function withTempo(abc: string, bpm: number): string {
  const tempoLine = `Q:1/4=${bpm}`;
  if (/^Q:.*$/m.test(abc)) return abc.replace(/^Q:.*$/m, tempoLine);
  return abc.replace(/^(K:.*)$/m, `$1\n${tempoLine}`);
}

export function Studio() {
  const scoreRef = useRef<HTMLDivElement>(null);
  const musicXmlInputRef = useRef<HTMLInputElement>(null);
  const synthRef = useRef<abcjs.MidiBuffer | null>(null);
  const timingRef = useRef<abcjs.TimingCallbacks | null>(null);
  const [songs, setSongs] = useState<Song[]>([sampleSong]);
  const [activeId, setActiveId] = useState(sampleSong.id);
  const [title, setTitle] = useState(sampleSong.title);
  const [bpm, setBpm] = useState(sampleSong.bpm);
  const [bpmText, setBpmText] = useState(String(sampleSong.bpm));
  const [abcContent, setAbcContent] = useState(sampleSong.abc_content);
  const [memberRanges, setMemberRanges] = useState<Record<string, MemberRange>>(createDefaultRanges);
  const [saveState, setSaveState] = useState<SaveState>("dirty");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingSongs, setIsLoadingSongs] = useState(true);
  const [storageMode, setStorageMode] = useState<StorageMode>("supabase");
  const [activeLowerPanel, setActiveLowerPanel] = useState<"mixer" | "ranges">("mixer");
  const [isDraggingMusicXml, setIsDraggingMusicXml] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [renderError, setRenderError] = useState("");
  const [partVolumes, setPartVolumes] = useState<Record<PartId, number>>({
    lead: 82,
    chorus1: 68,
    chorus2: 62,
    bass: 76,
  });
  const [mutedParts, setMutedParts] = useState<PartId[]>([]);
  const abcVoices = useMemo(() => getAbcVoices(abcContent), [abcContent]);
  const rangeRows = useMemo(() => buildRangeRows(abcVoices), [abcVoices]);
  const rangeViolations = useMemo(
    () => findRangeViolations(abcContent, memberRanges),
    [abcContent, memberRanges],
  );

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

  const selectSong = (song: Song) => {
    stopPlayback();
    setRenderError("");
    setActiveId(song.id);
    setTitle(song.title);
    setBpm(song.bpm);
    setBpmText(String(song.bpm));
    setAbcContent(song.abc_content);
    setMemberRanges(song.member_ranges ?? createDefaultRanges());
    setSaveState("saved");
    setStatusMessage("");
  };

  const createSong = () => {
    stopPlayback();
    setRenderError("");
    setActiveId("new");
    setTitle("Untitled Arrangement");
    setBpm(120);
    setBpmText("120");
    setAbcContent(sampleSong.abc_content);
    setMemberRanges(createDefaultRanges());
    setSaveState("dirty");
  };

  const importMusicXml = async (file: File) => {
    if (!/\.musicxml$|\.xml$/i.test(file.name)) {
      setStatusMessage("MusicXML ファイル（.musicxml / .xml）を選択してください。");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setStatusMessage("MusicXML ファイルは10MB以下にしてください。");
      return;
    }

    try {
      const imported = parseMusicXml(await file.text());
      stopPlayback();
      setActiveId("new");
      setTitle(imported.title);
      setBpm(imported.bpm);
      setBpmText(String(imported.bpm));
      setAbcContent(imported.abcContent);
      setMemberRanges(createDefaultRanges());
      setRenderError("");
      setSaveState("dirty");
      setActiveLowerPanel("ranges");
      setStatusMessage(
        `${file.name} を読み込みました · ${imported.voices.length}パート / ${imported.timeSignature} / ${imported.keySignature}`,
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "MusicXML の読み込みに失敗しました。");
    } finally {
      if (musicXmlInputRef.current) musicXmlInputRef.current.value = "";
    }
  };

  const handleMusicXmlFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void importMusicXml(file);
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
      const client = getSupabaseClient();
      let savedSong = candidate;
      if (client && storageMode !== "local") {
        const { data, error } = await client
          .from("songs")
          .upsert(
            {
              id: candidate.id,
              title: candidate.title,
              bpm: candidate.bpm,
              abc_content: candidate.abc_content,
              member_ranges: candidate.member_ranges ?? {},
              updated_at: now,
            },
            { onConflict: "id" },
          )
          .select("id,title,bpm,abc_content,member_ranges,created_at,updated_at")
          .single();
        if (error && isMissingMemberRangesColumn(error)) {
          writeLocalSong(candidate);
          setStorageMode("local");
          setStatusMessage("member_ranges 未適用のため、このブラウザーに保存しました");
        } else {
          if (error) throw new Error(`Supabase 保存失敗: ${error.message}`);
          const parsed = songSchema.safeParse(data);
          if (!parsed.success) throw new Error("Supabase から不正な楽曲データが返されました。");
          savedSong = parsed.data;
        }
      } else {
        writeLocalSong(candidate);
        setStatusMessage("このブラウザに保存しました");
      }

      setSongs((current) => [
        savedSong,
        ...current.filter((song) => song.id !== savedSong.id),
      ]);
      setActiveId(savedSong.id);
      setTitle(savedSong.title);
      setSaveState("saved");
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
          <span className="text-[10px] font-normal text-zinc-400">STUDIO 09</span>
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
            disabled={isLoadingSongs || saveState === "saving"}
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
            setIsDraggingMusicXml(true);
          }}
          onDragLeave={() => setIsDraggingMusicXml(false)}
          onDrop={(event) => {
            event.preventDefault();
            setIsDraggingMusicXml(false);
            handleMusicXmlFiles(event.dataTransfer.files);
          }}
        >
          {isDraggingMusicXml && (
            <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center border border-dashed border-[#53677f] bg-white/95 font-mono text-xs text-[#53677f]">
              Drop MusicXML file to import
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
              aria-label="新しい楽曲"
              title="新しい楽曲"
              className="flex h-7 w-7 items-center justify-center border border-zinc-300 text-zinc-600 hover:bg-white"
            >
              <Plus size={15} />
            </button>
          </div>
          <div className="max-h-36 shrink-0 overflow-auto border-b border-zinc-200 py-1">
            {songs.map((song) => (
              <button
                type="button"
                key={song.id}
                onClick={() => selectSong(song)}
                className={`flex w-full items-center justify-between px-4 py-2 text-left text-xs ${
                  activeId === song.id
                    ? "border-l-2 border-[#53677f] bg-white text-zinc-900"
                    : "border-l-2 border-transparent text-zinc-500 hover:bg-white"
                }`}
              >
                <span className="truncate">{song.title}</span>
                <span className="ml-3 shrink-0 font-mono text-[10px] tabular-nums text-zinc-400">
                  {song.bpm}
                </span>
              </button>
            ))}
            {isLoadingSongs && (
              <p className="px-4 py-2 font-mono text-[10px] text-zinc-400">読み込み中…</p>
            )}
          </div>

          <div className="flex h-11 shrink-0 items-center justify-between px-4">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-zinc-600">
              <Music2 size={14} />
              ABC Source
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-zinc-400">UTF-8</span>
              <button
                type="button"
                onClick={() => musicXmlInputRef.current?.click()}
                className="flex h-7 items-center gap-1 border border-zinc-300 px-2 text-[10px] text-zinc-600 hover:bg-white"
              >
                <FileUp size={12} />
                MusicXML読込
              </button>
              <input
                ref={musicXmlInputRef}
                type="file"
                accept=".musicxml,.xml,application/xml,text/xml"
                className="hidden"
                onChange={(event) => handleMusicXmlFiles(event.currentTarget.files)}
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
              <div className="grid min-h-0 flex-1 grid-cols-4 divide-x divide-zinc-200 overflow-auto">
                {parts.map((part) => {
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
            <span className="font-mono tabular-nums">HamoLab · 09</span>
          </footer>
        </section>
      </div>
    </main>
  );
}
