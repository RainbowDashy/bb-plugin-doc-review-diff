## What you get

- A side-panel tab for Markdown, PDF, Word, PowerPoint, Excel, and HTML files, plus a **Doc Review Diff** sidebar page with commented files, recents, and a folder browser.
- Inline comments on text, drawn page areas, spreadsheet cells and ranges, HTML elements, freehand strokes, or the whole document, with multi-round threads and PDF comment export/import.
- Live-site review in bb Desktop's browser, keeping comments pinned across reloads and deploys.
- Timestamped Markdown snapshots, rendered **Inline** and **Split** diffs, raw **Source** diffs, and comparison against sibling `.md` files in the same folder.

## Markdown revisions and diffs

Opening, editing, or sending comments on a Markdown file saves a gzipped read-only snapshot in SQLite, coalescing edits within 15 seconds up to 50 versions per document.

Rendered diffs handle 2D table row and column edits, recursive nested lists and blockquotes, CJK-aware word diffs, move detection, and a **Clean** mode hiding deletions. Side-by-side **Split** view supports right-pane commenting, and **Source** compares raw lines.

## How comments reach the agent

One hand-off message carries every draft with its location, quote or cell values, thread history, and region or drawing images. The bundled `doc-review-diff` skill reports back with `bb doc-review-diff` (`list`, `show`, `resolve`, `reply`, `export`, `import`), updating statuses live while you read.

## Requirements

- `poppler-utils` (`pdfinfo`, `pdftoppm`, `pdftotext`) on the bb server machine for PDF pages and crops.
- LibreOffice Writer/Impress for Word and PowerPoint, and Calc for legacy spreadsheets (`xls`, `xlsb`, `ods`).
- Optional Chrome/Chromium on the server for HTML drawing screenshots; remote files copy up to 64 MB.
