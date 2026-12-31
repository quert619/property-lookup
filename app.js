const DATA_PATH = "./properties.csv";
const MAX_RESULTS = 8;
const MIN_SCORE = 0.22;

const ABBREV_MAP = {
  avenue: "ave",
  boulevard: "blvd",
  street: "st",
  road: "rd",
  drive: "dr",
  place: "pl",
  lane: "ln",
  court: "ct",
  parkway: "pkwy",
  highway: "hwy",
  terrace: "ter",
  circle: "cir",
  square: "sq",
  suite: "ste",
  north: "n",
  south: "s",
  east: "e",
  west: "w",
  saint: "st",
  mount: "mt"
};

let records = [];

const queryInput = document.getElementById("query-input");
const stateFilter = document.getElementById("state-filter");
const searchBtn = document.getElementById("search-btn");
const clearBtn = document.getElementById("clear-btn");
const statusText = document.getElementById("status-text");
const searchForm = document.getElementById("search-form");
const resultsSection = document.getElementById("results-section");
const primaryResultEl = document.getElementById("primary-result");
const alternativesWrapper = document.getElementById("alternatives-wrapper");
const alternativesListEl = document.getElementById("alternatives-list");
const emptyStateEl = document.getElementById("empty-state");

function normalizeText(value) {
  if (!value) return "";
  return String(value)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ABBREV_MAP[tok] || tok)
    .join(" ");
}

function tokenize(normStr) {
  if (!normStr) return [];
  return normStr.split(" ").filter(Boolean);
}

function getBigrams(str) {
  const clean = str.replace(/\s+/g, " ").trim();
  const map = new Map();
  if (clean.length < 2) return map;
  for (let i = 0; i < clean.length - 1; i++) {
    const bg = clean.slice(i, i + 2);
    map.set(bg, (map.get(bg) || 0) + 1);
  }
  return map;
}

function diceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const mapA = getBigrams(a);
  const mapB = getBigrams(b);
  let matches = 0;
  let totalA = 0;
  let totalB = 0;

  for (const count of mapA.values()) totalA += count;
  for (const count of mapB.values()) totalB += count;

  for (const [bg, countA] of mapA.entries()) {
    const countB = mapB.get(bg) || 0;
    matches += Math.min(countA, countB);
  }
  return (2 * matches) / (totalA + totalB);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function tokenSimilarity(qTok, rTok) {
  if (qTok === rTok) return 1;
  if (rTok.startsWith(qTok) && qTok.length >= 2) return 0.88;
  if (qTok.startsWith(rTok) && rTok.length >= 3) return 0.8;

  const maxLen = Math.max(qTok.length, rTok.length);
  if (maxLen <= 2 || Math.abs(qTok.length - rTok.length) > 2) return 0;

  const dist = levenshtein(qTok, rTok);
  const sim = 1 - dist / maxLen;
  return sim >= 0.7 ? sim * 0.85 : 0;
}

function buildRecord(raw) {
  const siteId = String(raw["Site ID"] ?? "").trim();
  const name = String(raw["Name"] ?? "").trim();
  const address = String(raw["Address"] ?? "").trim();
  const city = String(raw["City"] ?? "").trim();
  const state = String(raw["State"] ?? "").trim();

  if (!siteId && !name) return null;

  const nameNorm = normalizeText(name);
  const addressNorm = normalizeText(address);
  const cityNorm = normalizeText(city);
  const stateNorm = normalizeText(state);
  const combinedNorm = [siteId, nameNorm, addressNorm, cityNorm, stateNorm]
    .filter(Boolean)
    .join(" ");

  return {
    siteId,
    name,
    address,
    city,
    state,
    nameNorm,
    addressNorm,
    cityNorm,
    stateNorm,
    combinedNorm,
    nameTokens: tokenize(nameNorm),
    addressTokens: tokenize(addressNorm),
    cityTokens: tokenize(cityNorm),
    allTokens: Array.from(new Set(tokenize(combinedNorm)))
  };
}

function scoreRecord(rec, rawQuery, qNorm, qTokens) {
  // 1. Exact Site ID match
  if (rawQuery === rec.siteId) {
    return { score: 1.0, exact: true, reason: "Exact Site ID" };
  }

  // 2. Exact normalized Name, Address, or full composite match
  const fullComposite = [rec.nameNorm, rec.addressNorm, rec.cityNorm, rec.stateNorm]
    .filter(Boolean)
    .join(" ");
  if (
    qNorm === rec.nameNorm ||
    (rec.addressNorm && qNorm === rec.addressNorm) ||
    qNorm === fullComposite
  ) {
    return { score: 0.99, exact: true, reason: "Exact Name/Address" };
  }

  // 3. Weighted token matching across fields
  let matchedWeight = 0;
  let fieldBoost = 0;
  const fieldHits = { id: false, name: false, address: false, city: false, state: false };

  for (const qt of qTokens) {
    let bestTokScore = 0;

    if (qt === rec.siteId) {
      bestTokScore = 1.0;
      fieldHits.id = true;
    } else {
      for (const rt of rec.allTokens) {
        const s = tokenSimilarity(qt, rt);
        if (s > bestTokScore) bestTokScore = s;
        if (bestTokScore === 1) break;
      }
    }

    if (bestTokScore > 0) {
      matchedWeight += bestTokScore;
      if (rec.nameTokens.includes(qt)) fieldHits.name = true;
      if (rec.addressTokens.includes(qt)) fieldHits.address = true;
      if (rec.cityTokens.includes(qt)) fieldHits.city = true;
      if (rec.stateNorm && qt === rec.stateNorm) fieldHits.state = true;
    }
  }

  const tokenCoverage = qTokens.length ? matchedWeight / qTokens.length : 0;

  // Quick reject when almost no tokens match and query isn't a close name typo
  if (tokenCoverage < 0.2) {
    const nameDice = diceSimilarity(qNorm, rec.nameNorm);
    if (nameDice < 0.45) return { score: 0, exact: false };
    return { score: nameDice * 0.72, exact: false };
  }

  // Substring & multi-field alignment bonuses
  if (rec.nameNorm.includes(qNorm) && qNorm.length >= 4) fieldBoost += 0.14;
  else if (rec.combinedNorm.includes(qNorm) && qNorm.length >= 4) fieldBoost += 0.1;

  if (fieldHits.id) fieldBoost += 0.25;
  if (fieldHits.name && fieldHits.city) fieldBoost += 0.08;
  if (fieldHits.name && fieldHits.address) fieldBoost += 0.1;
  if (fieldHits.city && fieldHits.state) fieldBoost += 0.05;

  const diceName = diceSimilarity(qNorm, rec.nameNorm);
  const diceCombined = diceSimilarity(qNorm, rec.combinedNorm);
  const similarity = Math.max(diceName, diceCombined);

  const score = Math.min(0.97, tokenCoverage * 0.68 + similarity * 0.22 + fieldBoost);
  return { score, exact: false };
}

function searchProperties(query, selectedState) {
  const rawQuery = query.trim();
  const qNorm = normalizeText(rawQuery);
  const qTokens = tokenize(qNorm);

  if (!qNorm) return [];

  const pool = selectedState
    ? records.filter((r) => r.state.toUpperCase() === selectedState)
    : records;

  const scored = [];
  for (let i = 0; i < pool.length; i++) {
    const rec = pool[i];
    const result = scoreRecord(rec, rawQuery, qNorm, qTokens);
    if (result.score >= MIN_SCORE) {
      scored.push({ rec, ...result });
    }
  }

  scored.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    return b.score - a.score;
  });

  return scored.slice(0, MAX_RESULTS);
}

function escapeHtml(str) {
  return String(str || "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatCopyText(rec) {
  return [
    `Site ID: ${rec.siteId || "N/A"}`,
    `Name: ${rec.name || "N/A"}`,
    `Address: ${rec.address || "N/A"}`,
    `City: ${rec.city || "N/A"}`,
    `State: ${rec.state || "N/A"}`
  ].join("\n");
}

async function copyRecord(rec, buttonEl) {
  try {
    await navigator.clipboard.writeText(formatCopyText(rec));
    const prev = buttonEl.textContent;
    buttonEl.textContent = "Copied";
    setTimeout(() => {
      buttonEl.textContent = prev;
    }, 1500);
  } catch {
    buttonEl.textContent = "Copy failed";
  }
}

function renderResults(matches) {
  if (!matches.length) {
    resultsSection.hidden = true;
    emptyStateEl.hidden = false;
    return;
  }

  emptyStateEl.hidden = true;
  resultsSection.hidden = false;

  const [top, ...others] = matches;
  const isExact = top.exact || top.score >= 0.96;
  const pct = Math.round(top.score * 100);

  primaryResultEl.innerHTML = `
    <article class="card primary-card">
      <div class="card-header">
        <div class="badges">
          <span class="badge ${isExact ? "badge-exact" : "badge-close"}">
            ${isExact ? "Exact Match" : "Closest Match"}
          </span>
          <span class="confidence">${pct}% match confidence</span>
        </div>
        <button type="button" class="copy-btn" id="copy-primary-btn">Copy Details</button>
      </div>
      <h2 class="property-title">${escapeHtml(top.rec.name)}</h2>
      <div class="details-grid">
        <div class="detail-item">
          <span class="detail-label">Site ID</span>
          <span class="detail-value">${escapeHtml(top.rec.siteId)}</span>
        </div>
        <div class="detail-item">
          <span class="detail-label">Address</span>
          <span class="detail-value">${escapeHtml(top.rec.address)}</span>
        </div>
        <div class="detail-item">
          <span class="detail-label">City</span>
          <span class="detail-value">${escapeHtml(top.rec.city)}</span>
        </div>
        <div class="detail-item">
          <span class="detail-label">State</span>
          <span class="detail-value">${escapeHtml(top.rec.state)}</span>
        </div>
      </div>
    </article>
  `;

  document
    .getElementById("copy-primary-btn")
    .addEventListener("click", (e) => copyRecord(top.rec, e.currentTarget));

  if (others.length) {
    alternativesWrapper.hidden = false;
    alternativesListEl.innerHTML = "";

    others.forEach((item) => {
      const card = document.createElement("article");
      card.className = "card alt-card";
      const location = [item.rec.address, item.rec.city, item.rec.state]
        .filter(Boolean)
        .join(", ");

      card.innerHTML = `
        <div class="alt-main">
          <div class="alt-name">${escapeHtml(item.rec.name)}</div>
          <div class="alt-meta">
            Site ID: <strong>${escapeHtml(item.rec.siteId)}</strong> &middot; ${escapeHtml(location)}
          </div>
        </div>
        <div class="alt-actions">
          <span class="confidence">${Math.round(item.score * 100)}%</span>
          <button type="button" class="copy-btn">Copy</button>
        </div>
      `;

      card
        .querySelector(".copy-btn")
        .addEventListener("click", (e) => copyRecord(item.rec, e.currentTarget));

      alternativesListEl.appendChild(card);
    });
  } else {
    alternativesWrapper.hidden = true;
    alternativesListEl.innerHTML = "";
  }
}

function runLookup() {
  const q = queryInput.value.trim();
  clearBtn.hidden = !q && !stateFilter.value;

  if (!q) {
    resultsSection.hidden = true;
    emptyStateEl.hidden = true;
    return;
  }

  const matches = searchProperties(q, stateFilter.value);
  renderResults(matches);
}

function populateStates() {
  const states = Array.from(
    new Set(records.map((r) => r.state.toUpperCase()).filter(Boolean))
  ).sort();

  const fragment = document.createDocumentFragment();
  states.forEach((st) => {
    const opt = document.createElement("option");
    opt.value = st;
    opt.textContent = st;
    fragment.appendChild(opt);
  });
  stateFilter.appendChild(fragment);
}

function init() {
  Papa.parse(DATA_PATH, {
    download: true,
    header: true,
    skipEmptyLines: true,
    complete: (results) => {
      records = results.data.map(buildRecord).filter(Boolean);
      populateStates();

      queryInput.disabled = false;
      stateFilter.disabled = false;
      searchBtn.disabled = false;
      statusText.textContent = `Ready — ${records.length.toLocaleString()} properties indexed.`;
      queryInput.focus();
    },
    error: () => {
      statusText.textContent = "Unable to load the property directory. Ensure properties.csv is in the repository root.";
    }
  });
}

let debounceTimer;
queryInput.addEventListener("input", () => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(runLookup, 180);
});

stateFilter.addEventListener("change", runLookup);

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(debounceTimer);
  runLookup();
});

clearBtn.addEventListener("click", () => {
  queryInput.value = "";
  stateFilter.value = "";
  clearBtn.hidden = true;
  resultsSection.hidden = true;
  emptyStateEl.hidden = true;
  queryInput.focus();
});

init();
