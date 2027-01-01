const fs = require("fs");
const path = require("path");

const ROOT_DIR = process.cwd();
const INBOX_DIR = path.join(ROOT_DIR, "inbox");
const MIN_YEAR = 2027;

const calendarCache = new Map();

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
  return files.sort((a, b) => a.localeCompare(b));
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

function stripAccents(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function teamKey(raw) {
  return stripAccents(raw)
    .replace(/\bbank\b/g, " ")
    .replace(/[^a-z0-9]/g, "");
}

function playerKey(nev, csapat) {
  return `${stripAccents(nev).replace(/\s+/g, " ")}|${teamKey(csapat)}`;
}

function isPlayoffText(text) {
  return /rájátszás|rajatszas|alsóház|alsohaz|felsőház|felsohaz|\br\s*\d+/i.test(String(text || ""));
}

function detectBranch(text) {
  const s = stripAccents(text);
  if (s.includes("also")) return "also";
  if (s.includes("felso")) return "felso";
  return null;
}

function normalizeDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const ymd = s.match(/(\d{4})[.\-/\s]+(\d{1,2})[.\-/\s]+(\d{1,2})/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
  }
  const dmy = s.match(/(\d{1,2})[.\-/\s]+(\d{1,2})[.\-/\s]+(\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  return s;
}

function normalizeScoreString(str) {
  if (!str || typeof str !== "string") return "0:0";
  const m = str.trim().match(/(\d+)\s*[:\-–—]\s*(\d+)/);
  if (m) return `${Number(m[1])}:${Number(m[2])}`;
  return str.replace(/\s+/g, "");
}

function normalizeDoublesNames(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s
    .split(/\s*(?:&|\+|\/|;|\s+[-–—]\s+|\s+és\s+)\s*/i)
    .map(p => p.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .join(" & ");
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

function loadCalendarForYear(year) {
  const key = String(year);
  if (calendarCache.has(key)) return calendarCache.get(key);

  const calPath = path.join(ROOT_DIR, key, "naptar.json");
  const parsed = fs.existsSync(calPath) ? readJsonSafe(calPath) : null;
  const list = Array.isArray(parsed) ? parsed : [];
  calendarCache.set(key, list);
  return list;
}

function findRoundInCalendar(year, doc) {
  const cal = loadCalendarForYear(year);
  if (!cal.length) return "";

  const hKey = teamKey(doc.hazai_csapat);
  const vKey = teamKey(doc.vendeg_csapat);
  if (!hKey || !vKey) return "";

  const docIsPlayoff =
    String(doc.szakasz || "").toLowerCase() === "rajatszas" ||
    isPlayoffText(doc.tipus);
  const docBranch = detectBranch(`${doc.ag || ""} ${doc.tipus || ""}`);

  const matches = [];
  for (const round of cal) {
    const rName = String(round?.nev || round?.forduloNev || "").trim();
    if (!rName) continue;
    const rIsPlayoff = isPlayoffText(rName);
    if (doc.szakasz || doc.tipus) {
      if (docIsPlayoff !== rIsPlayoff) continue;
      if (docIsPlayoff && docBranch) {
        const rBranch = detectBranch(rName);
        if (rBranch && rBranch !== docBranch) continue;
      }
    }

    const pairings = Array.isArray(round?.meccsek) ? round.meccsek : [];
    const found = pairings.some(p => {
      if (typeof p === "string") {
        const parts = p.split(/\s+vs\s+/i);
        return parts.length === 2 && teamKey(parts[0]) === hKey && teamKey(parts[1]) === vKey;
      }
      if (p && typeof p === "object") {
        return (
          teamKey(p.hazai_csapat || p.hazai) === hKey &&
          teamKey(p.vendeg_csapat || p.vendeg) === vKey
        );
      }
      return false;
    });

    if (found) matches.push(rName);
  }

  return matches[0] || "";
}

function normalizeRoundInfo(doc, filePath, year) {
  let rawRound = String(doc.forduloNev || doc.fordulo || "").trim();
  if (!rawRound) {
    rawRound = findRoundInCalendar(year, doc);
  }

  const baseName = path.basename(filePath, ".json");
  let num = 1;

  if (rawRound) {
    const m = rawRound.match(/\d+/);
    if (m) num = Number(m[0]);
  } else {
    const fileRoundMatch = baseName.match(/(?:fordulo|rajatszas|felsohaz|alsohaz|f)[\s_-]*(\d{1,2})\b/i);
    if (fileRoundMatch) num = Number(fileRoundMatch[1]);
  }

  const padded = String(num).padStart(2, "0");
  const combinedText = `${rawRound} ${doc.szakasz || ""} ${doc.tipus || ""}`;
  const isPlayoff = isPlayoffText(combinedText);
  const ag = isPlayoff ? (detectBranch(`${doc.ag || ""} ${combinedText}`) || "felso") : null;
  const fileName = isPlayoff ? `rajatszas_${padded}.json` : `fordulo${padded}.json`;

  const forduloNev =
    rawRound && !/^\d+$/.test(rawRound)
      ? rawRound
      : isPlayoff
        ? `Rájátszás - ${num}. Forduló (${ag === "also" ? "Alsóház" : "Felsőház"})`
        : `${num}. Forduló`;

  return { num, forduloNev, fileName, isPlayoff, ag };
}

function parseScorePair(str) {
  if (!str || typeof str !== "string") return null;
  const parts = normalizeScoreString(str).split(":").map(x => Number(x.trim()));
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
  const normalizedDate = normalizeDate(incomingDoc.datum) || existingMatch?.datum || new Date().toISOString().slice(0, 10);
  const szakasz = roundInfo.isPlayoff ? "rajatszas" : (incomingDoc.szakasz || existingMatch?.szakasz || "alapszakasz");
  const ag = szakasz === "rajatszas" ? (roundInfo.ag || incomingDoc.ag || existingMatch?.ag || "felso") : null;
  const tipus = szakasz === "rajatszas" ? `rajatszas_${ag}` : (incomingDoc.tipus || existingMatch?.tipus || "alapszakasz");

  const base = existingMatch || {
    forras: "github_inbox_merged",
    datum: normalizedDate,
    szakasz,
    ag,
    fordulo: roundInfo.num,
    forduloNev: roundInfo.forduloNev,
    tipus,
    hazai_csapat: String(incomingDoc.hazai_csapat || "").trim(),
    vendeg_csapat: String(incomingDoc.vendeg_csapat || "").trim(),
    meccsek: [],
    statisztikak: []
  };

  const legMap = new Map();
  const addLeg = (leg, idx) => {
    if (!leg || typeof leg !== "object") return;
    const sorszam = Number(leg.reszmeccs_sorszam || leg.szam || (idx + 1));
    const blokk = Number(leg.blokk) || (sorszam <= 4 ? 1 : sorszam <= 8 ? 2 : 3);
    const isDoubles =
      sorszam === 4 ||
      sorszam === 8 ||
      sorszam === 12 ||
      String(leg.tipus || "").toLowerCase() === "paros";

    const hazai = isDoubles ? normalizeDoublesNames(leg.hazai) : String(leg.hazai || "").trim();
    const vendeg = isDoubles ? normalizeDoublesNames(leg.vendeg) : String(leg.vendeg || "").trim();
    const eredmeny = normalizeScoreString(leg.eredmeny || "0:0");

    legMap.set(sorszam, {
      reszmeccs_sorszam: sorszam,
      blokk,
      hazai,
      vendeg,
      eredmeny,
      h_atlag: Number(leg.h_atlag || 0),
      v_atlag: Number(leg.v_atlag || 0),
      h_max_kiszallo: Number(leg.h_max_kiszallo || 0),
      v_max_kiszallo: Number(leg.v_max_kiszallo || 0)
    });
  };

  (base.meccsek || []).forEach(addLeg);
  const incomingLegs = Array.isArray(incomingDoc.meccsek)
    ? incomingDoc.meccsek
    : (incomingDoc.eredmeny || incomingDoc.hazai ? [incomingDoc] : []);
  incomingLegs.forEach(addLeg);

  const mergedLegs = Array.from(legMap.values())
    .sort((a, b) => Number(a.reszmeccs_sorszam || 0) - Number(b.reszmeccs_sorszam || 0));

  const totals = computeMatchTotals(mergedLegs);
  const mergedStats = mergeStats(base.statisztikak, incomingDoc.statisztikak);

  return {
    ...base,
    datum: normalizedDate,
    szakasz,
    ag,
    fordulo: roundInfo.num,
    forduloNev: roundInfo.forduloNev,
    tipus,
    hazai_csapat: String(incomingDoc.hazai_csapat || base.hazai_csapat || "").trim(),
    vendeg_csapat: String(incomingDoc.vendeg_csapat || base.vendeg_csapat || "").trim(),
    ...totals,
    meccsek: mergedLegs,
    statisztikak: mergedStats
  };
}

function normalizeNewPlayerEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const nev = String(raw.nev || raw.name || "").trim().replace(/\s+/g, " ");
  const csapat = String(raw.csapat || raw.team || "").trim().toUpperCase();
  if (!nev || nev === "???" || !csapat) return null;

  const fallbackNick = nev.split(/\s+/).slice(-1)[0] || nev;
  const becenev = String(raw.becenev || raw.nickname || "").trim() || fallbackNick;
  const rawNem = String(raw.nem || raw.gender || "").trim();
  const nem = rawNem === "Férfi" || rawNem === "Női" ? rawNem : (rawNem || "Ismeretlen");

  return { nev, becenev, csapat, nem };
}

function collectUnregisteredFromDoc(doc, bucket) {
  if (!doc || typeof doc !== "object") return;

  if (Array.isArray(doc.nem_nevezett_jatekosok)) {
    for (const item of doc.nem_nevezett_jatekosok) {
      const entry = normalizeNewPlayerEntry(item);
      if (entry) bucket.push(entry);
    }
  }

  if (Array.isArray(doc.statisztikak)) {
    for (const st of doc.statisztikak) {
      if (st && st.nem_nevezett === true) {
        const entry = normalizeNewPlayerEntry(st);
        if (entry) bucket.push(entry);
      }
    }
  }
}

function extractPlayerArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.jatekosok)) return parsed.jatekosok;
  if (parsed && Array.isArray(parsed.players)) return parsed.players;
  return [];
}

function formatPlayersJson(list) {
  if (!list.length) return "[]\n";
  const lines = list.map(p =>
    `  { "nev": ${JSON.stringify(p.nev)}, "becenev": ${JSON.stringify(p.becenev)}, "csapat": ${JSON.stringify(p.csapat)}, "nem": ${JSON.stringify(p.nem)} }`
  );
  return `[\n${lines.join(",\n")}\n]\n`;
}

function syncUnregisteredPlayersFile(year, incomingEntries) {
  const yearDir = path.join(ROOT_DIR, String(year));
  const officialPath = path.join(yearDir, "jatekosok.json");
  const newPlayersPath = path.join(yearDir, "uj_nevezett_jatekosok.json");

  const officialKeys = new Set();
  if (fs.existsSync(officialPath)) {
    const officialList = extractPlayerArray(readJsonSafe(officialPath));
    for (const p of officialList) {
      const nev = String(p?.nev || p?.name || "").trim();
      const csapat = String(p?.csapat || p?.team || "").trim();
      if (nev && csapat) {
        officialKeys.add(playerKey(nev, csapat));
      }
    }
  }

  const fileExisted = fs.existsSync(newPlayersPath);
  const existingList = fileExisted ? extractPlayerArray(readJsonSafe(newPlayersPath)) : [];

  const mergedMap = new Map();

  const upsert = raw => {
    const entry = normalizeNewPlayerEntry(raw);
    if (!entry) return;
    const key = playerKey(entry.nev, entry.csapat);
    if (officialKeys.has(key)) return;

    const prev = mergedMap.get(key);
    if (!prev) {
      mergedMap.set(key, entry);
      return;
    }

    const updatedNem =
      (prev.nem === "Ismeretlen" || !prev.nem) && (entry.nem === "Férfi" || entry.nem === "Női")
        ? entry.nem
        : prev.nem;
    const updatedNick = prev.becenev || entry.becenev;
    mergedMap.set(key, {
      nev: prev.nev,
      becenev: updatedNick,
      csapat: prev.csapat,
      nem: updatedNem
    });
  };

  existingList.forEach(upsert);
  (incomingEntries || []).forEach(upsert);

  const finalList = Array.from(mergedMap.values()).sort((a, b) =>
    a.csapat.localeCompare(b.csapat, "hu") || a.nev.localeCompare(b.nev, "hu")
  );

  if (!finalList.length && !fileExisted) return;

  fs.mkdirSync(yearDir, { recursive: true });
  const nextContent = formatPlayersJson(finalList);
  const prevContent = fileExisted ? fs.readFileSync(newPlayersPath, "utf8") : "";

  if (nextContent !== prevContent) {
    fs.writeFileSync(newPlayersPath, nextContent, "utf8");
    console.log(`Frissítve: ${path.relative(ROOT_DIR, newPlayersPath)} (${finalList.length} fő)`);
  }
}

function main() {
  const inboxFiles = listJsonFilesRecursive(INBOX_DIR);
  if (!inboxFiles.length) {
    console.log("Nincs feldolgozandó fájl az inbox mappában.");
    return;
  }

  const touchedYears = new Set();
  const unregisteredByYear = new Map();

  for (const filePath of inboxFiles) {
    const parsedFile = readJsonSafe(filePath);
    if (!parsedFile || typeof parsedFile !== "object") continue;

    const docs = Array.isArray(parsedFile) ? parsedFile : [parsedFile];

    for (const doc of docs) {
      if (!doc || typeof doc !== "object") continue;

      const year = detectYear(filePath, doc);
      if (!year || year < MIN_YEAR) {
        console.log(`Kihagyva (év < ${MIN_YEAR}): ${filePath}`);
        continue;
      }

      touchedYears.add(year);
      if (!unregisteredByYear.has(year)) {
        unregisteredByYear.set(year, []);
      }
      collectUnregisteredFromDoc(doc, unregisteredByYear.get(year));

      const hTeamRaw = String(doc.hazai_csapat || "").trim();
      const vTeamRaw = String(doc.vendeg_csapat || "").trim();
      if (!hTeamRaw || !vTeamRaw) {
        console.warn(`Kihagyva (hiányzó csapatnév): ${filePath}`);
        continue;
      }

      const roundInfo = normalizeRoundInfo(doc, filePath, year);
      const yearDir = path.join(ROOT_DIR, String(year));
      const targetFile = path.join(yearDir, roundInfo.fileName);

      fs.mkdirSync(yearDir, { recursive: true });

      let existingArr = [];
      if (fs.existsSync(targetFile)) {
        const parsed = readJsonSafe(targetFile);
        if (Array.isArray(parsed)) existingArr = parsed;
      }

      const hTeam = hTeamRaw.toLowerCase();
      const vTeam = vTeamRaw.toLowerCase();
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
      console.log(`Frissítve: ${path.relative(ROOT_DIR, targetFile)} (${hTeamRaw} vs ${vTeamRaw})`);
    }
  }

  for (const year of touchedYears) {
    syncUnregisteredPlayersFile(year, unregisteredByYear.get(year) || []);
  }
}

main();
