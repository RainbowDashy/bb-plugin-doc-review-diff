# Doc Review Diff

`bb-plugin-doc-review-diff` is a [bb](https://getbb.app) plugin for reading, comparing, and commenting on documents beside chat. Markdown, PDF, Word, PowerPoint, Excel, and HTML files open in a side-panel tab, and live sites in bb Desktop's browser take comments right on their pages. Markdown files also record timestamped snapshots so you can inspect changes in rendered **Inline**, side-by-side **Split**, or raw **Source** diff views — or compare against sibling `.md` files in the same folder.

## Install

```sh
bb plugin install https://github.com/RainbowDashy/bb-plugin-doc-review-diff
```

Or from a local checkout:

```sh
bb plugin install path:"/path/to/bb-plugin-doc-review-diff" --yes
```

Use *Open with → Doc Review Diff (view, diff, and comment)* from any file link's context menu, or pin **Doc Review Diff** under **Settings → File openers**.

## What it opens

| Files | How they show |
| --- | --- |
| `.md`, `.markdown` | Rendered with bb's Markdown styles, comment highlights mapped to source lines, `#section` navigation, relative file links, timestamped snapshots, and rendered Inline/Split/Source diffs |
| `.pdf` | Page by page with a selectable text layer and Classic PDF viewer toggle |
| Word: `docx`, `doc`, `odt`, `rtf` and templates | Converted to PDF by LibreOffice, then rendered page by page |
| PowerPoint: `pptx`, `ppt`, `odp` and templates | Converted to PDF by LibreOffice, then rendered slide by slide |
| Excel: `xlsx`, `xlsm`, `xls`, `xlsb`, `ods` and templates | Spreadsheet grid with sheet tabs, number formats, fills, borders, merged cells, frozen panes, and zoom |
| `.html`, `.htm` | Live page in a sandboxed frame with relative assets, `#section` scrolling, and relative file links |
| Live sites (`http` / `https`) | Reviewed directly inside bb Desktop's browser via the **Review** button beside the address bar |

Files attached to chat messages can be opened through the **Doc Review Diff** button in the message action bar or by adding a **Doc Review Diff** tab to the chat's side panel.

## Markdown revisions and diffs

Every Markdown file opened in **Doc Review Diff** records read-only, gzip-compressed snapshots in the plugin's SQLite database:

- **Automatic and manual snapshots:** Captured on open, on detected edits (edits within 15 seconds coalesce into one revision), before sending review comments to an agent, or on demand from the revision bar. Up to 50 versions are kept per document.
- **Cross-file comparison:** Compare the current Markdown file against any saved snapshot or any other Markdown file in the same folder.
- **Rendered Inline and Split diffs:**
  - 2D table diffing across added, removed, and edited rows and columns.
  - Recursive diffs inside nested lists and blockquotes.
  - CJK-aware word segmentation and semantic diff cleanup.
  - Moved-block detection with jump indicators.
  - **Clean** mode toggle to hide deletions while reading.
  - Side-by-side **Split** view with live commenting directly on the right pane.
- **Source diff:** Switch to **Source** to inspect unified or split raw Markdown line diffs.
- **Change navigation:** Step forward and backward through changes from the revision bar.

The plugin never modifies the reviewed file on disk; only the agent you send comments to edits it, and the panel reloads automatically when the file changes.

## Commenting, threads, and PDF sharing

- **Text, areas, cells, elements, and drawings:** Select text (`Cmd+Option+M` / `Ctrl+Alt+M`), draw a box on PDF pages or slides, select spreadsheet cells or ranges, pick HTML elements, sketch with Pen / Line / Arrow / Box tools, or comment on the whole document.
- **Multi-round threads:** Send drafts to the current chat (next message, queued, or immediate) or to a new chat with the same project, workspace, and model. Agent notes from `resolve` and `reply` appear live in each comment's thread, where you can reply for another round.
- **PDF comment exchange:** Export PDF, Word, or PowerPoint comments into an annotated PDF (with highlights, boxes, drawings, numbered badges, summary pages, and embedded JSON) that another **Doc Review Diff** (or upstream Doc Review) installation can import and merge back.
- **Sidebar page:** Open **Doc Review Diff** in the sidebar to see commented documents and their status counts, recent files, a folder browser, and a path input.

## For agents

The bundled skill (`skills/doc-review-diff/SKILL.md`) explains how to apply review comments per format and report back using the `bb doc-review-diff` CLI:

```sh
bb doc-review-diff list                          # comments sent to this thread, still waiting
bb doc-review-diff list --status all --all-threads
bb doc-review-diff show <id>                     # one comment in full with its thread
bb doc-review-diff resolve <id...> --note "what changed"
bb doc-review-diff reply <id> --note "question or reason"
bb doc-review-diff export deck.pptx --as "Name"  # writes "deck (comments).pdf" next to it
bb doc-review-diff import "deck (comments).pdf" --into deck.pptx
```

## Requirements

On the machine the bb server runs on:

| Tool | Needed for |
| --- | --- |
| `poppler-utils` (`pdfinfo`, `pdftoppm`, `pdftotext`) | PDF pages, selectable text layer, and area crops |
| LibreOffice Writer / Impress | Word and PowerPoint files |
| LibreOffice Calc (optional) | Full formatting for legacy spreadsheets (`xls`, `xlsb`, `ods`) |
| Chrome or Chromium (optional) | Screenshots of drawings on HTML pages |

Files on remote bb machines are copied to the server for rendering, up to 64 MB.

## Settings

| Setting | Default | Effect |
| --- | --- | --- |
| Remember recently opened documents | on | Keeps the last 12 files opened from the Doc Review Diff page in its Recent list |
| LibreOffice executable | empty | Full path to `soffice` when it is not on `PATH` |
| Chrome executable | empty | Full path to Chrome, Chromium, or Edge when it is not on `PATH` |

## Development

```sh
npm install
npx tsc --noEmit
npm test
env -u BB_CLI bb plugin build .
env -u BB_CLI bb plugin publish --check .
```

## Attribution & License

MIT License — see [LICENSE](./LICENSE).

`bb-plugin-doc-review-diff` is forked from the original **Doc Review** plugin (`plugins/doc-review`) by Foma in [xMinor-1/bb-plugins](https://github.com/xMinor-1/bb-plugins), with Markdown revision snapshots and rendered Inline/Split/Source diff features added by RainbowDashy.

Hugeicons glyphs vendored in `components/ui/hugeicons.ts` are from `@hugeicons/core-free-icons` (MIT, see [components/ui/hugeicons-LICENSE.md](./components/ui/hugeicons-LICENSE.md)).
