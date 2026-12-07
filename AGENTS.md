# AGENTS.md - HamoLab 開発規範

## 1. プロダクト概要
- **名称**: HamoLab（ハモラボ）
- **目的**: アカペラ編曲者向けの楽譜作成・AIボイシング支援・パート別音取りWebスタジオ。
- **開発原則**: 毎週「画面入力 → DB保存 → 楽譜描画・再生 → デプロイ」が一貫して動く垂直スライス単位で実装する。

## 2. 技術スタック（厳守）
- **Framework**: Next.js (App Router), TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`)
- **UI**: Tailwind CSS, shadcn/ui, Lucide React（アイコンは最小限・機能的なもののみ）
- **Score & Audio**: `abcjs`（五線譜SVGレンダリングおよびシンセサイザー再生）
- **Database / Auth**: Supabase (PostgreSQL)
- **AI**: Gemini API（構造化出力・Zodスキーマ検証必須）
- **Testing**: Vitest

## 3. UI/UXデザイン指針（脱・AIテンプレートデザイン）
AIが生成しがちな汎用SaaS風デザインを禁止し、**「現代的なDAW（作曲ソフト）・楽譜スタジオ」**の設計思想を徹底する。
- **禁止事項**:
  - 紫〜青のAI風グラデーション、ネオン発光、無意味な装飾イラストや絵文字の多用。
  - 画面中央に巨大なチャット欄だけを置くレイアウト（主役は常に「楽譜」と「パートミキサー」）。
  - 過剰な角丸（`rounded-2xl`等の乱用）やフワフワした過度なドロップシャドウ。
- **推奨スタイル**:
  - **カラー**: 紙の楽譜を想起させるオフホワイト/ウォームグレー基調のワークスペース（`#FAFAFA` / `#FFFFFF`）と、高コントラストなインクブラック（`#111827`）、アクセントカラーは機能的なインディゴまたはスレートブルー1色のみ。
  - **密度と境界**: 1pxの繊細なボーダー（`border-zinc-200`）で画面を機能的に分割するスプリットビュー構成。
  - **タイポグラフィ**: テンポ（BPM）、小節番号、音域（`C4`〜`G5`）、ABC記法テキストには必ず等幅フォント（`font-mono`）を使用し、数値がブレないように `tabular-nums` を適用する。

## 4. 音楽・楽譜ドメイン規約
- **内部データ構造**: 楽譜はセクション単位およびパート単位（Lead, Top, 2nd, 3rd, Bass, VP）で管理し、描画・再生直前に `abcjs` 用のABC記法文字列へ変換する。
- **声楽制約**: 音域チェックやボイシングロジックは純粋関数として切り出し、必ず Vitest で単体テストを記述する。
- **型安全性**: `any` 型の使用を禁止する。外部入力・DBレスポンス・AI出力はすべて Zod で検証する。

## 5. コーディング手順
1. 一度に全機能を作らず、現在のスライスの最小動作単位（縦串）を最優先で完成させる。
2. ファイル作成・変更後は必ず `npx tsc --noEmit` で型エラーがないことを確認する。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
