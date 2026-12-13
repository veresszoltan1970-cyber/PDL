const fs = require("fs");
const path = require("path");

const ROOT_DIR = process.cwd();
const INBOX_DIR = path.join(ROOT_DIR, "inbox");
const MIN_YEAR = 2027;

function listJsonFilesRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listJsonFilesRecursive(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) {
      files.push(fullPath);
    }
  }
  return files;
}

function detectYear(filePath, doc) {
  const relParts = path.relative(INBOX_DIR, filePath).split(path.sep);
  for (const part of relParts) {
    if (/^\d{4}$/.test(part)) return Number(part);
  }
  if (doc && doc.datum) {
    const m = String(doc.datum).match(/\b(20\d{2})\b/);
    if (m) return Number(m[1]);
  }
  return null;
}

function normalizeRoundInfo(doc, filePath) {
  const rawRound = String(doc.forduloNev || doc.fordulo || "").trim();
  const baseName = path.basename(filePath, ".json");
  const numMatch = (rawRound || baseName).match(/\d+/);
  const num = numMatch ? Number(numMatch[0]) : 1;
  const padded = String(num).padStart(2, "0");
  const isPlayoff = /rájátszás|rajatszas|alsóház|alsohaz|felsőház|felsohaz|\br\s*\d+/i.test(rawRound);
  const fileName = isPlayoff ? `rajatszas_${padded}.json` : `fordulo${padded}.json`;
  const forduloNev = rawRound || `${num}. Forduló`;
  return { num, forduloNev, fileName };
}

function parseScorePair(str) {
  if (!str || typeof str !== "string") return null;
  const parts = str.split(":").map(x => Number(x.trim()));
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return { a: parts[0], b: parts[1] };
}

function computeMatchTotals(meccsekList) {
  let homeSets = 0;
  let awaySets = 0;
  let homeLegs = 0;
  let awayLegs = 0;

  for (const g of meccsekList) {
    const lr = parseScorePair(g?.eredmeny);
    if (!lr) continue;
    homeLegs += lr.a;
    awayLegs += lr.b;
    if (lr.a > lr.b) homeSets += 1;
    else if (lr.b > lr.a) awaySets += 1;
  }

  return {
    papir_vegeredmeny: `${homeSets}:${awaySets}`,
    osszes_leg: `${homeLegs}:${awayLegs}`,
    reszmeccsek_szama: meccsekList.length
  };
}

function mergeStats(existingStats = [], incomingStats = []) {
  const map = new Map();
  const addItem = item => {
    if (!item || !item.nev) return;
    const key = `${String(item.nev).trim().toLowerCase()}|${String(item.csapat || "").trim().toUpperCase()}`;
    const d170 = Number(item.d_170 || 0);
    const d140 = Number(item.d_140 || 0);
    const do100 = Number(item.do_100 || 0);
    const co70 = Number(item.co_70 || 0);
    const extraPont = Number(item.extra_pont ?? ((d170 * 2) + (do100 * 2) + (d140 * 1) + (co70 * 1)));
    map.set(key, {
      nev: String(item.nev).trim(),
      csapat: String(item.csapat || "").trim().toUpperCase(),
      d_170: d170,
      d_140: d140,
      do_100: do100,
      co_70: co70,
      extra_pont: extraPont
    });
  };
  existingStats.forEach(addItem);
  incomingStats.forEach(addItem);
  return Array.from(map.values());
}

function mergeMatchRecord(existingMatch, incomingDoc, roundInfo) {
  const base = existingMatch || {
    forras: "github_inbox_merged",
    datum: incomingDoc.datum || new Date().toISOString().slice(0, 10),
    szakasz: incomingDoc.szakasz || "alapszakasz",
    ag: incomingDoc.ag ?? null,
    fordulo: roundInfo.num,
    forduloNev: roundInfo.forduloNev,
    tipus: incomingDoc.tipus || incomingDoc.szakasz || "alapszakasz",
    hazai_csapat: String(incomingDoc.hazai_csapat || "").trim(),
    vendeg_csapat: String(incomingDoc.vendeg_csapat || "").trim(),
    meccsek: [],
    statisztikak: []
  };

  const legMap = new Map();
  const addLeg = (leg, idx) => {
    if (!leg || typeof leg !== "object") return;
    const sorszam = Number(leg.reszmeccs_sorszam || (idx + 1));
    const key = `${sorszam}|${String(leg.hazai || "").trim().toLowerCase()}|${String(leg.vendeg || "").trim().toLowerCase()}`;
    legMap.set(sorszam, { ...leg, reszmeccs_sorszam: sorszam, _key: key });
  };

  (base.meccsek || []).forEach(addLeg);
  const incomingLegs = Array.isArray(incomingDoc.meccsek)
    ? incomingDoc.meccsek
    : (incomingDoc.eredmeny || incomingDoc.hazai ? [incomingDoc] : []);
  incomingLegs.forEach(addLeg);

  const mergedLegs = Array.from(legMap.values())
    .sort((a, b) => Number(a.reszmeccs_sorszam || 0) - Number(b.reszmeccs_sorszam || 0))
    .map(({ _key, ...rest }) => rest);

  const totals = computeMatchTotals(mergedLegs);
  const mergedStats = mergeStats(base.statisztikak, incomingDoc.statisztikak);

  return {
    ...base,
    datum: incomingDoc.datum || base.datum,
    szakasz: incomingDoc.szakasz || base.szakasz,
    ag: incomingDoc.ag ?? base.ag,
    fordulo: roundInfo.num,
    forduloNev: roundInfo.forduloNev,
    tipus: incomingDoc.tipus || base.tipus,
    hazai_csapat: String(incomingDoc.hazai_csapat || base.hazai_csapat || "").trim(),
    vendeg_csapat: String(incomingDoc.vendeg_csapat || base.vendeg_csapat || "").trim(),
    ...totals,
    meccsek: mergedLegs,
    statisztikak: mergedStats
  };
}

function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`Nem sikerült beolvasni a JSON fájlt (${filePath}):`, err.message);
    return null;
  }
}

function main() {
  const inboxFiles = listJsonFilesRecursive(INBOX_DIR);
  if (!inboxFiles.length) {
    console.log("Nincs feldolgozandó fájl az inbox mappában.");
    return;
  }

  for (const filePath of inboxFiles) {
    const doc = readJsonSafe(filePath);
    if (!doc || typeof doc !== "object") continue;

    const year = detectYear(filePath, doc);
    if (!year || year < MIN_YEAR) {
      console.log(`Kihagyva (év < ${MIN_YEAR}): ${filePath}`);
      continue;
    }

    const roundInfo = normalizeRoundInfo(doc, filePath);
    const yearDir = path.join(ROOT_DIR, String(year));
    const targetFile = path.join(yearDir, roundInfo.fileName);

    fs.mkdirSync(yearDir, { recursive: true });

    let existingArr = [];
    if (fs.existsSync(targetFile)) {
      const parsed = readJsonSafe(targetFile);
      if (Array.isArray(parsed)) existingArr = parsed;
    }

    const hTeam = String(doc.hazai_csapat || "").trim().toLowerCase();
    const vTeam = String(doc.vendeg_csapat || "").trim().toLowerCase();
    const matchIdx = existingArr.findIndex(m =>
      String(m.hazai_csapat || "").trim().toLowerCase() === hTeam &&
      String(m.vendeg_csapat || "").trim().toLowerCase() === vTeam &&
      String(m.forduloNev || "").trim().toLowerCase() === roundInfo.forduloNev.toLowerCase()
    );

    const existingMatch = matchIdx >= 0 ? existingArr[matchIdx] : null;
    const merged = mergeMatchRecord(existingMatch, doc, roundInfo);

    if (matchIdx >= 0) existingArr[matchIdx] = merged;
    else existingArr.push(merged);

    fs.writeFileSync(targetFile, JSON.stringify(existingArr, null, 2) + "\n", "utf8");
    console.log(`Frissítve: ${path.relative(ROOT_DIR, targetFile)} (${hTeam} vs ${vTeam})`);
  }
}

main();
