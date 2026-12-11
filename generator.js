/* ============================================================
 * CARF XML generator — browser port of the Python generators.
 *   generateNew        -> CARF701 / OECD1
 *   generateCorrection -> CARF702 / OECD2
 *   generateDeletion   -> CARF702 / OECD3
 * Testing mode adds made-up padding records and business-rule (BR)
 * triggers. Everything runs locally in the browser.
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
  const compileTemplate = (str) => str.split(/@@(\w+)@@/);
  function fillTemplate(parts, values) {
    let s = parts[0];
    for (let i = 1; i < parts.length; i += 2) s += values[parts[i]] + parts[i + 1];
    return s;
  }

  function child(parent, ns, local) {
    if (!parent) return null;
    for (const c of parent.children) if (c.namespaceURI === ns && c.localName === local) return c;
    return null;
  }
  function children(parent, ns, local) {
    if (!parent) return [];
    return Array.from(parent.children).filter((c) => c.namespaceURI === ns && c.localName === local);
  }
  // Walk a path of CARF element names: path(el, "UserID", "Individual")
  function path(el, ...names) {
    for (const n of names) el = child(el, CARF_NS, n);
    return el;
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
  // Synthetic records (new submissions)
  // ------------------------------------------------------------

  // `docBase` is the MessageRefId the DocRefIds are built from.
  function cryptoUserXml(n6, n10, docBase) {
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
      "<carf:DocSpec><stf:DocTypeIndic>OECD1</stf:DocTypeIndic><stf:DocRefId>" + docBase + "-USER" + n6 + "</stf:DocRefId></carf:DocSpec>" +
      "</carf:CryptoUsers>"
    );
  }

  function parseRecord(xml) {
    const wrapped = '<carf:W xmlns:carf="' + CARF_NS + '" xmlns:stf="' + STF_NS + '">' + xml + "</carf:W>";
    return parseXmlText(wrapped, "Template").documentElement.firstElementChild;
  }

  function newSkeleton(entity, period, ref, docBase) {
    return (
      '<carf:CARF_OECD xmlns:carf="' + CARF_NS + '" xmlns:stf="' + STF_NS + '" xmlns:xsi="' + XSI_NS + '" version="a" xsi:schemaLocation="urn:oecd:ties:carf:v1 CARFXML_v1.4.xsd">' +
      "<carf:MessageSpec>" +
      "<carf:SendingEntityIN>" + entity + "</carf:SendingEntityIN>" +
      "<carf:TransmittingCountry>GB</carf:TransmittingCountry>" +
      "<carf:ReceivingCountry>GB</carf:ReceivingCountry>" +
      "<carf:MessageType>CARF</carf:MessageType>" +
      "<carf:MessageRefId>" + ref + "</carf:MessageRefId>" +
      "<carf:MessageTypeIndic>CARF701</carf:MessageTypeIndic>" +
      "<carf:ReportingPeriod>" + period + "</carf:ReportingPeriod>" +
      "<carf:Timestamp>" + utcStamp() + "</carf:Timestamp>" +
      "</carf:MessageSpec>" +
      "<carf:CARFBody><carf:RCASP><carf:RCASP_ID><carf:Entity>" +
      "<carf:ResCountryCode>GB</carf:ResCountryCode>" +
      '<carf:TIN issuedBy="GB">123456789</carf:TIN>' +
      "<carf:Name>Example Crypto Ltd</carf:Name>" +
      "<carf:Address><carf:CountryCode>GB</carf:CountryCode><carf:AddressFix><carf:City>London</carf:City></carf:AddressFix></carf:Address>" +
      "</carf:Entity></carf:RCASP_ID>" +
      "<carf:Nexus>CARF901</carf:Nexus>" +
      "<carf:DocSpec><stf:DocTypeIndic>OECD1</stf:DocTypeIndic><stf:DocRefId>" + docBase + "-RCASP000001</stf:DocRefId></carf:DocSpec>" +
      "</carf:RCASP>" +
      cryptoUserXml(pad(1, 6), pad(1, 10), docBase) +
      "</carf:CARFBody></carf:CARF_OECD>"
    );
  }

  // ------------------------------------------------------------
  // Correction / deletion record changes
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

  function updateDocSpec(record, docBase, suffix, newType) {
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
    refEl.textContent = docBase + "-" + suffix;

    const corr = ds.ownerDocument.createElementNS(STF_NS, (refEl.prefix ? refEl.prefix + ":" : "") + "CorrDocRefId");
    corr.textContent = oldRef;
    ds.appendChild(corr);
  }

  // ------------------------------------------------------------
  // BUSINESS-RULE TRIGGERS (testing mode)
  //
  // Each rule can hook into four phases:
  //   prepare(s, info)     before references are built: change the
  //                        sending entity, period or MessageRefId so
  //                        that the MessageRefId and DocRefIds follow
  //   file(ctx, br)        header, RCASP, body, filename
  //   every(ctx, br, el)   every CryptoUsers record
  //   first(ctx, br, el)   the first CryptoUsers record only
  // Each change is listed in the result and, if enabled, written as
  // an XML comment next to the tag it changed.
  // ------------------------------------------------------------

  const ALL = ["new", "correction", "deletion"];
  const CD = ["correction", "deletion"];

  const need = (x, msg) => { if (!x) throw new Error(msg); return x; };
  const qname = (like, local) => (like.prefix ? like.prefix + ":" : "") + local;
  const mkCarf = (like, local, text) => {
    const el = like.ownerDocument.createElementNS(CARF_NS, qname(like, local));
    if (text != null) el.textContent = text;
    return el;
  };
  const docSpec = (el) => need(child(el, CARF_NS, "DocSpec"), "Record has no DocSpec");
  const stfChild = (el, local) => child(docSpec(el), STF_NS, local);
  function stfEl(el, local, text) {
    const ds = docSpec(el);
    const like = child(ds, STF_NS, "DocRefId") || ds;
    const e = ds.ownerDocument.createElementNS(STF_NS, (like.namespaceURI === STF_NS && like.prefix ? like.prefix + ":" : "stf:") + local);
    e.textContent = text;
    return e;
  }
  const setDocType = (el, value) => { need(stfChild(el, "DocTypeIndic"), "Record has no DocTypeIndic").textContent = value; };
  const removeCorr = (el) => { for (const c of children(docSpec(el), STF_NS, "CorrDocRefId")) c.parentNode.removeChild(c); };
  function setCorr(el, value) {
    let c = stfChild(el, "CorrDocRefId");
    if (!c) { c = stfEl(el, "CorrDocRefId", ""); docSpec(el).appendChild(c); }
    c.textContent = value;
    return c;
  }
  const userIndividual = (el) => path(el, "UserID", "Individual");
  const userTin = (el) => child(userIndividual(el) || path(el, "UserID", "Entity"), CARF_NS, "TIN");
  const userFirstName = (el) => userIndividual(el) ? path(userIndividual(el), "Name", "FirstName") : path(el, "UserID", "Entity", "Name");
  const userLastName = (el) => userIndividual(el) ? path(userIndividual(el), "Name", "LastName") : path(el, "UserID", "Entity", "Name");
  const userCity = (el) => path(userIndividual(el) || path(el, "UserID", "Entity"), "Address", "AddressFix", "City");
  function firstOf(el, local) {
    for (const rel of children(el, CARF_NS, "RelevantTransactions")) {
      const direct = child(rel, CARF_NS, local);
      if (direct) return direct;
      for (const tx of rel.children) {
        const a = child(tx, CARF_NS, local);
        if (a) return a;
      }
    }
    return null;
  }
  const rcaspParty = (ctx) => path(ctx.rcasp, "RCASP_ID", "Entity") || path(ctx.rcasp, "RCASP_ID", "Individual");
  // Insert an identifier element straight after the party's last ResCountryCode/TIN/IN, per the schema order.
  const insertAfterIds = (party, el) => {
    let last = null;
    for (let n = party.firstElementChild; n; n = n.nextElementSibling) {
      if (n.namespaceURI === CARF_NS && ["ResCountryCode", "TIN", "IN"].includes(n.localName)) last = n;
    }
    party.insertBefore(el, last ? last.nextSibling : party.firstChild);
    return el;
  };
  const rcaspTin = (ctx, br) => need(child(rcaspParty(ctx), CARF_NS, "TIN"), br.id + ": the RCASP has no TIN.");
  const headerEl = (ctx, local) => need(child(ctx.header, CARF_NS, local), "MessageSpec has no " + local);
  const yearOf = (period) => parseInt(String(period).slice(0, 4), 10);
  const stripComments = (el) => {
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 8) el.removeChild(n);
      else if (n.nodeType === 1) stripComments(n);
    }
  };
  // Make the RCASP a resend (OECD0): DocRefId as given, CorrDocRefId kept or removed.
  function resendRcasp(ctx, br, docRefId, keepCorr, text) {
    need(ctx.rcasp, br.id + " needs an RCASP.");
    setDocType(ctx.rcasp, "OECD0");
    stfChild(ctx.rcasp, "DocRefId").textContent = docRefId;
    if (keepCorr) setCorr(ctx.rcasp, docRefId); else removeCorr(ctx.rcasp);
    ctx.note(br, stfChild(ctx.rcasp, "DocTypeIndic"), text);
  }
  function shiftPeriod(s) {
    const y = yearOf(s.period);
    s.period = (y - 1 >= 2026 ? y - 1 : y + 1) + String(s.period).slice(4);
  }
  function notePeriod(ctx, br, extra) {
    ctx.note(br, headerEl(ctx, "ReportingPeriod"),
      "ReportingPeriod changed from " + ctx.orig.period + " to " + ctx.settings.period +
      " (MessageRefId and DocRefIds use the new year)" + (extra || ""));
  }

  const BR_RULES = [
    {
      id: "BR-001", scenario: "01-002", area: "Threat Scan", outcome: "BR50005",
      what: "Submit file that triggers BR50005 Failed Threat Scan",
      how: "Adds the SQL-injection sequence /* to the first CryptoUser's CryptoAsset value (Bitcoin /*).",
      modes: ALL,
      first(ctx, br, el) {
        const a = need(firstOf(el, "CryptoAsset"), "BR-001: the first CryptoUser has no CryptoAsset.");
        a.textContent = a.textContent + " /*";
        ctx.note(br, a, "slash-asterisk SQL injection sequence added to CryptoAsset");
      },
    },
    {
      id: "BR-002", scenario: "01-003", area: "Whitespace", outcome: "Temp 1",
      what: "Submit file containing invalid whitespace values",
      how: "The first CryptoUser's City (a StringMin1 element) is set to three spaces, which is empty after whitespace collapse.",
      modes: ALL,
      first(ctx, br, el) {
        const c = need(userCity(el), "BR-002: the first CryptoUser has no City.");
        c.textContent = "   ";
        ctx.note(br, c, "City is whitespace only, empty after whitespace collapse");
      },
    },
    {
      id: "BR-003", scenario: "01-004", area: "Test Data", outcome: "BR50010",
      what: "Submit test data in production submission",
      how: "Every DocTypeIndic is switched to its test-data value: OECD0→OECD10, OECD1→OECD11, OECD2→OECD12, OECD3→OECD13.",
      modes: ALL, group: "doctype",
      file(ctx, br) { if (ctx.rcasp) this.every(ctx, br, ctx.rcasp); },
      every(ctx, br, el) {
        const t = stfChild(el, "DocTypeIndic");
        const map = { OECD0: "OECD10", OECD1: "OECD11", OECD2: "OECD12", OECD3: "OECD13" };
        const old = t && t.textContent.trim();
        if (!map[old]) return;
        t.textContent = map[old];
        ctx.note(br, t, old + " changed to test-data value " + map[old]);
      },
    },
    {
      id: "BR-004", scenario: "01-005", area: "Emoji Validation", outcome: "Temp 19",
      what: "Submit file containing emoji characters",
      how: "A literal emoji (😀) is added to the first CryptoUser's first name.",
      modes: ALL,
      first(ctx, br, el) {
        const n = need(userFirstName(el), "BR-004: the first CryptoUser has no name.");
        n.textContent = n.textContent + " 😀";
        ctx.note(br, n, "emoji added to the first name");
      },
    },
    {
      id: "BR-005", scenario: "01-006", area: "Multiple RCASP", outcome: "Temp 2",
      what: "Submit file containing multiple RCASP identifiers",
      how: "A second CARFBody containing a copy of the RCASP (DocRefId …-RCASP000002) is added; CARFBody may only appear once.",
      modes: ALL,
      file(ctx, br) {
        need(ctx.rcasp, "BR-005 needs an RCASP.");
        ctx.after.push(() => {
          const body2 = ctx.body.cloneNode(false);
          const r2 = ctx.rcasp.cloneNode(true);
          stripComments(r2);
          stfChild(r2, "DocRefId").textContent = ctx.docBase + "-RCASP000002";
          body2.appendChild(r2);
          ctx.noteBefore(br, r2, "second CARFBody added to the same message");
          ctx.extraBodies.push(body2);
        });
      },
    },
    {
      id: "BR-006", scenario: "01-007", area: "Active RCASP", outcome: "Temp 3",
      what: "SendingEntityIN does not match active RCASP",
      how: "SendingEntityIN is set to ZZCAR0000000000 (not a live RCASP ID). The MessageRefId and DocRefIds are rebuilt with it so they stay consistent.",
      modes: ALL,
      prepare(s) { s.entity = "ZZCAR0000000000"; },
      file(ctx, br) {
        ctx.note(br, headerEl(ctx, "SendingEntityIN"), "SendingEntityIN changed from " + ctx.orig.entity + " to an ID that is not a live RCASP");
      },
    },
    {
      id: "BR-007", scenario: "01-007", area: "Message Reference", outcome: "BR50008",
      what: "Invalid MessageRefId format",
      how: "MessageRefId starts with XX instead of GB (e.g. XX2026GB-…). DocRefIds and the filename follow it.",
      modes: ALL, group: "msgref",
      prepare(s) { s.refCountry = "XX"; },
      file(ctx, br) {
        ctx.note(br, headerEl(ctx, "MessageRefId"), "MessageRefId starts with XX instead of GB");
      },
    },
    {
      id: "BR-008", scenario: "01-007", area: "Message Reference", outcome: "BR50009",
      what: "Duplicate MessageRefId",
      how: "Correction/deletion: reuses the previous file's MessageRefId. New: reuses the last MessageRefId generated in this browser (that file must have been submitted). DocRefIds get an extra unique part so they don't clash.",
      modes: ALL, group: "msgref",
      prepare(s, info) {
        s.ref = need(info.prevRef || info.lastRef,
          "BR-008 needs an earlier MessageRefId to reuse. Generate and submit a file first, or use a correction/deletion.");
        s.docExtra = "-" + uniqueHex(6);
      },
      file(ctx, br) {
        ctx.note(br, headerEl(ctx, "MessageRefId"),
          "MessageRefId reused from " + (ctx.prevRef ? "the previous file" : "the last file generated in this browser"));
      },
    },
    {
      id: "BR-009", scenario: "01-007", area: "Filename Validation", outcome: "Temp 13",
      what: "Filename does not match MessageRefId",
      how: "The downloaded file is named <MessageRefId>-RENAMED.xml instead of <MessageRefId>.xml.",
      modes: ALL,
      file(ctx, br) {
        ctx.filenameSuffix = "-RENAMED";
        ctx.fileNote(br, "filename has -RENAMED added so it no longer matches the MessageRefId");
      },
    },
    {
      id: "BR-010", scenario: "01-007", area: "Reporting Period", outcome: "Temp 4",
      what: "Reporting period end date is not 31 December",
      how: "ReportingPeriod is set to 30 June of the same year (e.g. 2026-06-30).",
      modes: ALL, group: "period",
      prepare(s) { s.period = yearOf(s.period) + "-06-30"; },
      file(ctx, br) { notePeriod(ctx, br); },
    },
    {
      id: "BR-011", scenario: "01-007", area: "Reporting Period", outcome: "Temp 5",
      what: "Reporting period start year invalid",
      how: "ReportingPeriod is set to 2025-12-31 (earlier than 2026).",
      modes: ALL, group: "period",
      prepare(s) { s.period = "2025-12-31"; },
      file(ctx, br) { notePeriod(ctx, br); },
    },
    {
      id: "BR-012", scenario: "01-007", area: "Reporting Period", outcome: "Temp 6",
      what: "Future reporting period submitted",
      how: "ReportingPeriod is set to 31 December next year (beyond the end of the current calendar year).",
      modes: ALL, group: "period",
      prepare(s) { s.period = new Date().getUTCFullYear() + 1 + "-12-31"; },
      file(ctx, br) { notePeriod(ctx, br); },
    },
    {
      id: "BR-013", scenario: "01-007", area: "Message Type 703", outcome: "BR80015",
      what: "MessageTypeIndic 703 contains CARF body",
      how: "MessageTypeIndic is set to CARF703 (nil report) while the CARFBody is kept.",
      modes: ALL,
      file(ctx, br) {
        const t = headerEl(ctx, "MessageTypeIndic");
        const old = t.textContent.trim();
        t.textContent = "CARF703";
        ctx.note(br, t, "MessageTypeIndic changed from " + old + " to CARF703 but the CARFBody is still present");
      },
    },
    {
      id: "BR-014", scenario: "01-008", area: "Amount Validation", outcome: "BR60001",
      what: "Amount less than zero",
      how: "The first CryptoUser's first Amount is set to -1.00 (Amount must be 0 or more).",
      modes: ALL,
      first(ctx, br, el) {
        const a = need(firstOf(el, "Amount"), "BR-014: the first CryptoUser has no Amount.");
        const old = a.textContent.trim();
        a.textContent = "-1.00";
        ctx.note(br, a, "Amount changed from " + old + " to -1.00");
      },
    },
    {
      id: "BR-015", scenario: "01-008", area: "Controlling Person", outcome: "BR60002",
      what: "ControllingPerson present for an Individual CryptoUser",
      how: "A ControllingPerson (copy of the user's Individual details, CtrlgPersonType CARF801) is added after UserID on the first CryptoUser, who is an Individual.",
      modes: ALL,
      first(ctx, br, el) {
        const ind = need(userIndividual(el), "BR-015: the first CryptoUser is not an Individual.");
        const uid = child(el, CARF_NS, "UserID");
        const cp = mkCarf(el, "ControllingPerson");
        const cpInd = ind.cloneNode(true);
        stripComments(cpInd);
        cp.appendChild(cpInd);
        cp.appendChild(mkCarf(el, "CtrlgPersonType", "CARF801"));
        el.insertBefore(cp, uid.nextSibling);
        ctx.note(br, cp, "ControllingPerson added although the CryptoUser is an Individual");
      },
    },
    {
      id: "BR-016", scenario: "01-008", area: "Birth Date", outcome: "BR60007",
      what: "Invalid birth date range",
      how: "The first CryptoUser's BirthDate is set to 1899-12-31 (must be 1900 or later).",
      modes: ALL,
      first(ctx, br, el) {
        const b = need(path(el, "UserID", "Individual", "BirthInfo", "BirthDate"), "BR-016: the first CryptoUser has no BirthDate.");
        const old = b.textContent.trim();
        b.textContent = "1899-12-31";
        ctx.note(br, b, "BirthDate changed from " + old + " to 1899-12-31");
      },
    },
    {
      id: "BR-019", scenario: "01-008", area: "Individual RCASP", outcome: "BR60009",
      what: "Missing or invalid birth date for Individual RCASP",
      how: "The RCASP is changed from an Entity to an Individual (same TIN and address) with BirthDate 1990-01-01; an Individual RCASP must use 1900-01-01.",
      modes: ALL,
      file(ctx, br) {
        const id = need(path(ctx.rcasp, "RCASP_ID"), "BR-019 needs an RCASP.");
        const ent = need(child(id, CARF_NS, "Entity"), "BR-019: the RCASP is already an Individual.");
        const ind = mkCarf(ent, "Individual");
        for (const e of children(ent, CARF_NS, "ResCountryCode")) ind.appendChild(e.cloneNode(true));
        for (const e of children(ent, CARF_NS, "TIN")) ind.appendChild(e.cloneNode(true));
        const name = mkCarf(ent, "Name");
        name.appendChild(mkCarf(ent, "FirstName", "Individual"));
        name.appendChild(mkCarf(ent, "LastName", "RCASP"));
        ind.appendChild(name);
        for (const e of children(ent, CARF_NS, "Address")) ind.appendChild(e.cloneNode(true));
        const bi = mkCarf(ent, "BirthInfo");
        bi.appendChild(mkCarf(ent, "BirthDate", "1990-01-01"));
        ind.appendChild(bi);
        id.replaceChild(ind, ent);
        ctx.note(br, ind, "RCASP changed to an Individual with BirthDate 1990-01-01 instead of 1900-01-01");
      },
    },
    {
      id: "BR-020", scenario: "01-008", area: "TIN Validation", outcome: "Temp 8",
      what: "Invalid TIN supplied (NOTIN rules)",
      how: "The first CryptoUser's TIN is set to NOTIN but keeps issuedBy and has no unknown=\"true\".",
      modes: ALL, group: "tinUser",
      first(ctx, br, el) {
        const t = need(userTin(el), "BR-020: the first CryptoUser has no TIN.");
        t.textContent = "NOTIN";
        t.removeAttribute("unknown");
        if (!t.hasAttribute("issuedBy")) t.setAttribute("issuedBy", "GB");
        ctx.note(br, t, "TIN is NOTIN but issuedBy is present and unknown=true is missing");
      },
    },
    {
      id: "BR-021", scenario: "01-008", area: "TIN Validation", outcome: "BR60008",
      what: "Unknown TIN supplied",
      how: "unknown=\"true\" is added to the first CryptoUser's TIN while it keeps a real value (should be NOTIN). Also breaks Temp 9.",
      modes: ALL, group: "tinUser",
      first(ctx, br, el) {
        const t = need(userTin(el), "BR-021: the first CryptoUser has no TIN.");
        t.setAttribute("unknown", "true");
        ctx.note(br, t, "unknown=true on a TIN that is not NOTIN");
      },
    },
    {
      id: "BR-022", scenario: "01-008", area: "TIN Validation (Individual)", outcome: "Temp 12",
      what: "Invalid individual IIN: issuedBy missing",
      how: "An IIN element (value IIN0000000001, not NOTIN) with no issuedBy attribute is added after the TIN of the first CryptoUser, who is an Individual.",
      modes: ALL,
      first(ctx, br, el) {
        const ind = need(userIndividual(el), "BR-022: the first CryptoUser is not an Individual.");
        const iin = insertAfterIds(ind, mkCarf(el, "IIN", "IIN0000000001"));
        ctx.note(br, iin, "IIN is not NOTIN but has no issuedBy");
      },
    },
    {
      id: "BR-023", scenario: "01-008", area: "Correction Validation", outcome: "Temp 16",
      what: "CorrDocRefId present on an OECD0 (resend) record",
      how: "The RCASP is sent as a resend (OECD0, DocRefId = the previous RCASP DocRefId) but still carries a CorrDocRefId.",
      modes: CD, group: "rcaspdoc",
      file(ctx, br) {
        resendRcasp(ctx, br, need(ctx.prevRcaspDocRefId, "BR-023: the previous RCASP has no DocRefId."), true,
          "RCASP is OECD0 (resend) but has a CorrDocRefId");
      },
    },
    {
      id: "BR-025", scenario: "01-009", area: "Resend Option", outcome: "BR80013",
      what: "Invalid resend scenario: unknown DocRefId",
      how: "The RCASP is sent as a resend (OECD0) with a DocRefId that was never submitted (…-RCASP999999).",
      modes: ALL, group: "rcaspdoc",
      file(ctx, br) {
        resendRcasp(ctx, br, (ctx.prevRef || ctx.docBase) + "-RCASP999999", false,
          "RCASP is OECD0 (resend) with a DocRefId that was never submitted");
      },
    },
    {
      id: "BR-026", scenario: "01-010", area: "DocRefId", outcome: "BR80014",
      what: "Invalid DocRefId: resend of an outdated RCASP",
      how: "The RCASP is sent as a resend (OECD0) using an RCASP DocRefId that a later correction has replaced. The previous file must be a correction (CARF702).",
      modes: CD, group: "rcaspdoc",
      file(ctx, br) {
        const old = need(ctx.prevRcaspCorr,
          "BR-026 needs the previous file to be a correction (CARF702), so there is an outdated RCASP DocRefId to resend.");
        resendRcasp(ctx, br, old, false, "RCASP is OECD0 (resend) using an outdated RCASP DocRefId");
      },
    },
    {
      id: "BR-027", scenario: "01-011", area: "Reporting Period Change", outcome: "Temp 15",
      what: "Correction changes reporting period",
      how: "ReportingPeriod is moved one year from the previous file's (forward if the previous year is 2026, which also breaks Temp 6).",
      modes: ["correction"], group: "period",
      prepare(s) { shiftPeriod(s); },
      file(ctx, br) { notePeriod(ctx, br, ", RCASP is OECD2"); },
    },
    {
      id: "BR-028", scenario: "01-012", area: "DocRefId Format", outcome: "BR80001",
      what: "Invalid DocRefId format",
      how: "The first CryptoUser's DocRefId is replaced with INVALIDDOCREF<random>, which does not start with the MessageRefId.",
      modes: ALL, group: "docref",
      first(ctx, br, el) {
        const r = need(stfChild(el, "DocRefId"), "BR-028: the first CryptoUser has no DocRefId.");
        r.textContent = "INVALIDDOCREF" + uniqueHex(12);
        ctx.note(br, r, "DocRefId does not start with the MessageRefId");
      },
    },
    {
      id: "BR-029", scenario: "01-012", area: "CorrDocRefId", outcome: "BR80004",
      what: "CorrDocRefId on new (OECD1) data",
      how: "The first CryptoUser (OECD1) is given a CorrDocRefId, which only OECD2/OECD3 may have.",
      modes: ["new"], group: "corr",
      first(ctx, br, el) {
        const c = setCorr(el, ctx.docBase + "-USER999999");
        ctx.note(br, c, "CorrDocRefId added to a new OECD1 record");
      },
    },
    {
      id: "BR-030", scenario: "01-013", area: "Duplicate DocRefId", outcome: "BR80000",
      what: "Duplicate DocRefId submitted",
      how: "An extra copy of the first CryptoUser is added with the same DocRefId.",
      modes: ALL, group: "docref",
      first(ctx, br, el) {
        const dup = el.cloneNode(true);
        stripComments(dup);
        if (ctx.mode !== "new" && ctx.prevSecondDocRefId) setCorr(dup, ctx.prevSecondDocRefId);
        ctx.note(br, stfChild(dup, "DocRefId"), "same DocRefId as the record above" +
          (ctx.mode !== "new" && !ctx.prevSecondDocRefId ? " (CorrDocRefId also duplicated: the previous file has only one CryptoUser)" : ""));
        ctx.extraRecords.push(dup);
      },
    },
    {
      id: "BR-031", scenario: "01-014", area: "RCASP Nexus", outcome: "BR60011",
      what: "RCASP has no OtherNexus or CryptoUser",
      how: "A new (CARF701) submission with every CryptoUsers record removed and no OtherNexus on the RCASP.",
      modes: ["new"], group: "records", removesRecords: true,
      file(ctx, br) {
        ctx.bodyNote(br, "all CryptoUsers removed; the RCASP has no OtherNexus");
        ctx.noRecords = true;
      },
    },
    {
      id: "BR-032", scenario: "01-014", area: "DocTypeIndic", outcome: "BR80010",
      what: "Invalid DocTypeIndic combination",
      how: "In a CARF702, the first CryptoUser is set to OECD1 (new data, CorrDocRefId removed); CARF702 only allows OECD0/2/3.",
      modes: CD, group: "doctype",
      first(ctx, br, el) {
        setDocType(el, "OECD1");
        removeCorr(el);
        ctx.note(br, stfChild(el, "DocTypeIndic"), "OECD1 record inside a CARF702 message");
      },
    },
    {
      id: "BR-033", scenario: "01-015", area: "CorrDocRefId", outcome: "BR80005",
      what: "Missing CorrDocRefId",
      how: "The first CryptoUser's CorrDocRefId is removed (OECD2/OECD3 must have one).",
      modes: CD, group: "corr",
      first(ctx, br, el) {
        removeCorr(el);
        ctx.note(br, stfChild(el, "DocRefId"), "CorrDocRefId removed from this OECD2/OECD3 record");
      },
    },
    {
      id: "BR-034", scenario: "01-016", area: "CorrDocRefId", outcome: "BR80011",
      what: "Duplicate CorrDocRefId",
      how: "An extra copy of the first CryptoUser is added with a new DocRefId but the same CorrDocRefId.",
      modes: CD,
      first(ctx, br, el) {
        const dup = el.cloneNode(true);
        stripComments(dup);
        stfChild(dup, "DocRefId").textContent = ctx.docBase + "-USERDUPCORR";
        const c = need(stfChild(dup, "CorrDocRefId"), "BR-034: the first CryptoUser has no CorrDocRefId (it can't be combined with BR-033).");
        ctx.note(br, c, "same CorrDocRefId as the record above");
        ctx.extraRecords.push(dup);
      },
    },
    {
      id: "BR-035", scenario: "01-016", area: "CorrDocRefId", outcome: "BR80002",
      what: "Unknown CorrDocRefId",
      how: "The first CryptoUser's CorrDocRefId is set to <previous MessageRefId>-USER99999999, which was never submitted.",
      modes: CD, group: "corr",
      first(ctx, br, el) {
        const c = setCorr(el, ctx.prevRef + "-USER99999999");
        ctx.note(br, c, "CorrDocRefId points to a record that was never submitted");
      },
    },
    {
      id: "BR-036", scenario: "01-017", area: "CorrDocRefId", outcome: "BR80003",
      what: "Invalid CorrDocRefId value (outdated record)",
      how: "The first CryptoUser's CorrDocRefId points at a version of the record that a later correction replaced. The previous file must be a correction (CARF702).",
      modes: CD, group: "corr",
      first(ctx, br, el) {
        const old = need(ctx.prevFirstCorr,
          "BR-036 needs the previous file to be a correction (CARF702), so there is an outdated DocRefId to point at.");
        const c = setCorr(el, old);
        ctx.note(br, c, "CorrDocRefId points to a version that has already been corrected");
      },
    },
    {
      id: "BR-037", scenario: "01-018", area: "Correction Validation", outcome: "Temp 18",
      what: "CryptoUser correction not related to its RCASP",
      how: "The first CryptoUser's CorrDocRefId is set to a CryptoUser DocRefId from a different RCASP (enter it below).",
      modes: CD, group: "corr",
      param: { label: "CryptoUser DocRefId from a different RCASP", placeholder: "GB2026GB-ZXCAR…-…-USER000001" },
      first(ctx, br, el) {
        const other = need((ctx.params["BR-037"] || "").trim(), "BR-037 needs a CryptoUser DocRefId from a different RCASP. Enter it in the BR pop-up.");
        const c = setCorr(el, other);
        ctx.note(br, c, "CorrDocRefId points to a CryptoUser that belongs to a different RCASP");
      },
    },
    {
      id: "BR-038", scenario: "01-018", area: "Reporting Period", outcome: "Temp 15",
      what: "Correction attempts reporting period change",
      how: "Same execution as BR-027: ReportingPeriod is moved one year from the previous file's while the RCASP is OECD2.",
      modes: ["correction"], group: "period",
      prepare(s) { shiftPeriod(s); },
      file(ctx, br) { notePeriod(ctx, br, ", RCASP is OECD2"); },
    },
    {
      id: "BR-039", scenario: "01-019", area: "Deletion Validation", outcome: "BR80009",
      what: "Delete RCASP without deleting all CryptoUsers",
      how: "In a deletion, the RCASP is OECD3 but the first CryptoUser is set to OECD2 (corrected, not deleted).",
      modes: ["deletion"], group: "doctype",
      first(ctx, br, el) {
        setDocType(el, "OECD2");
        ctx.note(br, stfChild(el, "DocTypeIndic"), "CryptoUser not deleted while its RCASP is deleted");
      },
    },
    {
      id: "BR-040", scenario: "01-008", area: "TIN Validation", outcome: "Temp 9",
      what: "TIN attributes do not comply with TIN rules",
      how: "The issuedBy attribute is removed from the RCASP's TIN, which is not NOTIN.",
      modes: ALL, group: "tinRcasp",
      file(ctx, br) {
        const t = rcaspTin(ctx, br);
        t.removeAttribute("issuedBy");
        ctx.note(br, t, "issuedBy removed from a TIN that is not NOTIN");
      },
    },
    {
      id: "BR-041", scenario: "01-008", area: "IN Validation (INType)", outcome: "Temp 10",
      what: "IN missing mandatory issuedBy or INType",
      how: "An IN element (value IN0000000001, not NOTIN) with neither issuedBy nor INType is added after the RCASP Entity's TIN.",
      modes: ALL, group: "in",
      file(ctx, br) {
        const ent = need(path(ctx.rcasp, "RCASP_ID", "Entity"), "BR-041: the RCASP is not an Entity.");
        const inEl = insertAfterIds(ent, mkCarf(ent, "IN", "IN0000000001"));
        ctx.note(br, inEl, "IN is not NOTIN but has no issuedBy or INType");
      },
    },
    {
      id: "BR-042", scenario: "01-008", area: "IN Validation (INType)", outcome: "Temp 11",
      what: "IN is NOTIN and INType is not Other",
      how: "An IN element with value NOTIN, issuedBy=\"GB\" and INType=\"LEI\" is added after the RCASP Entity's TIN.",
      modes: ALL, group: "in",
      file(ctx, br) {
        const ent = need(path(ctx.rcasp, "RCASP_ID", "Entity"), "BR-042: the RCASP is not an Entity.");
        const inEl = mkCarf(ent, "IN", "NOTIN");
        inEl.setAttribute("issuedBy", "GB");
        inEl.setAttribute("INType", "LEI");
        insertAfterIds(ent, inEl);
        ctx.note(br, inEl, "IN is NOTIN with INType LEI instead of Other");
      },
    },
    {
      id: "BR-043", scenario: "01-009", area: "OECD0 Validation", outcome: "BR80008",
      what: "OECD0 used outside the RCASP element",
      how: "The first CryptoUser's DocTypeIndic is set to OECD0 (only the RCASP may use it).",
      modes: ALL, group: "doctype",
      first(ctx, br, el) {
        setDocType(el, "OECD0");
        ctx.note(br, stfChild(el, "DocTypeIndic"), "OECD0 used on a CryptoUser");
      },
    },
    {
      id: "BR-044", scenario: "01-012", area: "CorrMessageRefId Validation", outcome: "BR80006",
      what: "CorrMessageRefId within DocSpec",
      how: "A CorrMessageRefId (previous or current MessageRefId) is added to the first CryptoUser's DocSpec.",
      modes: ALL,
      first(ctx, br, el) {
        const cm = stfEl(el, "CorrMessageRefId", ctx.prevRef || ctx.ref);
        docSpec(el).insertBefore(cm, stfChild(el, "CorrDocRefId"));
        ctx.note(br, cm, "CorrMessageRefId must not be used in DocSpec");
      },
    },
    {
      id: "BR-045", scenario: "01-005", area: "Emoji Validation", outcome: "Temp 19",
      what: "Submit file containing emoji Unicode characters",
      how: "A multi-character emoji sequence (👨‍💻, joined with a zero-width joiner) is added to the first CryptoUser's last name.",
      modes: ALL,
      first(ctx, br, el) {
        const n = need(userLastName(el), "BR-045: the first CryptoUser has no name.");
        n.textContent = n.textContent + " 👨‍💻";
        ctx.note(br, n, "emoji sequence with a zero-width joiner added to the last name");
      },
    },
    {
      id: "BR-046", scenario: "01-014", area: "CryptoUsers Validation", outcome: "Temp 20",
      what: "CARF702/OECD0 submission without CryptoUsers",
      how: "The RCASP is a valid resend (OECD0, previous RCASP DocRefId, no CorrDocRefId) and every CryptoUsers record is removed.",
      modes: CD, group: "rcaspdoc", removesRecords: true,
      file(ctx, br) {
        resendRcasp(ctx, br, need(ctx.prevRcaspDocRefId, "BR-046: the previous RCASP has no DocRefId."), false,
          "RCASP is OECD0 (resend) and all CryptoUsers are removed");
        ctx.noRecords = true;
      },
    },
    {
      id: "BR-047", scenario: "01-014", area: "Nexus Validation", outcome: "Temp 22",
      what: "RCASP without a Nexus element",
      how: "The RCASP's Nexus element is removed.",
      modes: ALL, group: "nexus",
      file(ctx, br) {
        const n = need(child(ctx.rcasp, CARF_NS, "Nexus"), "BR-047: the RCASP has no Nexus.");
        ctx.noteBefore(br, n, "Nexus element removed (was " + n.textContent.trim() + ")");
        n.parentNode.removeChild(n);
      },
    },
    {
      id: "BR-048", scenario: "01-014", area: "Nexus Validation", outcome: "Temp 23",
      what: "Nexus or OtherNexus with value CARF906 or CARF907",
      how: "The RCASP's Nexus is set to CARF906.",
      modes: ALL, group: "nexus",
      file(ctx, br) {
        const n = need(child(ctx.rcasp, CARF_NS, "Nexus"), "BR-048: the RCASP has no Nexus.");
        const old = n.textContent.trim();
        n.textContent = "CARF906";
        ctx.note(br, n, "Nexus changed from " + old + " to CARF906");
      },
    },
  ];

  // Check a selection for a given mode; returns rules in list order.
  function resolveBRs(ids, mode) {
    const picked = BR_RULES.filter((r) => (ids || []).includes(r.id));
    const groups = {};
    for (const r of picked) {
      if (!r.modes.includes(mode)) throw new Error(r.id + " isn't available for a " + mode + ".");
      if (r.group) {
        if (groups[r.group]) throw new Error(groups[r.group] + " and " + r.id + " change the same thing; pick one.");
        groups[r.group] = r.id;
      }
    }
    const remover = picked.find((r) => r.removesRecords);
    const needsRec = picked.find((r) => r.first);
    if (remover && needsRec) throw new Error(remover.id + " removes the CryptoUsers, so it can't be combined with " + needsRec.id + ".");
    return picked;
  }

  // Note text must not itself contain anything on the threat-scan list.
  const safeNote = (s) => s.replace(/[<>"'&]/g, "").replace(/-{2,}/g, "-").replace(/\/\*/g, "/ *");

  function makeContext(base) {
    const ctx = Object.assign({
      fileNotes: [], bodyNotes: [], extraRecords: [], extraBodies: [], after: [], changes: [],
      noRecords: false, filenameSuffix: "", comments: true, params: {},
    }, base);
    const text = (br, t) => " " + safeNote(br.id + " (" + br.outcome + "): " + t) + " ";
    const record = (br, t) => ctx.changes.push({ id: br.id, outcome: br.outcome, text: safeNote(t) });
    const make = (near, br, t) => (near ? near.ownerDocument : ctx.doc).createComment(text(br, t));
    ctx.note = (br, el, t) => { record(br, t); if (ctx.comments) el.parentNode.insertBefore(make(el, br, t), el.nextSibling); };
    ctx.noteBefore = (br, el, t) => { record(br, t); if (ctx.comments) el.parentNode.insertBefore(make(el, br, t), el); };
    ctx.fileNote = (br, t) => { record(br, t); if (ctx.comments) ctx.fileNotes.push(text(br, t)); };
    ctx.bodyNote = (br, t) => { record(br, t); if (ctx.comments) ctx.bodyNotes.push(text(br, t)); };
    return ctx;
  }

  const runEvery = (ctx, el) => { for (const br of ctx.brs) if (br.every) br.every(ctx, br, el); };
  const runFirst = (ctx, el) => { for (const br of ctx.brs) if (br.first) br.first(ctx, br, el); };

  // Run the prepare phase: returns settings for the sending entity,
  // reporting period and MessageRefId.
  function prepare(rules, s, info) {
    const orig = { entity: s.entity, period: s.period };
    for (const br of rules) if (br.prepare) br.prepare(s, info);
    return orig;
  }

  // ------------------------------------------------------------
  // Assemble and stream the output file
  //   o.count / o.get(i)  real records, 1-based, already prepared
  //   o.templateEl        marker template for further records
  //   o.values(k, index)  marker values for template record k
  //   o.fill              true = fill to target with the template
  //   o.fillIsPadding     count template records as made-up padding
  //   o.forceFirst        always include record 1 (new submissions)
  // ------------------------------------------------------------
  async function assemble(ctx, o) {
    const { target, onProgress } = o;

    for (const br of ctx.brs) if (br.file) br.file(ctx, br);
    for (const fn of ctx.after) fn();

    if (ctx.brs.length && ctx.comments) {
      ctx.fileNotes.unshift(" TESTING MODE: business-rule triggers applied: " +
        ctx.brs.map((b) => b.id).join(", ") + ". This file is meant to fail. ");
    }

    let tpl = null;
    if (o.templateEl && o.fill && !ctx.noRecords) {
      runEvery(ctx, o.templateEl);
      tpl = compileTemplate(prettify(toXml(o.templateEl), 2));
    }

    const root = ctx.root;
    const body = ctx.body;
    const prefix =
      XML_DECL +
      ctx.fileNotes.map((t) => "\n<!--" + t + "-->").join("") +
      prettify(
        openTag(root) + toXml(ctx.header) + openTag(body) +
        ctx.bodyNotes.map((t) => "<!--" + t + "-->").join("") +
        (ctx.rcasp ? toXml(ctx.rcasp) : ""), 0);
    const suffix =
      prettify("</" + body.nodeName + ">", 2) +
      ctx.extraBodies.map((b) => prettify(toXml(b), 1)).join("") +
      prettify("</" + root.nodeName + ">", 1) + "\n";

    const parts = [prefix];
    let batch = [];
    let size = byteLen(prefix) + byteLen(suffix);
    let real = 0, padded = 0, extra = 0;
    const flush = async (progress) => {
      parts.push(batch.join(""));
      batch = [];
      onProgress(progress);
      await tick();
    };

    if (!ctx.noRecords) {
      for (let i = 1; i <= o.count; i++) {
        const el = o.get(i);
        runEvery(ctx, el);
        let xml;
        if (i === 1) {
          runFirst(ctx, el);
          xml = prettify(toXml(el), 2) + ctx.extraRecords.map((e) => prettify(toXml(e), 2)).join("");
        } else {
          xml = prettify(toXml(el), 2);
        }
        const n = byteLen(xml);
        // Never add a partial record; record 1 is always kept for new submissions.
        if (target !== null && size + n > target && !(i === 1 && o.forceFirst)) break;
        batch.push(xml);
        size += n;
        real++;
        if (i === 1) extra = ctx.extraRecords.length;
        if (batch.length >= 500) await flush(target !== null ? size / target : i / o.count);
      }

      if (tpl && target !== null && real === o.count) {
        for (let k = 1; ; k++) {
          const xml = fillTemplate(tpl, o.values(k, o.count + k));
          const n = byteLen(xml);
          if (size + n > target) break;
          batch.push(xml);
          size += n;
          if (o.fillIsPadding) padded++; else real++;
          if (batch.length >= 2000) await flush(size / target);
        }
      }

      if (real === 0 && ctx.brs.some((b) => b.first)) {
        throw new Error("The selected BR rules need at least one CryptoUser, but none fitted in the file.");
      }
    }
    parts.push(batch.join(""), suffix);

    const blob = new Blob(parts, { type: "application/xml" });
    return { blob, real, padded, extra, filename: ctx.ref + ctx.filenameSuffix + ".xml" };
  }

  function brSummary(ctx, notes, summary) {
    if (!ctx.brs.length) return;
    summary.push(["BR triggers", ctx.brs.map((b) => b.id).join(", ")]);
    notes.push("Testing mode: " + ctx.brs.length + " business-rule trigger" + (ctx.brs.length === 1 ? "" : "s") +
      " applied (" + ctx.brs.map((b) => b.id + " → " + b.outcome).join(", ") + ")." +
      (ctx.comments
        ? " Each change has an XML comment next to the tag it changed. Comments contain a double dash, which may also trigger BR50005."
        : " Notes were not written into the file; see the list of changes below."));
  }

  // ------------------------------------------------------------
  // NEW SUBMISSION (CARF701 / OECD1)
  // ------------------------------------------------------------

  async function generateNew({
    sendingEntity, fileSize, verify = true, brs = [], params = {}, comments = true, lastRef = null, onProgress = () => {},
  }) {
    const entityIn = (sendingEntity || "").trim();
    if (!entityIn) throw new Error("Sending entity cannot be blank");
    if (entityIn.length > 200) throw new Error("Sending entity exceeds 200 characters");
    if (!/^[A-Za-z0-9_-]+$/.test(entityIn)) throw new Error("Sending entity must contain only letters, digits, _ or -");

    const target = parseSize(fileSize);
    const rules = resolveBRs(brs, "new");

    const s = { entity: entityIn, period: "2026-12-31", ref: null, refCountry: null, docExtra: "" };
    const orig = prepare(rules, s, { mode: "new", prevRef: null, lastRef, params });
    const ref = s.ref || (s.refCountry || "GB") + yearOf(s.period) + "GB-" + s.entity + "-" + uniqueHex(12);
    const docBase = ref + s.docExtra;

    const doc = parseXmlText(newSkeleton(s.entity, s.period, ref, docBase), "Skeleton");
    const root = doc.documentElement;
    const body = child(root, CARF_NS, "CARFBody");
    const first = child(body, CARF_NS, "CryptoUsers");

    const ctx = makeContext({
      mode: "new", brs: rules, doc, root, body, ref, docBase, lastRef, params, comments, orig, settings: s,
      header: child(root, CARF_NS, "MessageSpec"),
      rcasp: child(body, CARF_NS, "RCASP"),
    });

    const out = await assemble(ctx, {
      target, onProgress,
      count: 1,
      get: () => first,
      templateEl: parseRecord(cryptoUserXml("@@N6@@", "@@N10@@", docBase)),
      values: (k, i) => ({ N6: pad(i, 6), N10: pad(i, 10) }),
      fill: target !== null,
      forceFirst: true,
    });

    if (verify) await verifyBlob(out.blob);

    const records = ctx.noRecords ? 0 : out.real + out.extra;
    const notes = [];
    if (target !== null && records === 1 && out.blob.size > target) {
      notes.push("Target size is smaller than a minimal file, so one CryptoUser was still included.");
    }
    const summary = [
      ["Sending entity", s.entity],
      ["MessageRefId", ref],
      ["MessageTypeIndic", child(ctx.header, CARF_NS, "MessageTypeIndic").textContent],
      ["ReportingPeriod", s.period],
      ["CryptoUsers", records.toLocaleString()],
      ["File size", (out.blob.size / 1e6).toFixed(3) + " MB"],
      ...(target !== null ? [["Target difference", (target - out.blob.size).toLocaleString() + " bytes"]] : []),
      ["XML well-formedness", verify ? "PASSED" : "skipped"],
    ];
    brSummary(ctx, notes, summary);

    return {
      blob: out.blob, records, messageRef: ref, testing: rules.length > 0, changes: ctx.changes,
      filename: out.filename, title: "CARF XML generated", summary, notes,
      docType: "OECD1",
    };
  }

  // ------------------------------------------------------------
  // CORRECTION / DELETION (CARF702 / OECD2 or OECD3)
  // ------------------------------------------------------------

  // Template for testing-mode padding records, with @@N6@@ / @@N8@@ /
  // @@CORR@@ markers. Based on the first real record so it matches the
  // source structure; falls back to the standard synthetic record.
  function buildPadTemplate(base, docBase, newType, isCorrection) {
    if (!base) base = parseRecord(cryptoUserXml("000001", "0000000001", "TEMPLATE"));
    const u = base.cloneNode(true);
    if (isCorrection) applyTestCorrections(u, "@@N6@@", false);
    updateDocSpec(u, docBase, "USER@@N8@@", newType);
    child(docSpec(u), STF_NS, "CorrDocRefId").textContent = "@@CORR@@";
    return u;
  }

  async function generateFromPrevious(mode, {
    file, fileSize, verify = true, padToSize = false, brs = [], params = {}, comments = true, lastRef = null, onProgress = () => {},
  }) {
    const isCorrection = mode === "correction";
    const newType = isCorrection ? "OECD2" : "OECD3";
    const target = parseSize(fileSize);
    const rules = resolveBRs(brs, mode);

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

    const dsText = (el, local) => {
      const e = el && child(child(el, CARF_NS, "DocSpec"), STF_NS, local);
      return e ? e.textContent.trim() : null;
    };
    const textOf = (local, fallback) => {
      const e = child(prevHeader, CARF_NS, local);
      return e && e.textContent.trim() ? e.textContent.trim() : fallback;
    };

    // References: MessageRefId = <Transmitting><Year><Receiving>-<SendingEntityIN>-<unique>
    const s = { entity: sendingEntity, period, ref: null, refCountry: null, docExtra: "" };
    const orig = prepare(rules, s, { mode, prevRef, lastRef, params });
    const ref = s.ref ||
      (s.refCountry || textOf("TransmittingCountry", "GB")) + yearOf(s.period) + textOf("ReceivingCountry", "GB") +
      "-" + s.entity + "-" + uniqueHex(16);
    const docBase = ref + s.docExtra;

    // Header
    const header = prevHeader.cloneNode(true);
    required(header, CARF_NS, "SendingEntityIN").textContent = s.entity;
    required(header, CARF_NS, "ReportingPeriod").textContent = s.period;
    required(header, CARF_NS, "MessageRefId").textContent = ref;
    required(header, CARF_NS, "MessageTypeIndic").textContent = "CARF702";
    required(header, CARF_NS, "Timestamp").textContent = utcStamp() + "Z";

    // RCASP
    const rcasp = prevRcasp.cloneNode(true);
    if (isCorrection && !applyTestCorrections(rcasp, 1, true)) {
      throw new Error("Could not change RCASP name. Check the source XML structure.");
    }
    updateDocSpec(rcasp, docBase, "RCASP000001", newType);

    const ctx = makeContext({
      mode, brs: rules, doc, root, body: prevBody, header, rcasp, ref, docBase, prevRef, lastRef, params, comments, orig, settings: s,
      prevRcaspDocRefId: dsText(prevRcasp, "DocRefId"),
      prevRcaspCorr: dsText(prevRcasp, "CorrDocRefId"),
      prevFirstCorr: dsText(prevUsers[0], "CorrDocRefId"),
      prevSecondDocRefId: dsText(prevUsers[1], "DocRefId"),
    });

    const fill = padToSize && target !== null;
    const out = await assemble(ctx, {
      target, onProgress,
      count: prevUsers.length,
      get: (i) => {
        const user = prevUsers[i - 1].cloneNode(true);
        if (isCorrection && !applyTestCorrections(user, i, false)) {
          throw new Error("Could not change CryptoUser " + i + ". Check its name/transaction structure.");
        }
        updateDocSpec(user, docBase, "USER" + pad(i, 8), newType);
        return user;
      },
      templateEl: fill ? buildPadTemplate(prevUsers[0], docBase, newType, isCorrection) : null,
      values: (k, i) => ({ N6: pad(i, 6), N8: pad(i, 8), CORR: escText(prevRef) + "-TESTPAD" + pad(k, 8) }),
      fill,
      fillIsPadding: true,
    });

    const done = out.real;
    if (prevUsers.length && done === 0 && !ctx.noRecords) {
      throw new Error("Target size is too small to include a " + (isCorrection ? "corrected" : "deleted") + " CryptoUser. Increase the file size.");
    }

    if (verify) await verifyBlob(out.blob);

    const what = isCorrection ? "correction" : "deletion";
    const notes = [];
    if (out.padded > 0) {
      notes.push(
        "Testing mode: " + out.padded.toLocaleString() + " made-up CryptoUsers were added after the " +
        done.toLocaleString() + " real one" + (done === 1 ? "" : "s") + " to reach " + formatBytes(target) +
        ". Their CorrDocRefIds (ending -TESTPAD########) don't exist, so this file is meant to fail business-rule checks."
      );
    } else if (target !== null && !ctx.noRecords && done === prevUsers.length && target - out.blob.size > 1000) {
      const n = prevUsers.length;
      notes.push(
        "You asked for " + formatBytes(target) + ", but the previous file only has " +
        n.toLocaleString() + " CryptoUser" + (n === 1 ? "" : "s") + ", so this " + what + " is " +
        formatBytes(out.blob.size) + ". A " + what + " can only include records that were in the original submission. " +
        "To get a " + formatBytes(target) + " " + what + ", start from a new submission of at least " + formatBytes(target) + "."
      );
    }

    const verb = isCorrection ? "Corrected" : "Deleted";
    const summary = [
      ["Sending entity", s.entity],
      ["Previous message", prevRef],
      ["New MessageRefId", ref],
      ["MessageTypeIndic", child(header, CARF_NS, "MessageTypeIndic").textContent],
      ["ReportingPeriod", s.period],
      ["RCASP DocTypeIndic", ctx.rcasp ? stfChild(ctx.rcasp, "DocTypeIndic").textContent : "removed"],
      ["Available CryptoUsers", prevUsers.length.toLocaleString()],
      [verb + " CryptoUsers", (ctx.noRecords ? 0 : done).toLocaleString()],
      ...(padToSize ? [["Made-up CryptoUsers (testing)", out.padded.toLocaleString()]] : []),
      ["File size", (out.blob.size / 1e6).toFixed(3) + " MB"],
      ...(target !== null ? [["Target difference", (target - out.blob.size).toLocaleString() + " bytes"]] : []),
      ["XML well-formedness", verify ? "PASSED" : "skipped"],
    ];
    brSummary(ctx, notes, summary);

    return {
      blob: out.blob,
      records: ctx.noRecords ? 0 : done + out.padded + out.extra,
      messageRef: ref,
      testing: out.padded > 0 || rules.length > 0,
      changes: ctx.changes,
      filename: out.filename,
      title: "CARF " + what + " XML generated",
      summary,
      notes,
      docType: newType,
    };
  }

  window.CARF = {
    parseSize,
    formatBytes,
    inspectFile,
    BR_RULES: BR_RULES.map(({ id, scenario, area, outcome, what, how, modes, group, assumed, removesRecords, param }) =>
      ({ id, scenario, area, outcome, what, how, modes, group, assumed: !!assumed, removesRecords: !!removesRecords, param: param || null })),
    generateNew,
    generateCorrection: (opts) => generateFromPrevious("correction", opts),
    generateDeletion: (opts) => generateFromPrevious("deletion", opts),
  };
})();
