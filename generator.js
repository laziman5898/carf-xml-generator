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

  function parseRecord(xml) {
    const wrapped = '<carf:W xmlns:carf="' + CARF_NS + '" xmlns:stf="' + STF_NS + '">' + xml + "</carf:W>";
    return parseXmlText(wrapped, "Template").documentElement.firstElementChild;
  }

  function newSkeleton(entity, ref) {
    return (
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
      "</carf:RCASP>" +
      cryptoUserXml(pad(1, 6), pad(1, 10), ref) +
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

  // ------------------------------------------------------------
  // BUSINESS-RULE TRIGGERS (testing mode)
  //
  // Each rule can hook into three phases:
  //   file(ctx, br)        header, RCASP, body, filename, doctype
  //   every(ctx, br, el)   every CryptoUsers record
  //   first(ctx, br, el)   the first CryptoUsers record only
  // Each change leaves an XML comment next to the tag it changed.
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
  function setDocType(el, value) {
    need(stfChild(el, "DocTypeIndic"), "Record has no DocTypeIndic").textContent = value;
  }
  function removeCorr(el) {
    for (const c of children(docSpec(el), STF_NS, "CorrDocRefId")) c.parentNode.removeChild(c);
  }
  function setCorr(el, value) {
    let c = stfChild(el, "CorrDocRefId");
    if (!c) { c = stfEl(el, "CorrDocRefId", ""); docSpec(el).appendChild(c); }
    c.textContent = value;
    return c;
  }
  const userIndividual = (el) => path(el, "UserID", "Individual");
  const userTin = (el) => child(path(el, "UserID", "Individual") || path(el, "UserID", "Entity"), CARF_NS, "TIN");
  function userFirstName(el) {
    const ind = userIndividual(el);
    return ind ? path(ind, "Name", "FirstName") : path(el, "UserID", "Entity", "Name");
  }
  function userLastName(el) {
    const ind = userIndividual(el);
    return ind ? path(ind, "Name", "LastName") : path(el, "UserID", "Entity", "Name");
  }
  function firstAmount(el) {
    for (const rel of children(el, CARF_NS, "RelevantTransactions")) {
      for (const tx of rel.children) {
        const a = child(tx, CARF_NS, "Amount");
        if (a) return a;
      }
    }
    return null;
  }
  const rcaspEntity = (ctx) => path(ctx.rcasp, "RCASP_ID", "Entity");
  const header = (ctx, local) => need(child(ctx.header, CARF_NS, local), "MessageSpec has no " + local);
  const stripComments = (el) => {
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 8) el.removeChild(n);
      else if (n.nodeType === 1) stripComments(n);
    }
  };
  function insertIN(ctx, br, attrs, value, text) {
    const ent = need(rcaspEntity(ctx), br.id + " needs the RCASP to be an Entity (it can't be combined with BR-019).");
    const inEl = mkCarf(ent, "IN", value);
    for (const [k, v] of Object.entries(attrs)) inEl.setAttribute(k, v);
    const after = children(ent, CARF_NS, "TIN").pop() || child(ent, CARF_NS, "ResCountryCode");
    ent.insertBefore(inEl, after ? after.nextSibling : ent.firstChild);
    ctx.note(br, inEl, text);
  }
  function changePeriod(ctx, br) {
    const rp = header(ctx, "ReportingPeriod");
    const old = rp.textContent.trim();
    const year = parseInt(old.slice(0, 4), 10);
    const next = (year - 1 >= 2026 ? year - 1 : year + 1) + old.slice(4);
    rp.textContent = next;
    ctx.note(br, rp, "ReportingPeriod changed from " + old + " (original submission) to " + next);
  }

  const BR_RULES = [
    {
      id: "BR-001", scenario: "01-002", area: "Threat Scan", outcome: "BR50005",
      what: "Submit file that triggers a failed threat scan",
      how: "Adds a DOCTYPE with an internal ENTITY declaration above the root element, a pattern XML threat scanners block.",
      modes: ALL, assumed: true,
      file(ctx, br) {
        ctx.doctype = "<!DOCTYPE " + ctx.root.nodeName + ' [\n  <!ENTITY br001 "BR-001 threat scan test">\n]>';
        ctx.fileNote(br, "DOCTYPE with an internal ENTITY declaration added below to trigger the threat scan");
      },
    },
    {
      id: "BR-002", scenario: "01-003", area: "Whitespace", outcome: "Temp 1",
      what: "Submit file containing invalid whitespace values",
      how: "RCASP name gets leading, trailing and repeated spaces (e.g. \"  Example   Crypto   Ltd  \").",
      modes: ALL, assumed: true,
      file(ctx, br) {
        const r = need(ctx.rcasp, "BR-002 needs an RCASP.");
        const name = child(rcaspEntity(ctx), CARF_NS, "Name") || path(r, "RCASP_ID", "Individual", "Name", "FirstName");
        need(name, "BR-002: couldn't find the RCASP name.");
        name.textContent = "  " + name.textContent.trim().replace(/ /g, "   ") + "  ";
        ctx.note(br, name, "leading, trailing and repeated spaces added to the RCASP name");
      },
    },
    {
      id: "BR-003", scenario: "01-004", area: "Test Data", outcome: "BR50010",
      what: "Submit test data in a production submission",
      how: "Every DocTypeIndic is switched to its test-data equivalent: OECD1→OECD11, OECD2→OECD12, OECD3→OECD13.",
      modes: ALL, group: "doctype",
      file(ctx, br) {
        if (ctx.rcasp) this.every(ctx, br, ctx.rcasp);
      },
      every(ctx, br, el) {
        const t = stfChild(el, "DocTypeIndic");
        if (!t) return;
        const map = { OECD0: "OECD10", OECD1: "OECD11", OECD2: "OECD12", OECD3: "OECD13" };
        const old = t.textContent.trim();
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
        ctx.note(br, n, "literal emoji character added to the name");
      },
    },
    {
      id: "BR-005", scenario: "01-006", area: "Multiple RCASP", outcome: "Temp 2",
      what: "Submit file containing multiple RCASP identifiers",
      how: "A second CARFBody with a copy of the RCASP (new DocRefId …-RCASP000002) is added to the message.",
      modes: ALL, assumed: true,
      file(ctx, br) {
        need(ctx.rcasp, "BR-005 needs an RCASP.");
        ctx.after.push(() => {
          const body2 = ctx.body.cloneNode(false);
          const r2 = ctx.rcasp.cloneNode(true);
          stripComments(r2);
          const ref = stfChild(r2, "DocRefId");
          if (ref) ref.textContent = ctx.ref + "-RCASP000002";
          body2.appendChild(r2);
          body2.insertBefore(ctx.comment(br, "second CARFBody/RCASP added to the same message", body2), r2);
          ctx.extraBodies.push(body2);
        });
      },
    },
    {
      id: "BR-006", scenario: "01-007", area: "Active RCASP", outcome: "Temp 3",
      what: "SendingEntityIN does not match an active RCASP",
      how: "SendingEntityIN is replaced with an unregistered ID (ZZCAR0000000000). MessageRefId is left unchanged.",
      modes: ALL,
      file(ctx, br) {
        const s = header(ctx, "SendingEntityIN");
        const old = s.textContent.trim();
        s.textContent = "ZZCAR0000000000";
        ctx.note(br, s, "SendingEntityIN changed from " + old + " to an unregistered ID");
      },
    },
    {
      id: "BR-007", scenario: "01-007", area: "Message Reference", outcome: "BR50008",
      what: "Invalid MessageRefId format",
      how: "MessageRefId is replaced with INVALIDREF_<random> (no country/year/entity structure). The filename follows it.",
      modes: ALL, group: "msgref",
      file(ctx, br) {
        const m = header(ctx, "MessageRefId");
        m.textContent = "INVALIDREF_" + uniqueHex(12);
        ctx.note(br, m, "MessageRefId does not follow the GB2026GB-<entity>-<id> format");
      },
    },
    {
      id: "BR-008", scenario: "01-007", area: "Message Reference", outcome: "BR50009",
      what: "Duplicate MessageRefId",
      how: "Correction/deletion: reuses the previous file's MessageRefId. New: reuses the last MessageRefId generated in this browser (submit that file first).",
      modes: ALL, group: "msgref",
      file(ctx, br) {
        const reuse = need(ctx.prevRef || ctx.lastRef,
          "BR-008 needs an earlier MessageRefId to reuse. Generate (and submit) a file first, or use a correction/deletion.");
        const m = header(ctx, "MessageRefId");
        m.textContent = reuse;
        ctx.note(br, m, "MessageRefId reused from " + (ctx.prevRef ? "the previous file" : "the last file generated in this browser"));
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
      modes: ALL, group: "period", assumed: true,
      file(ctx, br) {
        const rp = header(ctx, "ReportingPeriod");
        const old = rp.textContent.trim();
        rp.textContent = old.slice(0, 4) + "-06-30";
        ctx.note(br, rp, "ReportingPeriod end date changed from " + old + " so it is not 31 December");
      },
    },
    {
      id: "BR-011", scenario: "01-007", area: "Reporting Period", outcome: "Temp 5",
      what: "Reporting period start year invalid",
      how: "ReportingPeriod is set to 2025-12-31, before CARF reporting starts (2026).",
      modes: ALL, group: "period",
      file(ctx, br) {
        const rp = header(ctx, "ReportingPeriod");
        rp.textContent = "2025-12-31";
        ctx.note(br, rp, "ReportingPeriod year set to 2025, before CARF starts");
      },
    },
    {
      id: "BR-012", scenario: "01-007", area: "Reporting Period", outcome: "Temp 6",
      what: "Future reporting period submitted",
      how: "ReportingPeriod is set to 31 December of next year.",
      modes: ALL, group: "period",
      file(ctx, br) {
        const rp = header(ctx, "ReportingPeriod");
        rp.textContent = new Date().getUTCFullYear() + 1 + "-12-31";
        ctx.note(br, rp, "ReportingPeriod set to a future year");
      },
    },
    {
      id: "BR-013", scenario: "01-007", area: "Message Type 703", outcome: "BR80015",
      what: "MessageTypeIndic CARF703 contains a CARF body",
      how: "MessageTypeIndic is set to CARF703 (no data to report) while the RCASP and CryptoUsers are kept.",
      modes: ALL,
      file(ctx, br) {
        const t = header(ctx, "MessageTypeIndic");
        const old = t.textContent.trim();
        t.textContent = "CARF703";
        ctx.note(br, t, "MessageTypeIndic changed from " + old + " to CARF703 but the body still has data");
      },
    },
    {
      id: "BR-014", scenario: "01-008", area: "Amount Validation", outcome: "BR60001",
      what: "Amount less than or equal to zero",
      how: "The first CryptoUser's first transaction Amount is set to 0.00.",
      modes: ALL,
      first(ctx, br, el) {
        const a = need(firstAmount(el), "BR-014: the first CryptoUser has no Amount.");
        const old = a.textContent.trim();
        a.textContent = "0.00";
        ctx.note(br, a, "Amount changed from " + old + " to 0.00");
      },
    },
    {
      id: "BR-015", scenario: "01-008", area: "Controlling Person", outcome: "BR60002",
      what: "Mandatory controlling person omitted",
      how: "Needs info: an example of an Entity CryptoUser that requires a ControllingPerson (from the CARF schema or user guide).",
      modes: ALL, needsInfo: true,
    },
    {
      id: "BR-016", scenario: "01-008", area: "Birth Date", outcome: "BR60007",
      what: "Invalid birth date range",
      how: "The first CryptoUser's BirthDate is set to 1850-01-01.",
      modes: ALL,
      first(ctx, br, el) {
        const b = need(path(el, "UserID", "Individual", "BirthInfo", "BirthDate"), "BR-016: the first CryptoUser has no BirthDate.");
        const old = b.textContent.trim();
        b.textContent = "1850-01-01";
        ctx.note(br, b, "BirthDate changed from " + old + " to 1850-01-01 (out of range)");
      },
    },
    {
      id: "BR-019", scenario: "01-008", area: "Individual RCASP", outcome: "BR60009",
      what: "Missing or invalid birth date for an Individual RCASP",
      how: "The RCASP is changed from an Entity to an Individual (same TIN and address) with no BirthInfo.",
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
        id.replaceChild(ind, ent);
        ctx.note(br, ind, "RCASP changed from Entity to Individual with no BirthInfo");
      },
    },
    {
      id: "BR-020", scenario: "01-008", area: "TIN Validation", outcome: "Temp 8",
      what: "Invalid TIN supplied",
      how: "The first CryptoUser's TIN is set to INV@LID#TIN (not a valid TIN format).",
      modes: ALL, group: "tin",
      first(ctx, br, el) {
        const t = need(userTin(el), "BR-020: the first CryptoUser has no TIN.");
        const old = t.textContent.trim();
        t.textContent = "INV@LID#TIN";
        ctx.note(br, t, "TIN changed from " + old + " to INV@LID#TIN (invalid format)");
      },
    },
    {
      id: "BR-021", scenario: "01-008", area: "TIN Validation", outcome: "BR60008",
      what: "Unknown TIN supplied",
      how: "The first CryptoUser's TIN is set to 9999999999 (correct shape, not a real TIN).",
      modes: ALL, group: "tin", assumed: true,
      first(ctx, br, el) {
        const t = need(userTin(el), "BR-021: the first CryptoUser has no TIN.");
        const old = t.textContent.trim();
        t.textContent = "9999999999";
        ctx.note(br, t, "TIN changed from " + old + " to 9999999999 (well-formed but unknown)");
      },
    },
    {
      id: "BR-022", scenario: "01-008", area: "IN Validation", outcome: "Temp 12",
      what: "Invalid Identification Number",
      how: "Adds <IN issuedBy=\"GB\" INType=\"Other\">INV@LID#IN</IN> to the RCASP Entity, after its TIN.",
      modes: ALL, group: "in", assumed: true,
      file(ctx, br) {
        insertIN(ctx, br, { issuedBy: "GB", INType: "Other" }, "INV@LID#IN", "IN added with an invalid value");
      },
    },
    {
      id: "BR-023", scenario: "01-008", area: "Correction Validation", outcome: "Temp 16",
      what: "Invalid CorrDocRefId",
      how: "The first CryptoUser's CorrDocRefId points at the previous RCASP's DocRefId (the wrong type of record).",
      modes: CD, group: "corr", assumed: true,
      first(ctx, br, el) {
        const c = setCorr(el, need(ctx.prevRcaspDocRefId, "BR-023: the previous RCASP has no DocRefId."));
        ctx.note(br, c, "CorrDocRefId points at the RCASP's DocRefId instead of this CryptoUser's");
      },
    },
    {
      id: "BR-024", scenario: "01-008", area: "Mandatory Entity", outcome: "Temp 14",
      what: "RCASP and CryptoUser absent",
      how: "The RCASP and every CryptoUsers record are removed, leaving an empty CARFBody. (Likely also fails schema.)",
      modes: ALL, group: "records", removesRecords: true,
      file(ctx, br) {
        ctx.bodyNotes.push(ctx.commentText(br, "RCASP and all CryptoUsers removed"));
        ctx.rcasp = null;
        ctx.noRecords = true;
      },
    },
    {
      id: "BR-025", scenario: "01-009", area: "Resend Option", outcome: "BR80013",
      what: "Invalid resend scenario",
      how: "In a new (CARF701) submission, the RCASP DocTypeIndic is set to OECD0 (resend).",
      modes: ["new"], group: "rcaspdoc", assumed: true,
      file(ctx, br) {
        need(ctx.rcasp, "BR-025 needs an RCASP.");
        setDocType(ctx.rcasp, "OECD0");
        ctx.note(br, stfChild(ctx.rcasp, "DocTypeIndic"), "RCASP set to OECD0 (resend) in a new submission");
      },
    },
    {
      id: "BR-026", scenario: "01-010", area: "DocRefId", outcome: "BR80014",
      what: "Invalid DocRefId",
      how: "The first CryptoUser's DocRefId reuses the DocRefId of the record it corrects (a DocRefId that was already submitted).",
      modes: CD, group: "docref", assumed: true,
      first(ctx, br, el) {
        const c = need(stfChild(el, "CorrDocRefId"), "BR-026: the first CryptoUser has no CorrDocRefId.");
        const r = stfChild(el, "DocRefId");
        r.textContent = c.textContent;
        ctx.note(br, r, "DocRefId reuses an already-submitted DocRefId");
      },
    },
    {
      id: "BR-027", scenario: "01-011", area: "Reporting Period Change", outcome: "Temp 15",
      what: "Correction changes the reporting period",
      how: "ReportingPeriod is moved one year from the previous file's (back a year if 2027 or later, otherwise forward).",
      modes: CD, group: "period",
      file(ctx, br) { changePeriod(ctx, br); },
    },
    {
      id: "BR-028", scenario: "01-012", area: "DocRefId Format", outcome: "BR80001",
      what: "Invalid DocRefId format",
      how: "The first CryptoUser's DocRefId is replaced with INVALID_DOCREFID_<random> (not based on the MessageRefId).",
      modes: ALL, group: "docref",
      first(ctx, br, el) {
        const r = need(stfChild(el, "DocRefId"), "BR-028: the first CryptoUser has no DocRefId.");
        r.textContent = "INVALID_DOCREFID_" + uniqueHex(12);
        ctx.note(br, r, "DocRefId does not follow the <MessageRefId>-<suffix> format");
      },
    },
    {
      id: "BR-029", scenario: "01-012", area: "CorrDocRefId", outcome: "BR80004",
      what: "Invalid CorrDocRefId reference",
      how: "A new (OECD1) record is given a CorrDocRefId, which new data must not have.",
      modes: ["new"], group: "corr",
      first(ctx, br, el) {
        const c = setCorr(el, ctx.ref + "-USER999999");
        ctx.note(br, c, "CorrDocRefId added to a new (OECD1) record");
      },
    },
    {
      id: "BR-030", scenario: "01-013", area: "Duplicate DocRefId", outcome: "BR80000",
      what: "Duplicate DocRefId submitted",
      how: "An extra copy of the first CryptoUser is added with the same DocRefId.",
      modes: ALL,
      first(ctx, br, el) {
        const dup = el.cloneNode(true);
        stripComments(dup);
        const r = stfChild(dup, "DocRefId");
        if (ctx.mode !== "new") {
          if (ctx.prevSecondDocRefId) setCorr(dup, ctx.prevSecondDocRefId);
        }
        ctx.note(br, r, "same DocRefId as the record above" +
          (ctx.mode !== "new" && !ctx.prevSecondDocRefId ? " (CorrDocRefId is also duplicated: the previous file has only one CryptoUser)" : ""));
        ctx.extraRecords.push(dup);
      },
    },
    {
      id: "BR-031", scenario: "01-014", area: "RCASP Nexus", outcome: "BR60011",
      what: "RCASP has no Other Nexus or CryptoUser",
      how: "Every CryptoUsers record is removed; the RCASP stays with its normal Nexus and no OtherNexus.",
      modes: ALL, group: "records", removesRecords: true,
      file(ctx, br) {
        ctx.bodyNotes.push(ctx.commentText(br, "all CryptoUsers removed; the RCASP has no OtherNexus"));
        ctx.noRecords = true;
      },
    },
    {
      id: "BR-032", scenario: "01-014", area: "DocTypeIndic", outcome: "BR80010",
      what: "Invalid DocTypeIndic combination",
      how: "In a correction/deletion, the first CryptoUser is changed to OECD1 (new data) with no CorrDocRefId, mixing new and corrected records.",
      modes: CD, group: "doctype",
      first(ctx, br, el) {
        setDocType(el, "OECD1");
        removeCorr(el);
        ctx.note(br, stfChild(el, "DocTypeIndic"), "record set to OECD1 inside a correction/deletion message");
      },
    },
    {
      id: "BR-033", scenario: "01-015", area: "CorrDocRefId", outcome: "BR80005",
      what: "Missing CorrDocRefId",
      how: "The first CryptoUser's CorrDocRefId is removed.",
      modes: CD, group: "corr",
      first(ctx, br, el) {
        removeCorr(el);
        ctx.note(br, stfChild(el, "DocRefId"), "CorrDocRefId removed from this correction/deletion record");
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
        stfChild(dup, "DocRefId").textContent = ctx.ref + "-USERDUPCORR";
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
      what: "Invalid CorrDocRefId value (no longer valid)",
      how: "Points the first CryptoUser at an older version of the record that has already been corrected. The previous file must itself be a correction (CARF702).",
      modes: CD, group: "corr",
      first(ctx, br, el) {
        const old = need(ctx.prevFirstCorr,
          "BR-036 needs the previous file to be a correction (CARF702): its records must have a CorrDocRefId to point back to.");
        const c = setCorr(el, old);
        ctx.note(br, c, "CorrDocRefId points to an older version of the record that has already been corrected");
      },
    },
    {
      id: "BR-037", scenario: "01-018", area: "Correction Validation", outcome: "Temp 18",
      what: "Invalid correction against the original submission",
      how: "The first corrected CryptoUser is identical to the original: no business data changes, only the DocSpec.",
      modes: ["correction"], assumed: true,
      file(ctx) { ctx.skipFirstCorrection = true; },
      first(ctx, br, el) {
        ctx.note(br, docSpec(el), "this correction changes no data compared with the original record");
      },
    },
    {
      id: "BR-038", scenario: "01-018", area: "Reporting Period", outcome: "Temp 15",
      what: "Correction attempts a reporting period change",
      how: "Same as BR-027: ReportingPeriod is moved one year from the previous file's.",
      modes: CD, group: "period",
      file(ctx, br) { changePeriod(ctx, br); },
    },
    {
      id: "BR-039", scenario: "01-019", area: "Deletion Validation", outcome: "BR80009",
      what: "Delete record with invalid DocTypeIndic",
      how: "In a deletion, the RCASP is OECD3 but the first CryptoUser is set to OECD2 (corrected, not deleted).",
      modes: ["deletion"], group: "doctype",
      first(ctx, br, el) {
        setDocType(el, "OECD2");
        ctx.note(br, stfChild(el, "DocTypeIndic"), "record set to OECD2 while the RCASP is deleted (OECD3)");
      },
    },
    {
      id: "BR-040", scenario: "01-008", area: "TIN Validation", outcome: "Temp 9",
      what: "TIN attributes do not comply with TIN rules",
      how: "The issuedBy attribute is removed from the first CryptoUser's TIN.",
      modes: ALL, group: "tin", assumed: true,
      first(ctx, br, el) {
        const t = need(userTin(el), "BR-040: the first CryptoUser has no TIN.");
        t.removeAttribute("issuedBy");
        ctx.note(br, t, "issuedBy attribute removed from TIN");
      },
    },
    {
      id: "BR-041", scenario: "01-008", area: "IN Validation", outcome: "Temp 10",
      what: "IN element is missing the mandatory issuedBy or INType attributes",
      how: "Adds <IN>12345678</IN> with no attributes to the RCASP Entity, after its TIN.",
      modes: ALL, group: "in", assumed: true,
      file(ctx, br) {
        insertIN(ctx, br, {}, "12345678", "IN added without issuedBy or INType");
      },
    },
    {
      id: "BR-042", scenario: "01-008", area: "IN Validation", outcome: "Temp 11",
      what: "IN value is NOTIN and INType is not Other",
      how: "Adds <IN issuedBy=\"GB\" INType=\"LEI\">NOTIN</IN> to the RCASP Entity, after its TIN.",
      modes: ALL, group: "in", assumed: true,
      file(ctx, br) {
        insertIN(ctx, br, { issuedBy: "GB", INType: "LEI" }, "NOTIN", "IN is NOTIN with INType LEI (not Other)");
      },
    },
    {
      id: "BR-043", scenario: "01-009", area: "OECD0 Validation", outcome: "BR80008",
      what: "OECD0 used outside the RCASP element",
      how: "The first CryptoUser's DocTypeIndic is set to OECD0 (only allowed on the RCASP).",
      modes: ALL, group: "doctype",
      first(ctx, br, el) {
        setDocType(el, "OECD0");
        ctx.note(br, stfChild(el, "DocTypeIndic"), "OECD0 used on a CryptoUser");
      },
    },
    {
      id: "BR-044", scenario: "01-012", area: "CorrMessageRefId Validation", outcome: "BR80006",
      what: "CorrMessageRefId inside the DocSpec element",
      how: "Adds a CorrMessageRefId (the previous or current MessageRefId) to the first CryptoUser's DocSpec.",
      modes: ALL,
      first(ctx, br, el) {
        const ds = docSpec(el);
        const cm = stfEl(el, "CorrMessageRefId", ctx.prevRef || ctx.ref);
        ds.insertBefore(cm, stfChild(el, "CorrDocRefId"));
        ctx.note(br, cm, "CorrMessageRefId must not be used in DocSpec");
      },
    },
    {
      id: "BR-045", scenario: "01-005", area: "Emoji Validation", outcome: "Temp 19",
      what: "Emoji supplied as a Unicode character reference",
      how: "&#x1F600; (an escaped emoji) is added to the first CryptoUser's last name.",
      modes: ALL,
      first(ctx, br, el) {
        const n = need(userLastName(el), "BR-045: the first CryptoUser has no name.");
        n.textContent = n.textContent + " " + ctx.raw("&#x1F600;");
        ctx.note(br, n, "emoji added as the character reference &#x1F600;");
      },
    },
    {
      id: "BR-046", scenario: "01-014", area: "CryptoUsers Validation", outcome: "Temp 20",
      what: "CARF702/OECD0 submission without a CryptoUsers element",
      how: "RCASP DocTypeIndic is set to OECD0 (CorrDocRefId removed) and every CryptoUsers record is removed.",
      modes: CD, group: "rcaspdoc", removesRecords: true, assumed: true,
      file(ctx, br) {
        need(ctx.rcasp, "BR-046 needs an RCASP.");
        setDocType(ctx.rcasp, "OECD0");
        removeCorr(ctx.rcasp);
        ctx.note(br, stfChild(ctx.rcasp, "DocTypeIndic"), "RCASP set to OECD0 and all CryptoUsers removed");
        ctx.noRecords = true;
      },
    },
    {
      id: "BR-047", scenario: "01-014", area: "Nexus Validation", outcome: "Temp 22",
      what: "RCASP without a Nexus element",
      how: "The RCASP's Nexus element is removed. (May also fail schema if Nexus is mandatory.)",
      modes: ALL, group: "nexus",
      file(ctx, br) {
        const n = need(child(ctx.rcasp, CARF_NS, "Nexus"), "BR-047: the RCASP has no Nexus.");
        n.parentNode.insertBefore(ctx.comment(br, "Nexus element removed (was " + n.textContent.trim() + ")", n), n);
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
        ctx.note(br, n, "Nexus changed from " + old + " to CARF906 (not allowed)");
      },
    },
  ];
  const BR_BY_ID = new Map(BR_RULES.map((r) => [r.id, r]));

  // Check a selection for a given mode; returns rules in list order.
  function resolveBRs(ids, mode) {
    const picked = BR_RULES.filter((r) => (ids || []).includes(r.id));
    const groups = {};
    for (const r of picked) {
      if (r.needsInfo) throw new Error(r.id + " can't be generated yet: " + r.how);
      if (!r.modes.includes(mode)) throw new Error(r.id + " isn't available for a " + mode + ".");
      if (r.group) {
        if (groups[r.group]) throw new Error(groups[r.group] + " and " + r.id + " change the same thing; pick one.");
        groups[r.group] = r.id;
      }
    }
    const remover = picked.find((r) => r.removesRecords);
    const needsRec = picked.find((r) => r.first || r.every && !r.file);
    if (remover && needsRec) throw new Error(remover.id + " removes the CryptoUsers, so it can't be combined with " + needsRec.id + ".");
    return picked;
  }

  function makeContext(base) {
    const ctx = Object.assign({
      fileNotes: [], bodyNotes: [], extraRecords: [], extraBodies: [], after: [],
      rawMap: new Map(), doctype: "", noRecords: false, filenameSuffix: "", skipFirstCorrection: false,
    }, base);
    const clean = (s) => " " + s.replace(/-{2,}/g, "-") + " ";
    ctx.commentText = (br, text) => clean(br.id + " (" + br.outcome + "): " + text);
    ctx.comment = (br, text, near) => (near ? near.ownerDocument : ctx.doc).createComment(ctx.commentText(br, text));
    ctx.note = (br, el, text) => el.parentNode.insertBefore(ctx.comment(br, text, el), el.nextSibling);
    ctx.fileNote = (br, text) => ctx.fileNotes.push(ctx.commentText(br, text));
    ctx.raw = (s) => { const k = "" + ctx.rawMap.size + ""; ctx.rawMap.set(k, s); return k; };
    ctx.applyRaw = (str) => { for (const [k, v] of ctx.rawMap) str = str.split(k).join(v); return str; };
    return ctx;
  }

  const runEvery = (ctx, el) => { for (const br of ctx.brs) if (br.every) br.every(ctx, br, el); };
  const runFirst = (ctx, el) => { for (const br of ctx.brs) if (br.first) br.first(ctx, br, el); };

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

    if (ctx.brs.length) {
      ctx.fileNotes.unshift(" TESTING MODE: business-rule triggers applied: " +
        ctx.brs.map((b) => b.id).join(", ") + ". This file is meant to fail. ");
    }

    let tpl = null;
    if (o.templateEl && o.fill && !ctx.noRecords) {
      runEvery(ctx, o.templateEl);
      tpl = compileTemplate(ctx.applyRaw(prettify(toXml(o.templateEl), 2)));
    }

    const root = ctx.root;
    const body = ctx.body;
    const prefix =
      XML_DECL +
      ctx.fileNotes.map((t) => "\n<!--" + t + "-->").join("") +
      (ctx.doctype ? "\n" + ctx.doctype : "") +
      ctx.applyRaw(prettify(
        openTag(root) + toXml(ctx.header) + openTag(body) +
        ctx.bodyNotes.map((t) => "<!--" + t + "-->").join("") +
        (ctx.rcasp ? toXml(ctx.rcasp) : ""), 0));
    const suffix =
      prettify("</" + body.nodeName + ">", 2) +
      ctx.extraBodies.map((b) => ctx.applyRaw(prettify(toXml(b), 1))).join("") +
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
        if (ctx.rawMap.size) xml = ctx.applyRaw(xml);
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

      if (real === 0 && ctx.brs.some((b) => b.first || b.every)) {
        throw new Error("The selected BR rules need at least one CryptoUser, but none fitted in the file.");
      }
    }
    parts.push(batch.join(""), suffix);

    const blob = new Blob(parts, { type: "application/xml" });
    const finalRef = (child(ctx.header, CARF_NS, "MessageRefId") || { textContent: ctx.ref }).textContent.trim();
    return { blob, real, padded, extra, finalRef, filename: finalRef + ctx.filenameSuffix + ".xml" };
  }

  function brSummary(ctx, notes, summary) {
    if (!ctx.brs.length) return;
    summary.push(["BR triggers", ctx.brs.map((b) => b.id).join(", ")]);
    notes.push("Testing mode: " + ctx.brs.length + " business-rule trigger" + (ctx.brs.length === 1 ? "" : "s") +
      " applied (" + ctx.brs.map((b) => b.id + " → " + b.outcome).join(", ") +
      "). Each change has an XML comment next to the tag it changed.");
  }

  // ------------------------------------------------------------
  // NEW SUBMISSION (CARF701 / OECD1)
  // ------------------------------------------------------------

  async function generateNew({ sendingEntity, fileSize, verify = true, brs = [], lastRef = null, onProgress = () => {} }) {
    const entity = (sendingEntity || "").trim();
    if (!entity) throw new Error("Sending entity cannot be blank");
    if (entity.length > 200) throw new Error("Sending entity exceeds 200 characters");
    if (!/^[A-Za-z0-9_-]+$/.test(entity)) throw new Error("Sending entity must contain only letters, digits, _ or -");

    const target = parseSize(fileSize);
    const rules = resolveBRs(brs, "new");
    const ref = "GB2026GB-" + entity + "-" + uniqueHex(12);

    const doc = parseXmlText(newSkeleton(entity, ref), "Skeleton");
    const root = doc.documentElement;
    const body = child(root, CARF_NS, "CARFBody");
    const first = child(body, CARF_NS, "CryptoUsers");

    const ctx = makeContext({
      mode: "new", brs: rules, doc, root, body, ref, lastRef,
      header: child(root, CARF_NS, "MessageSpec"),
      rcasp: child(body, CARF_NS, "RCASP"),
    });

    const out = await assemble(ctx, {
      target, onProgress,
      count: 1,
      get: () => first,
      templateEl: parseRecord(cryptoUserXml("@@N6@@", "@@N10@@", ref)),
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
      ["Sending entity", entity],
      ["MessageRefId", out.finalRef],
      ["MessageTypeIndic", "CARF701"],
      ["DocTypeIndic", "OECD1"],
      ["CryptoUsers", records.toLocaleString()],
      ["File size", (out.blob.size / 1e6).toFixed(3) + " MB"],
      ...(target !== null ? [["Target difference", (target - out.blob.size).toLocaleString() + " bytes"]] : []),
      ["XML well-formedness", verify ? "PASSED" : "skipped"],
    ];
    brSummary(ctx, notes, summary);

    return {
      blob: out.blob,
      records,
      messageRef: out.finalRef,
      testing: rules.length > 0,
      filename: out.filename,
      title: "CARF XML generated",
      summary,
      notes,
    };
  }

  // ------------------------------------------------------------
  // CORRECTION / DELETION (CARF702 / OECD2 or OECD3)
  // ------------------------------------------------------------

  // Template for testing-mode padding records, with @@N6@@ / @@N8@@ /
  // @@CORR@@ markers. Based on the first real record so it matches the
  // source structure; falls back to the standard synthetic record.
  function buildPadTemplate(base, ref, newType, isCorrection) {
    if (!base) base = parseRecord(cryptoUserXml("000001", "0000000001", "TEMPLATE"));
    const u = base.cloneNode(true);
    if (isCorrection) applyTestCorrections(u, "@@N6@@", false);
    updateDocSpec(u, ref, "USER@@N8@@", newType);
    child(docSpec(u), STF_NS, "CorrDocRefId").textContent = "@@CORR@@";
    return u;
  }

  async function generateFromPrevious(mode, { file, fileSize, verify = true, padToSize = false, brs = [], lastRef = null, onProgress = () => {} }) {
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

    const ctx = makeContext({
      mode, brs: rules, doc, root, body: prevBody, header, rcasp, ref, prevRef, lastRef,
      prevRcaspDocRefId: dsText(prevRcasp, "DocRefId"),
      prevFirstCorr: dsText(prevUsers[0], "CorrDocRefId"),
      prevSecondDocRefId: dsText(prevUsers[1], "DocRefId"),
    });

    const fill = padToSize && target !== null;
    const out = await assemble(ctx, {
      target, onProgress,
      count: prevUsers.length,
      get: (i) => {
        const user = prevUsers[i - 1].cloneNode(true);
        const skip = i === 1 && ctx.skipFirstCorrection;
        if (isCorrection && !skip && !applyTestCorrections(user, i, false)) {
          throw new Error("Could not change CryptoUser " + i + ". Check its name/transaction structure.");
        }
        updateDocSpec(user, ref, "USER" + pad(i, 8), newType);
        return user;
      },
      templateEl: fill ? buildPadTemplate(prevUsers[0], ref, newType, isCorrection) : null,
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
      ["Sending entity", sendingEntity],
      ["Previous message", prevRef],
      ["New MessageRefId", out.finalRef],
      ["MessageTypeIndic", "CARF702"],
      ["DocTypeIndic", newType],
      ["RCASP " + verb.toLowerCase(), ctx.rcasp ? "YES" : "NO (removed)"],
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
      messageRef: out.finalRef,
      testing: out.padded > 0 || rules.length > 0,
      filename: out.filename,
      title: "CARF " + what + " XML generated",
      summary,
      notes,
    };
  }

  window.CARF = {
    parseSize,
    formatBytes,
    inspectFile,
    BR_RULES: BR_RULES.map(({ id, scenario, area, outcome, what, how, modes, group, assumed, needsInfo, removesRecords }) =>
      ({ id, scenario, area, outcome, what, how, modes, group, assumed: !!assumed, needsInfo: !!needsInfo, removesRecords: !!removesRecords })),
    generateNew,
    generateCorrection: (opts) => generateFromPrevious("correction", opts),
    generateDeletion: (opts) => generateFromPrevious("deletion", opts),
  };
})();
