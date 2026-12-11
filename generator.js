/* ============================================================
 * CARF XML generator — browser port of the Python generators.
 *   generateNew        -> CARF701 / OECD1
 *   generateCorrection -> CARF702 / OECD2
 *   generateDeletion   -> CARF702 / OECD3
 * Everything runs locally in the browser.
 * ============================================================ */
(function () {
  "use strict";

  const CARF_NS = "urn:oecd:ties:carf:v1";
  const STF_NS = "urn:oecd:ties:carfstf:v5";
  const XSI_NS = "http://www.w3.org/2001/XMLSchema-instance";
  const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>';
  const INDENT = "  ";

  const encoder = new TextEncoder();
  const byteLen = (s) => encoder.encode(s).length;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const pad = (n, w) => String(n).padStart(w, "0");

  // ------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------

  function parseSize(value) {
    const v = (value == null ? "" : String(value)).trim();
    if (v === "") return null;
    const m = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)?$/.exec(v.toUpperCase());
    if (!m) throw new Error("Invalid file size. Use blank, '500KB', '1MB', '10MB', '100MB', etc.");
    const mult = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9 }[m[2] || "MB"];
    return Math.floor(parseFloat(m[1]) * mult + 1e-6);
  }

  function uniqueHex(len) {
    let hex;
    if (crypto.randomUUID) {
      hex = crypto.randomUUID().replace(/-/g, "");
    } else {
      const b = crypto.getRandomValues(new Uint8Array(16));
      hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    }
    return hex.slice(0, len).toUpperCase();
  }

  function formatBytes(n) {
    const trim = (x, dp) => String(parseFloat(x.toFixed(dp)));
    if (n >= 1e9) return trim(n / 1e9, 2) + " GB";
    if (n >= 1e6) return trim(n / 1e6, 2) + " MB";
    if (n >= 1e3) return trim(n / 1e3, 1) + " KB";
    return n + " B";
  }

  // Quick count of CryptoUsers records in a file, without a full parse.
  async function inspectFile(file) {
    const text = await file.text();
    const users = (text.match(/<(?:[\w.-]+:)?CryptoUsers[\s>]/g) || []).length;
    const type = (/<(?:[\w.-]+:)?MessageTypeIndic>\s*([^<\s]+)/.exec(text) || [])[1] || null;
    return { users, type, bytes: file.size };
  }

  const utcStamp = () => new Date().toISOString().slice(0, 19);

  const escText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escAttr = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      .replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");

  function openTag(el) {
    let s = "<" + el.nodeName;
    for (const a of el.attributes) s += " " + a.name + '="' + escAttr(a.value) + '"';
    return s + ">";
  }

  // Deterministic serializer: keeps the source prefixes, writes <a></a>
  // (never <a/>), and adds no redundant xmlns declarations.
  function serialize(node, out) {
    switch (node.nodeType) {
      case 1:
        out.push(openTag(node));
        for (const c of node.childNodes) serialize(c, out);
        out.push("</" + node.nodeName + ">");
        break;
      case 3:
      case 4:
        out.push(escText(node.data));
        break;
      case 8:
        out.push("<!--" + node.data + "-->");
        break;
      case 7:
        out.push("<?" + node.target + " " + node.data + "?>");
        break;
    }
    return out;
  }
  const toXml = (node) => serialize(node, []).join("");

  // Pretty-print a compact XML fragment: one element per line, indented.
  // Leaf elements stay on one line (<a>text</a>). Whitespace-only text
  // between elements is dropped. The fragment may be unbalanced (an
  // opening or closing chunk); `depth` is the level it starts at.
  // Every line is prefixed with "\n".
  const TOKEN_RE = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^>]+>|[^<]+/g;
  function prettify(xml, depth) {
    const t = xml.match(TOKEN_RE) || [];
    let out = "";
    let d = depth;
    const line = (s) => { out += "\n" + INDENT.repeat(d) + s; };
    for (let i = 0; i < t.length; i++) {
      const tok = t[i];
      if (tok[0] !== "<") {
        if (tok.trim()) out += tok; // stray mixed content: keep as-is
      } else if (tok[1] === "/") {
        d--;
        line(tok);
      } else if (tok[1] === "!" || tok[1] === "?" || tok.endsWith("/>")) {
        line(tok);
      } else if (t[i + 1] && t[i + 1][0] !== "<" && t[i + 2] && t[i + 2][1] === "/") {
        line(tok + t[i + 1] + t[i + 2]); // <a>text</a>
        i += 2;
      } else if (t[i + 1] && t[i + 1][1] === "/") {
        line(tok + t[i + 1]); // <a></a>
        i += 1;
      } else {
        line(tok);
        d++;
      }
    }
    return out;
  }

  // Split a template on @@KEY@@ markers for fast repeated filling.
  function compileTemplate(str) {
    return str.split(/@@(\w+)@@/);
  }
  function fillTemplate(parts, values) {
    let s = parts[0];
    for (let i = 1; i < parts.length; i += 2) s += values[parts[i]] + parts[i + 1];
    return s;
  }

  function child(parent, ns, local) {
    for (const c of parent.children) if (c.namespaceURI === ns && c.localName === local) return c;
    return null;
  }
  function children(parent, ns, local) {
    return Array.from(parent.children).filter((c) => c.namespaceURI === ns && c.localName === local);
  }
  function required(parent, ns, local, label) {
    const el = child(parent, ns, local);
    if (!el || !el.textContent.trim()) throw new Error("Missing required field: " + (label || local));
    return el;
  }

  function parseXmlText(text, what) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    const err = doc.getElementsByTagName("parsererror")[0];
    if (err) throw new Error(what + " is not well-formed XML: " + err.textContent.trim().split("\n")[0]);
    return doc;
  }

  async function verifyBlob(blob) {
    parseXmlText(await blob.text(), "Generated file");
  }

  // Decimal-safe "+1.00", formatted to 2 dp with half-even rounding
  // (matches Python's Decimal formatting). Returns null if not numeric.
  function addOneTwoDp(text) {
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text.trim());
    if (!m || (!m[2] && !m[3])) return null;
    const frac = m[3] || "";
    const scale = frac.length;
    let v = BigInt((m[2] || "0") + frac) * (m[1] === "-" ? -1n : 1n);
    v += 10n ** BigInt(scale);
    let cents;
    if (scale <= 2) {
      cents = v * 10n ** BigInt(2 - scale);
    } else {
      const div = 10n ** BigInt(scale - 2);
      const neg = v < 0n;
      const a = neg ? -v : v;
      let q = a / div;
      const twice = (a % div) * 2n;
      if (twice > div || (twice === div && q % 2n === 1n)) q += 1n;
      cents = neg ? -q : q;
    }
    const neg = cents < 0n;
    const a = neg ? -cents : cents;
    return (neg ? "-" : "") + (a / 100n).toString() + "." + (a % 100n).toString().padStart(2, "0");
  }

  // ------------------------------------------------------------
  // NEW SUBMISSION (CARF701 / OECD1)
  // ------------------------------------------------------------

  function cryptoUserXml(n6, n10, ref) {
    return (
      "<carf:CryptoUsers><carf:UserID><carf:Individual>" +
      "<carf:ResCountryCode>GB</carf:ResCountryCode>" +
      '<carf:TIN issuedBy="GB">TEST' + n10 + "</carf:TIN>" +
      "<carf:Name><carf:FirstName>John</carf:FirstName><carf:LastName>Smith" + n6 + "</carf:LastName></carf:Name>" +
      "<carf:Address><carf:CountryCode>GB</carf:CountryCode><carf:AddressFix><carf:City>Birmingham</carf:City></carf:AddressFix></carf:Address>" +
      "<carf:BirthInfo><carf:BirthDate>1990-01-01</carf:BirthDate></carf:BirthInfo>" +
      "</carf:Individual></carf:UserID>" +
      "<carf:RelevantTransactions><carf:CryptoAsset>Bitcoin</carf:CryptoAsset><carf:CryptoFiatOut>" +
      "<carf:NumberofTransactions>1</carf:NumberofTransactions>" +
      '<carf:Amount currCode="GBP">1000.00</carf:Amount>' +
      "<carf:NumberofUnits>0.025000</carf:NumberofUnits>" +
      "</carf:CryptoFiatOut></carf:RelevantTransactions>" +
      "<carf:DocSpec><stf:DocTypeIndic>OECD1</stf:DocTypeIndic><stf:DocRefId>" + ref + "-USER" + n6 + "</stf:DocRefId></carf:DocSpec>" +
      "</carf:CryptoUsers>"
    );
  }

  async function generateNew({ sendingEntity, fileSize, verify = true, onProgress = () => {} }) {
    const entity = (sendingEntity || "").trim();
    if (!entity) throw new Error("Sending entity cannot be blank");
    if (entity.length > 200) throw new Error("Sending entity exceeds 200 characters");
    if (!/^[A-Za-z0-9_-]+$/.test(entity)) throw new Error("Sending entity must contain only letters, digits, _ or -");

    const target = parseSize(fileSize);
    const ref = "GB2026GB-" + entity + "-" + uniqueHex(12);

    const compactPrefix =
      '<carf:CARF_OECD xmlns:carf="' + CARF_NS + '" xmlns:stf="' + STF_NS + '" xmlns:xsi="' + XSI_NS + '" version="a" xsi:schemaLocation="urn:oecd:ties:carf:v1 CARFXML_v1.4.xsd">' +
      "<carf:MessageSpec>" +
      "<carf:SendingEntityIN>" + entity + "</carf:SendingEntityIN>" +
      "<carf:TransmittingCountry>GB</carf:TransmittingCountry>" +
      "<carf:ReceivingCountry>GB</carf:ReceivingCountry>" +
      "<carf:MessageType>CARF</carf:MessageType>" +
      "<carf:MessageRefId>" + ref + "</carf:MessageRefId>" +
      "<carf:MessageTypeIndic>CARF701</carf:MessageTypeIndic>" +
      "<carf:ReportingPeriod>2026-12-31</carf:ReportingPeriod>" +
      "<carf:Timestamp>" + utcStamp() + "</carf:Timestamp>" +
      "</carf:MessageSpec>" +
      "<carf:CARFBody><carf:RCASP><carf:RCASP_ID><carf:Entity>" +
      "<carf:ResCountryCode>GB</carf:ResCountryCode>" +
      '<carf:TIN issuedBy="GB">123456789</carf:TIN>' +
      "<carf:Name>Example Crypto Ltd</carf:Name>" +
      "<carf:Address><carf:CountryCode>GB</carf:CountryCode><carf:AddressFix><carf:City>London</carf:City></carf:AddressFix></carf:Address>" +
      "</carf:Entity></carf:RCASP_ID>" +
      "<carf:Nexus>CARF901</carf:Nexus>" +
      "<carf:DocSpec><stf:DocTypeIndic>OECD1</stf:DocTypeIndic><stf:DocRefId>" + ref + "-RCASP000001</stf:DocRefId></carf:DocSpec>" +
      "</carf:RCASP>";
    const prefix = XML_DECL + prettify(compactPrefix, 0);
    const suffix = prettify("</carf:CARFBody></carf:CARF_OECD>", 2) + "\n";
    const userTemplate = compileTemplate(prettify(cryptoUserXml("@@N6@@", "@@N10@@", ref), 2));

    const parts = [prefix];
    let batch = [];
    let size = byteLen(prefix) + byteLen(suffix);
    let records = 0;

    for (let i = 1; ; i++) {
      // ASCII only, so length === bytes
      const u = fillTemplate(userTemplate, { N6: pad(i, 6), N10: pad(i, 10) });
      // Always include at least one CryptoUsers record.
      if (target !== null && records >= 1 && size + u.length > target) break;
      batch.push(u);
      size += u.length;
      records++;
      if (target === null) break; // blank = minimum structure
      if (batch.length >= 2000) {
        parts.push(batch.join(""));
        batch = [];
        onProgress(size / target);
        await tick();
      }
    }
    parts.push(batch.join(""), suffix);

    const blob = new Blob(parts, { type: "application/xml" });
    if (verify) await verifyBlob(blob);

    const notes = [];
    if (target !== null && records === 1 && size > target) {
      notes.push("Target size is smaller than a minimal file, so one CryptoUser was still included.");
    }

    return {
      blob,
      records,
      filename: ref + ".xml",
      title: "CARF XML generated",
      summary: [
        ["Sending entity", entity],
        ["MessageRefId", ref],
        ["MessageTypeIndic", "CARF701"],
        ["DocTypeIndic", "OECD1"],
        ["CryptoUsers", records.toLocaleString()],
        ["File size", (blob.size / 1e6).toFixed(3) + " MB"],
        ...(target !== null ? [["Target difference", (target - blob.size).toLocaleString() + " bytes"]] : []),
        ["XML well-formedness", verify ? "PASSED" : "skipped"],
      ],
      notes,
    };
  }

  // ------------------------------------------------------------
  // CORRECTION / DELETION (shared)
  // ------------------------------------------------------------

  // `index` is a number, or a ready-made 6-char label (used for templates).
  function applyTestCorrections(record, index, isRcasp) {
    const label = typeof index === "string" ? index : pad(index, 6);
    const identity = child(record, CARF_NS, isRcasp ? "RCASP_ID" : "UserID");
    if (!identity) return false;
    let changed = false;

    const entity = child(identity, CARF_NS, "Entity");
    const individual = child(identity, CARF_NS, "Individual");

    if (entity) {
      const name = child(entity, CARF_NS, "Name");
      if (name) {
        name.textContent = isRcasp ? "Correction Testing Ltd" : "Correction Testing Entity " + label;
        changed = true;
      }
    }

    if (individual) {
      const name = child(individual, CARF_NS, "Name");
      if (name) {
        const first = child(name, CARF_NS, "FirstName");
        const last = child(name, CARF_NS, "LastName");
        if (first) { first.textContent = "Correction"; changed = true; }
        if (last) { last.textContent = isRcasp ? "Testing" : "Testing" + label; changed = true; }
        if (!first && !last) {
          name.textContent = isRcasp ? "Correction Testing" : "Correction Testing " + label;
          changed = true;
        }
      }
    }

    // Adjust the first transaction Amount by +1.00.
    if (!isRcasp) {
      outer: for (const relevant of children(record, CARF_NS, "RelevantTransactions")) {
        for (const tx of relevant.children) {
          if (tx.namespaceURI === CARF_NS && tx.localName === "CryptoAsset") continue;
          const amount = child(tx, CARF_NS, "Amount");
          if (!amount || !amount.textContent) continue;
          const updated = addOneTwoDp(amount.textContent);
          if (updated !== null) { amount.textContent = updated; changed = true; }
          if (changed) break outer;
        }
      }
    }
    return changed;
  }

  function updateDocSpec(record, messageRef, suffix, newType) {
    const ds = child(record, CARF_NS, "DocSpec");
    if (!ds) throw new Error("Record is missing DocSpec");

    const refEl = required(ds, STF_NS, "DocRefId", "DocRefId");
    const typeEl = required(ds, STF_NS, "DocTypeIndic", "DocTypeIndic");
    const oldRef = refEl.textContent.trim();
    const oldType = typeEl.textContent.trim();

    if (oldType !== "OECD1" && oldType !== "OECD2") {
      throw new Error("Cannot " + (newType === "OECD3" ? "delete" : "correct") + " " + oldType + " record: " + oldRef);
    }

    for (const c of children(ds, STF_NS, "CorrDocRefId")) ds.removeChild(c);

    typeEl.textContent = newType;
    refEl.textContent = messageRef + "-" + suffix;

    const corr = ds.ownerDocument.createElementNS(STF_NS, (refEl.prefix ? refEl.prefix + ":" : "") + "CorrDocRefId");
    corr.textContent = oldRef;
    ds.appendChild(corr);
  }

  // Template for testing-mode padding records, with @@N6@@ / @@N8@@ /
  // @@CORR@@ markers. Based on the first real record so it matches the
  // source structure; falls back to the standard synthetic record.
  function buildPadTemplate(base, ref, newType, isCorrection) {
    if (!base) {
      const wrapped =
        '<carf:W xmlns:carf="' + CARF_NS + '" xmlns:stf="' + STF_NS + '">' +
        cryptoUserXml("000001", "0000000001", "TEMPLATE") + "</carf:W>";
      base = parseXmlText(wrapped, "Template").documentElement.firstElementChild;
    }
    const u = base.cloneNode(true);
    if (isCorrection) applyTestCorrections(u, "@@N6@@", false);
    updateDocSpec(u, ref, "USER@@N8@@", newType);
    const ds = child(u, CARF_NS, "DocSpec");
    child(ds, STF_NS, "CorrDocRefId").textContent = "@@CORR@@";
    return compileTemplate(prettify(toXml(u), 2));
  }

  async function generateFromPrevious(mode, { file, fileSize, verify = true, padToSize = false, onProgress = () => {} }) {
    const isCorrection = mode === "correction";
    const newType = isCorrection ? "OECD2" : "OECD3";
    const target = parseSize(fileSize);

    if (!file) throw new Error("Choose the previous accepted CARF XML file");

    const doc = parseXmlText(await file.text(), "Previous file");
    const root = doc.documentElement;
    if (root.namespaceURI !== CARF_NS || root.localName !== "CARF_OECD") throw new Error("Input is not a CARF_OECD XML file");

    const prevHeader = child(root, CARF_NS, "MessageSpec");
    const prevBody = child(root, CARF_NS, "CARFBody");
    if (!prevHeader || !prevBody) throw new Error("Missing MessageSpec or CARFBody");

    const sendingEntity = required(prevHeader, CARF_NS, "SendingEntityIN").textContent.trim();
    const prevRef = required(prevHeader, CARF_NS, "MessageRefId").textContent.trim();
    const period = required(prevHeader, CARF_NS, "ReportingPeriod").textContent.trim();
    const prevType = required(prevHeader, CARF_NS, "MessageTypeIndic").textContent.trim();
    if (prevType !== "CARF701" && prevType !== "CARF702") throw new Error("Input must be a CARF701 or CARF702 submission");

    const prevRcasp = child(prevBody, CARF_NS, "RCASP");
    if (!prevRcasp) throw new Error("Input has no RCASP");
    const prevUsers = children(prevBody, CARF_NS, "CryptoUsers");

    // New MessageRefId
    const m = /^([A-Z]{2}\d{4}[A-Z]{2})-/.exec(prevRef);
    const refPrefix = m
      ? m[1]
      : required(prevHeader, CARF_NS, "TransmittingCountry").textContent.trim() +
        period.slice(0, 4) +
        required(prevHeader, CARF_NS, "ReceivingCountry").textContent.trim();
    const ref = refPrefix + "-" + sendingEntity + "-" + uniqueHex(16);

    // Header
    const header = prevHeader.cloneNode(true);
    required(header, CARF_NS, "MessageRefId").textContent = ref;
    required(header, CARF_NS, "MessageTypeIndic").textContent = "CARF702";
    required(header, CARF_NS, "Timestamp").textContent = utcStamp() + "Z";

    // RCASP
    const rcasp = prevRcasp.cloneNode(true);
    if (isCorrection && !applyTestCorrections(rcasp, 1, true)) {
      throw new Error("Could not change RCASP name. Check the source XML structure.");
    }
    updateDocSpec(rcasp, ref, "RCASP000001", newType);

    const prefix = XML_DECL + prettify(openTag(root) + toXml(header) + openTag(prevBody) + toXml(rcasp), 0);
    const suffix = prettify("</" + prevBody.nodeName + "></" + root.nodeName + ">", 2) + "\n";

    const parts = [prefix];
    let batch = [];
    let size = byteLen(prefix) + byteLen(suffix);
    let done = 0;

    for (let i = 0; i < prevUsers.length; i++) {
      const index = i + 1;
      const user = prevUsers[i].cloneNode(true);
      if (isCorrection && !applyTestCorrections(user, index, false)) {
        throw new Error("Could not change CryptoUser " + index + ". Check its name/transaction structure.");
      }
      updateDocSpec(user, ref, "USER" + pad(index, 8), newType);

      const xml = prettify(toXml(user), 2);
      const n = byteLen(xml);
      // Never add a partial CryptoUsers record.
      if (target !== null && size + n > target) break;

      batch.push(xml);
      size += n;
      done++;
      if (batch.length >= 500) {
        parts.push(batch.join(""));
        batch = [];
        onProgress(target !== null && padToSize ? size / target : done / prevUsers.length);
        await tick();
      }
    }

    // TESTING MODE: once the real records run out, top up to the target
    // size with made-up records. Each one copies the structure of a real
    // record (so it stays schema-valid) but its CorrDocRefId points at a
    // DocRefId that was never submitted, so it fails business rules.
    let padded = 0;
    if (padToSize && target !== null && done === prevUsers.length) {
      const tpl = buildPadTemplate(prevUsers[0], ref, newType, isCorrection);
      for (let k = 1; ; k++) {
        const index = prevUsers.length + k;
        const xml = fillTemplate(tpl, {
          N6: pad(index, 6),
          N8: pad(index, 8),
          CORR: escText(prevRef) + "-TESTPAD" + pad(k, 8),
        });
        const n = byteLen(xml);
        if (size + n > target) break;
        batch.push(xml);
        size += n;
        padded++;
        if (batch.length >= 2000) {
          parts.push(batch.join(""));
          batch = [];
          onProgress(size / target);
          await tick();
        }
      }
    }
    parts.push(batch.join(""), suffix);

    if (prevUsers.length && done === 0) {
      throw new Error("Target size is too small to include a " + (isCorrection ? "corrected" : "deleted") + " CryptoUser. Increase the file size.");
    }

    const blob = new Blob(parts, { type: "application/xml" });
    if (verify) await verifyBlob(blob);

    const notes = [];
    if (padded > 0) {
      notes.push(
        "Testing mode: " + padded.toLocaleString() + " made-up CryptoUsers were added after the " +
        done.toLocaleString() + " real one" + (done === 1 ? "" : "s") + " to reach " + formatBytes(target) +
        ". Their CorrDocRefIds (ending -TESTPAD########) don't exist, so this file is meant to fail business-rule checks."
      );
    } else if (target !== null && done === prevUsers.length && target - blob.size > 1000) {
      const what = isCorrection ? "correction" : "deletion";
      const n = prevUsers.length;
      notes.push(
        "You asked for " + formatBytes(target) + ", but the previous file only has " +
        n.toLocaleString() + " CryptoUser" + (n === 1 ? "" : "s") + ", so this " + what + " is " +
        formatBytes(blob.size) + ". A " + what + " can only include records that were in the original submission. " +
        "To get a " + formatBytes(target) + " " + what + ", start from a new submission of at least " + formatBytes(target) + "."
      );
    }

    const verb = isCorrection ? "Corrected" : "Deleted";
    return {
      blob,
      records: done + padded,
      testing: padded > 0,
      filename: ref + ".xml",
      title: "CARF " + (isCorrection ? "correction" : "deletion") + " XML generated",
      summary: [
        ["Sending entity", sendingEntity],
        ["Previous message", prevRef],
        ["New MessageRefId", ref],
        ["MessageTypeIndic", "CARF702"],
        ["DocTypeIndic", newType],
        ["RCASP " + verb.toLowerCase(), "YES"],
        ["Available CryptoUsers", prevUsers.length.toLocaleString()],
        [verb + " CryptoUsers", done.toLocaleString()],
        ...(padToSize ? [["Made-up CryptoUsers (testing)", padded.toLocaleString()]] : []),
        ["File size", (blob.size / 1e6).toFixed(3) + " MB"],
        ...(target !== null ? [["Target difference", (target - blob.size).toLocaleString() + " bytes"]] : []),
        ["XML well-formedness", verify ? "PASSED" : "skipped"],
      ],
      notes,
    };
  }

  window.CARF = {
    parseSize,
    formatBytes,
    inspectFile,
    generateNew,
    generateCorrection: (opts) => generateFromPrevious("correction", opts),
    generateDeletion: (opts) => generateFromPrevious("deletion", opts),
  };
})();
