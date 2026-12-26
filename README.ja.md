[English](./README.md) / [日本語](./README.ja.md)

# ManulDown for VSCode

ManulDownは、Markdownの表示結果を見ながら編集できるVSCode拡張機能です。変更は元のMarkdown記法をできる限り保ったままファイルに反映されます。

![ManulDownの編集画面](./images/image.png)

## 主な機能

- **WYSIWYG編集**: 見出し、文字装飾、リスト・タスクリスト、表、コールアウト、Markdown記法の自動変換、検索、Undo/Redo
- **画像管理**: 貼り付け・ドラッグ＆ドロップでの取り込み、文書移動時の画像追随、未使用画像の整理
- **リンクと構成**: URL・ワークスペース内ファイルへのリンク、バックリンク、脚注、自動更新の目次
- **技術文書向け要素**: シンタックスハイライト付きコードブロック、TeX数式（KaTeX）、Mermaid図
- **ローカルリアルタイム文字起こし**: マイク・PC内部音声をオフラインで文字起こし
- **エクスポート**: PDF（プレビュー・改ページ調整付き）、Word（`.docx`）、単一HTML、Markdown (ZIP)
- **VSCode連携**: 高コントラストを含むテーマ追従、原文エディタとの切り替え

## 使い方

Markdownファイル（`.md`）を開くと、既定でManulDownが起動します。手動で開く場合は次のいずれかを使います。

- コマンドパレットから **ManulDown: Open with ManulDown Editor** を実行
- エクスプローラーでファイルを右クリック → **Open With… → ManulDown**

エディタ右上のボタン、または `Cmd+Option+M` / `Ctrl+Alt+M` で原文エディタと切り替えられます（カーソル位置と選択範囲を引き継ぎます）。

## 機能ガイド

### 編集とMarkdown原文の保持

- ツールバーに加え、`# 見出し`、`**太字**`、`*斜体*`、`- 項目`、`- [ ] タスク`、`1. 項目`、`` ```javascript `` などのMarkdown記法を入力中にそのまま変換します。
- ツールバーの各ボタンの表示位置（表示・**…** メニュー・非表示）は `manulDown.toolbar.items` から変更できます。
- 未変更のブロック、フロントマター、raw HTML、参照定義などは元のMarkdown記法を保持します。
- コールアウトはGitHub・Qiita・Zenn・Obsidianなどの記法に対応しています（[対応サービス一覧](docs/callouts.md)）。

### 画像・リンク・脚注・バックリンク

- **画像**: 貼り付け・ドラッグ＆ドロップで取り込み、VSCode内で `.md` を移動・名前変更すると使用中の画像も追随します。画像の端から `←` / `→` で選択し、`Shift+↑` / `Shift+↓` で拡大・縮小できます。未使用画像はコマンドパレットやエクスプローラー右クリックから整理できます（`manulDown.toolbar.items` でツールバーに追加することも可能です）。
- **リンク**: `Cmd+K` / `Ctrl+K` または `/link` でURLやワークスペース内ファイルへのリンクを作成します。`Cmd+Click` / `Ctrl+Click`、またはリンク内で `Cmd+Enter` / `Ctrl+Enter` で開きます。
- **バックリンク**: `Cmd+Option+K` / `Ctrl+Alt+K` または `/backlinks` で、現在の文書を参照しているファイル一覧を表示します。
- **脚注**: `/footnote` で追加し、番号クリックで本文と文書末尾の注釈を行き来できます。
- **コピー**: 通常のコピーでは画像を含めてHTML／PNGとして貼り付けできます。Markdown原文としてコピーする場合は `Cmd+Shift+C` / `Ctrl+Shift+C`（または右クリック → **Copy as Markdown**）を使います。

### 数式・Mermaid図

- **TeX数式**: `$E = mc^2$`（インライン）や空行で `$$` + `Enter` / `/math`（数式ブロック）を[KaTeX](https://katex.org/supported.html)で描画します。
- **Mermaid図**: 言語に `mermaid` を指定したコードブロックで図をプレビューできます。ソースのコピー、PNG/SVG保存、エディタ全体への拡大表示（ズーム・パン対応）ができます。

### ローカルリアルタイム文字起こし

ツールバーのマイク、`Cmd+Option+R` / `Ctrl+Alt+R`、または `/record` から **Transcription** パネルを開き、**Microphone**（マイク）・**System audio**（PC内部音声）・**Microphone + system audio**（両方）を選んで録音します。

初回にモデルを取得した後はオフラインで動作し、音声や文字起こし内容は外部へ送信されません。録音前に参加者への告知と必要な許可を確認してください。

OS別の動作条件・権限設定・モデルの詳細は [リアルタイム文字起こし詳細](docs/transcription.ja.md) を参照してください。

### エクスポート

ツールバーの **… → Export** または `/export-*` コマンドから書き出せます。

| 形式 | 概要 |
| --- | --- |
| **PDF** | ページプレビュー上で用紙サイズ・余白・改ページを調整して出力（Chrome / Edgeが必要） |
| **Word（`.docx`）** | 見出し・表・リスト・脚注・数式をWordで編集可能な形式で出力（図や一部数式の描画にChrome / Edgeを使用） |
| **HTML** | スタイル・画像・数式・Mermaid描画を内蔵した単一ファイル（オフライン閲覧可） |
| **Markdown (ZIP)** | Markdown本文と参照中の画像を1つの `.zip` にまとめて保存 |

## スラッシュコマンド

行頭または空白の後に `/`（文字の直後では `Control+/` / `Alt+/`）で挿入メニューを開きます。文字入力で絞り込み、`Enter` で実行、`Esc` でキャンセルします。

| コマンド | 操作 |
| --- | --- |
| `/link` | リンクを挿入 |
| `/toc` | 見出しに合わせて自動更新する目次ブロックを挿入 |
| `/footnote` | 脚注を追加し、注釈を編集 |
| `/table` | 2×2の表を挿入 |
| `/quote` | 引用に変換・挿入 |
| `/callout` | 設定したサービスのコールアウトを挿入 |
| `/code` | コードブロックを挿入 |
| `/math` | 数式ブロックを挿入 |
| `/inline-math` | インライン数式を挿入 |
| `/checkbox` | タスクリストを作成 |
| `/frontmatter` | 文書の先頭にYAMLフロントマターを挿入 |
| `/export-pdf` | PDFのエクスポートプレビューを開く |
| `/export-html` | HTMLファイルとして保存 |
| `/export-word` | Word文書（`.docx`）として保存 |
| `/export-zip` | Markdownと関連画像をZIPファイルとして保存 |
| `/record` | 文字起こしパネルを開いて録音入力を選択 |
| `/backlinks` | バックリンクパネルを開いてこの文書への参照を表示 |
| `/settings` | ManulDownの設定を開く |

**カスタムテンプレート**: `~/.manuldown/meeting-minutes.md` のようにファイルを置くと、`/meeting-minutes` で内容を挿入できます（英字は小文字、空白は `-` に変換）。

## キーボードショートカット

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 太字 | `Cmd+B` | `Ctrl+B` |
| 斜体 | `Cmd+I` | `Ctrl+I` |
| 取り消し線 | `Cmd+Shift+X` | `Alt+Shift+5` |
| リンクを挿入 | `Cmd+K` | `Ctrl+K` |
| 挿入メニュー | `Control+/` | `Alt+/` |
| リンクを開く | `Cmd+Enter` | `Ctrl+Enter` |
| Markdownとしてコピー | `Cmd+Shift+C` | `Ctrl+Shift+C` |
| 画像を拡大／縮小（選択時） | `Shift+↑` / `Shift+↓` | `Shift+↑` / `Shift+↓` |
| 元に戻す／やり直し | `Cmd+Z` / `Cmd+Shift+Z` | `Ctrl+Z` / `Ctrl+Shift+Z`（`Ctrl+Y`） |
| 検索（次／前へ移動） | `Cmd+F`（`Enter` / `Shift+Enter`） | `Ctrl+F`（`Enter` / `Shift+Enter`） |
| 原文エディタと切り替え | `Cmd+Option+M` | `Ctrl+Alt+M` |
| 文字起こしパネルをフォーカス／往復 | `Cmd+Option+R` | `Ctrl+Alt+R` |
| バックリンクパネルをフォーカス／往復 | `Cmd+Option+K` | `Ctrl+Alt+K` |

### 表の操作

セル範囲・行・列を選択した状態でツールバーの書式を一括適用できます。

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 行／列を挿入 | `Cmd+Ctrl+Shift+↑/↓/←/→` | `Ctrl+Shift+Alt+↑/↓/←/→` |
| 列を選択 | `Ctrl+Shift+Option+↑/↓` | `Ctrl+Alt+↑/↓` |
| 行を選択 | `Ctrl+Shift+Option+←/→` | `Ctrl+Alt+←/→` |
| 選択した列／行を移動 | `Shift+←/→`（列）、`Shift+↑/↓`（行） | `Shift+←/→`（列）、`Shift+↑/↓`（行） |
| 選択した列／見出し行の上のボタンへ移動 | `Tab` | `Tab` |

列を選択すると、揃えのボタンが表示されます。選択した列や行は `Backspace` または `Delete` で削除できます。

### Emacsキーバインド（macOSのみ）

| 操作 | キー |
| --- | --- |
| カーソルを上／下へ移動 | `Ctrl+P` / `Ctrl+N` |
| カーソルを左／右へ移動 | `Ctrl+B` / `Ctrl+F` |
| 行の先頭／末尾へ移動 | `Ctrl+A` / `Ctrl+E` |
| 行・リスト項目を削除 | `Ctrl+K` |
| 最後に `Ctrl+K` で削除したテキストを貼り付け | `Ctrl+Y` |
| 前の1文字を削除 | `Ctrl+H` |

## 設定

ツールバーの **… → Settings** または `/settings` でManulDownの設定を開けます。全項目と既定値はVSCodeの設定画面から確認できます。

- **表示・編集**: 既定エディタ（`manulDown.openByDefault`）、ツールバー項目の表示位置（`manulDown.toolbar.items`）、自動目次（`manulDown.toc.*`）、フロントマターの折りたたみ（`manulDown.frontMatter.collapsedByDefault`）、コールアウト既定形式（`manulDown.callout.defaultService`）、リスト書式（`manulDown.list.*`）
- **ファイル・出力**: 画像の保存先と文書追随（`manulDown.images.*`）、文字起こしモデルと自動保存（`manulDown.transcription.*`）、PDF/Word描画用ブラウザー（`manulDown.pdf.browserPath`）
- **セキュリティ（ユーザー設定のみ）**: リモート画像の表示・取り込み（`manulDown.security.allowRemoteImages` / `allowRemoteImageImport`）やワークスペース外リンクの許可（`manulDown.security.allowFileLinks`）は既定で無効です。信頼できるMarkdownを使う場合にのみ有効にしてください。

## 開発

開発にはNode.js 22.13以上を使用してください。

```sh
npm ci
npm run compile
npm test
npm run lint
```

実際のブラウザーによるPDF生成・プレビュー・編集操作の検証は、ChromeまたはEdgeがある環境で `npm run test:pdf` を実行します。VS Code本体での編集と保存は、`npm run test:vscode` で一時的な別ウィンドウを開いて検証します。

`npm run watch` でTypeScriptの変更を監視できます。拡張機能のコードは `src/`、エディタのUIは `media/`、テストは `test/` にあります。変更履歴は [CHANGELOG.md](./CHANGELOG.md) を参照してください。

## ライセンス

[MIT](./LICENSE)

UIアイコンにはApache 2.0のIBM [Carbon Icons](https://github.com/carbon-design-system/carbon/tree/main/packages/icons)を使用しています。[第三者ライセンスの表記](./THIRD_PARTY_NOTICES.md)を参照してください。
