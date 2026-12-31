# Batch Renamer

Rename many files at once, from an Excel list or with rules. Everything runs in the browser: no server, no upload, no build step. Material 3 interface in English and Vietnamese, light and dark.

**[Open the app](https://honhan0904.github.io/batch-rename/)**

## Rename from an Excel list

1. Drop the images (or any files) on the page.
2. Drop the Excel file too. It needs one column with the current name, without extension, and one with the new name. Columns called `MÃ SP` and `MÃ CH` are found by themselves; otherwise choose the columns.
3. Check the new names, then download the ZIP or rename in place.

| MÃ SP | MÃ CH |
|---|---|
| MFC - MS LUX521 MTQ | 30300352200102551095 |
| ACT01 521 MTQ | 30300902205002568095 |

Codes longer than 15 digits must be stored as **Text** in Excel. As numbers, Excel rounds them; the page warns about this.

The page also shows files that are not in the list and codes that have no file yet. "Also match extra pictures" lets `CODE-2.jpg` and `CODE (3).jpg` use the row for `CODE`.

## Features

- **Rules** that can be combined, reordered and switched off: Excel or CSV list, find and replace (with regular expressions), insert, remove, upper and lower case, numbering, name patterns, clean-up (including Vietnamese accents), rearrange, number padding, list of names, extension, length limit.
- **Patterns** with file date, capture date, camera, pixel size, folder and music tags: `{taken}_{n:3}`.
- **Live preview** with the changed part highlighted, filters, search, sorting, and editing by hand. Undo and redo.
- **Safety**: duplicate names are numbered or reported; names that Windows does not allow are caught. Nothing is overwritten.
- **Rename in place** (Chrome and Edge): open a folder and rename the real files, including swaps such as A to B and B to A. Can be undone, even after closing the page.
- **Other results**: ZIP, copies in another folder, CSV report, PowerShell and Bash scripts.
- **Presets**, built in and your own. **Offline** after the first visit.

If the browser cannot rename a file directly, the page copies it, checks the copy and deletes the original. The file date then changes.

## Run locally

```bash
git clone https://github.com/honhan0904/batch-rename.git
cd batch-rename
python3 -m http.server 8000
```

Open `http://localhost:8000`. Opening `index.html` straight from disk does not work, because browsers block modules on `file://`.

## Project structure

```
index.html, styles.css   Page and Material 3 components
script.js                UI: file list, rule forms, results
js/rules.js              The rename rules
js/names.js              Checks, duplicates, safe order, scripts
js/mapping.js            Excel, CSV and pasted lists
js/metadata.js           Capture date, camera, music tags, real file type
js/disk.js               Renaming in a real folder, and undo
js/i18n.js               English and Vietnamese strings
sw.js                    Offline cache
vendor/                  Libraries, font, icons, colors (see vendor/THIRD_PARTY.md)
tests/                   npm test; also runs on GitHub Actions
tools/build-vendor.mjs   Rebuilds vendor/; only needed to update a library
```

## License

MIT, see [LICENSE](LICENSE). Libraries in `vendor/` keep their own licenses.
