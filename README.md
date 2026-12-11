# CARF XML Generator

A static web page that generates CARF test XML. Everything runs in the browser: no server, and uploaded files are never sent anywhere.

| Mode | Output | Input |
|---|---|---|
| New submission | `CARF701`, records `OECD1` | Sending entity + file size |
| Correction | `CARF702`, records `OECD2` (names → "Correction Testing", first amount +1.00) | Previous accepted XML + file size |
| Deletion | `CARF702`, records `OECD3` | Previous accepted XML + file size |

**File size** accepts blank, `500KB`, `1MB`, `25MB`, `100MB`, etc. (no unit = MB, 1MB = 1,000,000 bytes).

- New: blank = minimum file (1 CryptoUser); otherwise users are added until the size is reached.
- Correction / Deletion: blank = every CryptoUser in the previous file; otherwise records are added until the size is reached. A correction/deletion can't be bigger than the source has records for; the page tells you when that happens.

After generating, **Use as previous file** feeds the result straight into the next step (New → Correction → Deletion).

## Files

- `index.html`: the page
- `generator.js`: the generation logic (port of the original Python scripts)

## Host on GitHub Pages

1. Create a new repository on GitHub (e.g. `carf-xml-generator`).
2. Upload `index.html`, `generator.js` and `README.md` (Add file → Upload files), or push them with git.
3. Settings → Pages → Source: **Deploy from a branch**, Branch: `main`, folder `/ (root)` → Save.
4. After a minute the site is live at `https://<your-username>.github.io/carf-xml-generator/`.

Link straight to a mode with `#new`, `#correction` or `#deletion`.

To run locally, open `index.html` in a browser.
