# CARF XML Generator

A static web page that generates CARF test XML. Everything runs in the browser: no server, and uploaded files are never sent anywhere.

| Mode | Output | Input |
|---|---|---|
| New submission | `CARF701`, records `OECD1` | Sending entity + file size |
| Correction | `CARF702`, records `OECD2` (names → "Correction Testing", first amount +1.00) | Previous accepted XML + file size |
| Deletion | `CARF702`, records `OECD3` | Previous accepted XML + file size |

**File size** accepts blank, `500KB`, `1MB`, `25MB`, `100MB`, etc. (no unit = MB, 1MB = 1,000,000 bytes).

- New: blank = minimum file (1 CryptoUser); otherwise users are added until the size is reached.
- Correction / Deletion: blank = every CryptoUser in the previous file; otherwise records are added until the size is reached.

> **Correction / deletion size is limited by the previous file.** They can only include records that were in the original submission. A Default new submission has 1 CryptoUser (~3 KB), so a correction made from it is ~3 KB even if you ask for 25 MB. For a 25 MB correction or deletion, start from a new submission of at least 25 MB. The page shows the record count of the uploaded file and warns you before generating.

## Testing mode

Switch on **Testing mode** (top right) to make files that are meant to fail HMRC checks. The setting is remembered between visits.

- **Pad to the target size with made-up records** (Correction / Deletion): once the real records run out, made-up CryptoUsers are added until the file reaches the requested size, so you can get a 25 MB correction from a 1-record file. Each made-up record copies the structure of the first real record (so it should pass schema validation), but its `CorrDocRefId` is `<previous MessageRefId>-TESTPAD########`, which was never submitted, so it fails business rules.
- **Business-rule triggers** (all modes): **Choose BR rules** opens a list of BR-001 to BR-048 showing each rule's expected failure code, name, what it does and exactly how the payload is changed. Tick as many as you like; rules that change the same thing (e.g. the reporting-period rules) are grouped so only one per group can be picked. Every change leaves an XML comment next to the tag it changed, e.g. `<!-- BR-014 (BR60001): Amount changed from 1001.00 to 0.00 -->`, plus a summary comment at the top of the file.
  - **Notes and BR50005:** XML comments start with `<!--`, and a double dash is on HMRC's threat-scan (SQL injection) list, so with notes on the file may also fail BR50005. Untick **Write notes into the XML as comments** to keep the file clean; every change is still listed under **Changes made** in the Output panel. Note text never contains `' " & < > /*`.
  - Rules that change the SendingEntityIN, ReportingPeriod or MessageRefId (BR-006, 007, 008, 010, 011, 012, 027, 038) rebuild the MessageRefId and DocRefIds to match, so they don't also trip BR50008 / BR80001.
  - Identifier rules follow the CARF XML schema (v1.5): BR-041 and BR-042 add an `IN` element (OrganisationIN_Type, with `issuedBy`/`INType`) to the RCASP Entity, and BR-022 adds an `IIN` element (IndividualIN_Type) to the first CryptoUser, each placed straight after the TIN. BR-015's ControllingPerson includes the mandatory `CtrlgPersonType` (CARF801). There is no BR-024 (files with no RCASP or CryptoUsers can't get through MDTP).
  - BR-026 and BR-036 need the previous file to be a correction (CARF702). BR-037 needs a CryptoUser DocRefId from a different RCASP (entered in the pop-up). BR-008 in a new submission reuses the last MessageRefId generated in that browser.

Output is pretty-printed (2-space indent). If the site looks out of date, press Ctrl+F5.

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
