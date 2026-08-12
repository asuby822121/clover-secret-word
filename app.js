"use strict";

/* ============================================================
   隨機數與雜湊工具（讓所有玩家用同樣的牌局代碼/回合數/課程算出同一副牌）
   ============================================================ */
function strHash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seedStr) {
  return mulberry32(strHash(seedStr));
}

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ============================================================
   CSV 解析
   ============================================================ */
function parseCSV(text) {
  const rows = [];
  let i = 0, field = "", row = [], inQuotes = false;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    } else {
      if (c === '"') { inQuotes = true; i++; continue; }
      if (c === ",") { pushField(); i++; continue; }
      if (c === "\r") { i++; continue; }
      if (c === "\n") { pushRow(); i++; continue; }
      field += c; i++; continue;
    }
  }
  if (field.length || row.length) pushRow();
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

function csvToLessons(text) {
  const rows = parseCSV(text);
  const lessons = {};
  const order = [];
  if (!rows.length) return { lessons, order };
  const header = rows[0];
  header.forEach((raw, colIdx) => {
    const lesson = (raw || "").trim();
    if (!lesson) return;
    const words = [];
    for (let r = 1; r < rows.length; r++) {
      const w = (rows[r][colIdx] || "").trim();
      if (w) words.push(w);
    }
    if (!words.length) return;
    if (!lessons[lesson]) { lessons[lesson] = []; order.push(lesson); }
    lessons[lesson].push(...words);
  });
  return { lessons, order };
}

// 0-based index -> 試算表欄位式代號（A,B,...,Z,AA,AB,...），不限 26 個
function letterForIndex(idx) {
  let n = idx + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// 試算表欄位式代號 -> 0-based index（letterForIndex 的反函數）
function indexForLetter(label) {
  let n = 0;
  for (const ch of label) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

/* ============================================================
   狀態
   ============================================================ */
const STORAGE_KEY = "clover_secret_state_v1";
const DIRS = ["up", "right", "down", "left"]; // 0=上 1=右 2=下 3=左
const DIR_LABEL = { up: "上", right: "右", down: "下", left: "左" };
const PUBLISHED_DOC_ID = "2PACX-1vT70qkZzxtiAb01pVFmHqgjZ7xFGTc4ZLzvSiDcbypccLkOPunYAt9WlFSDUHFN8lBZEZLgmHAM2uRo";
const SHEET_PRESETS = {
  "自訂詞彙": `https://docs.google.com/spreadsheets/d/e/${PUBLISHED_DOC_ID}/pub?gid=0&single=true&output=csv`,
  "國七課文": `https://docs.google.com/spreadsheets/d/e/${PUBLISHED_DOC_ID}/pub?gid=328762313&single=true&output=csv`,
  "國八課文": `https://docs.google.com/spreadsheets/d/e/${PUBLISHED_DOC_ID}/pub?gid=874274503&single=true&output=csv`,
  "國九課文": `https://docs.google.com/spreadsheets/d/e/${PUBLISHED_DOC_ID}/pub?gid=1350541064&single=true&output=csv`,
};

let state = {
  lessons: {},          // key -> [word,...]（key 在多來源時會加上來源前綴以避免撞名）
  lessonOrder: [],       // key 依讀取順序排列，索引對應字母 A/B/C...
  lessonDisplay: {},     // key -> 顯示用課名（多來源時會標註來源）
  commonWords: [],       // 常見詞語（原「自訂詞彙」分頁）攤平去重後的詞庫，不佔用課程字母，只用來自動補字數
  courseInput: "",       // 使用者輸入的課數字母
  sourcesChecked: ["自訂詞彙"], // 目前勾選的預設分頁
  customUrlEnabled: false,
  customCsvUrl: "",
  screen: "setup",
  game: null,
};

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) { /* ignore quota errors */ }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") state = Object.assign(state, parsed);
    }
  } catch (e) { /* ignore */ }
}

/* ============================================================
   卡片 / 牌局建立
   ============================================================ */
function faceAt(card, rotation, dirIndex) {
  return card.faces[(dirIndex - rotation + 4) % 4];
}

function buildGame({ seedCode, roundNum, numPlayers, playerNum, lessonName, words }) {
  const seedStr = `${seedCode}|${roundNum}|${lessonName}`;
  const deckRng = makeRng(seedStr + "|deck");
  const shuffled = shuffle(words, deckRng);

  const cards = [];
  for (let i = 0; i + 3 < shuffled.length; i += 4) {
    cards.push({ id: cards.length, faces: shuffled.slice(i, i + 4) });
  }

  const neededCards = numPlayers * 5;
  if (cards.length < neededCards) {
    return {
      error: `詞彙不足：目前「${lessonName}」有 ${words.length} 個詞（可組 ${cards.length} 張卡），此人數需要至少 ${neededCards * 4} 個詞（${neededCards} 張卡）。`,
    };
  }

  const ownStart = (playerNum - 1) * 4;
  const myCards = cards.slice(ownStart, ownStart + 4);
  const distractor = cards[numPlayers * 4 + (playerNum - 1)];

  const arrangeRng = makeRng(seedStr + `|arrange|${playerNum}`);
  const order = shuffle([0, 1, 2, 3], arrangeRng);
  const boardSlots = [null, null, null, null];
  myCards.forEach((card, idx) => {
    boardSlots[order[idx]] = {
      cardId: card.id,
      faces: card.faces,
      rotation: Math.floor(arrangeRng() * 4),
    };
  });

  const trayRng = makeRng(seedStr + `|tray|${playerNum}`);
  const distractorCard = { cardId: distractor.id, faces: distractor.faces, rotation: Math.floor(trayRng() * 4) };

  return {
    seedCode, roundNum, numPlayers, playerNum, lessonName,
    boardSlots,              // 寫密語畫面：4格 [TL,TR,BL,BR]
    answers: ["", "", "", ""], // 上/右/下/左 的密語答案
    correctPositions: boardSlots.map((s) => s.cardId), // 正確擺放（進入展示模式時會依最終板子重新計算）
    distractorCard,           // 展示模式用的干擾卡（進入展示模式時才會跟自己的卡一起洗成候選卡）
    trayCards: [],            // 展示模式的候選卡（進入展示模式時才會產生，需與寫密語當下的最終排列/旋轉一致）
    presentBoard: [null, null, null, null],
    selected: null,
    presentSelectedTrayIdx: null,
    revealed: false,
  };
}

/* ============================================================
   DOM 參照
   ============================================================ */
const el = (id) => document.getElementById(id);

const csvUrlInput = el("csvUrl");
const csvSourceCheckboxes = () => Array.from(document.querySelectorAll('input[name="csvSource"]'));
const csvSourceCustomToggle = el("csvSourceCustomToggle");
const loadCsvBtn = el("loadCsvBtn");
const downloadTemplateBtn = el("downloadTemplateBtn");
const csvStatus = el("csvStatus");
const lessonHint = el("lessonHint");
const lessonList = el("lessonList");

const courseLettersInput = el("courseLetters");
const courseSummary = el("courseSummary");
const seedCodeInput = el("seedCode");
const roundNumInput = el("roundNum");
const numPlayersInput = el("numPlayers");
const myPlayerNumInput = el("myPlayerNum");
const startBtn = el("startBtn");
const setupError = el("setupError");

const screenSetup = el("screen-setup");
const screenWriting = el("screen-writing");
const screenPresent = el("screen-present");

const writingBoard = el("writingBoard");
const toPresentBtn = el("toPresentBtn");
const backToSetupBtn1 = el("backToSetupBtn1");

const presentBoard = el("presentBoard");
const presentTray = el("presentTray");
const revealBtn = el("revealBtn");
const resetPresentBtn = el("resetPresentBtn");
const revealResult = el("revealResult");
const backToSetupBtn2 = el("backToSetupBtn2");

const helpBtn = el("helpBtn");
const helpModal = el("helpModal");
const closeHelpBtn = el("closeHelpBtn");

/* ============================================================
   畫面切換
   ============================================================ */
function showScreen(name) {
  state.screen = name;
  screenSetup.classList.toggle("hidden", name !== "setup");
  screenWriting.classList.toggle("hidden", name !== "writing");
  screenPresent.classList.toggle("hidden", name !== "present");
  saveState();
}

/* ============================================================
   ① 讀取題庫
   ============================================================ */
function renderLessonList() {
  const keys = state.lessonOrder;
  lessonList.innerHTML = "";
  if (!keys.length) {
    lessonHint.textContent = "";
    return;
  }
  lessonHint.textContent = "課程代號";
  const activeLetters = parseCourseLetters(courseLettersInput.value);
  keys.forEach((key, idx) => {
    const letter = letterForIndex(idx);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "lesson-chip" + (activeLetters.includes(letter) ? " selected" : "");
    chip.textContent = `${letter} · ${state.lessonDisplay[key] || key}（${state.lessons[key].length} 詞）`;
    chip.addEventListener("click", () => toggleCourseLetter(letter));
    lessonList.appendChild(chip);
  });
}

function toggleCourseLetter(letter) {
  const current = parseCourseLetters(courseLettersInput.value);
  const idx = current.indexOf(letter);
  if (idx === -1) current.push(letter);
  else current.splice(idx, 1);
  current.sort((a, b) => indexForLetter(a) - indexForLetter(b));
  courseLettersInput.value = current.join(", ");
  state.courseInput = courseLettersInput.value;
  saveState();
  renderLessonList();
  updateCourseSummary();
}

function parseCourseLetters(raw) {
  const tokens = (raw || "").toUpperCase().split(/[,\s]+/).map((t) => t.trim()).filter(Boolean).filter((t) => /^[A-Z]+$/.test(t));
  return Array.from(new Set(tokens)).sort((a, b) => indexForLetter(a) - indexForLetter(b));
}

function courseSelectionFromLetters(letters) {
  const valid = [];
  const invalid = [];
  letters.forEach((l) => {
    if (indexForLetter(l) < state.lessonOrder.length) valid.push(l);
    else invalid.push(l);
  });
  return { valid, invalid };
}

function updateCourseSummary() {
  const letters = parseCourseLetters(courseLettersInput.value);
  if (!letters.length) {
    courseSummary.textContent = "";
    courseSummary.className = "status-line";
    return;
  }
  const { valid, invalid } = courseSelectionFromLetters(letters);
  if (invalid.length) {
    courseSummary.textContent = `找不到課程字母：${invalid.join("、")}`;
    courseSummary.className = "status-line error";
    return;
  }
  const keys = valid.map((l) => state.lessonOrder[indexForLetter(l)]);
  const words = Array.from(new Set(keys.flatMap((k) => state.lessons[k])));
  const totalWords = words.length;

  const numPlayers = parseInt(numPlayersInput.value, 10) || 0;
  let extra = "";
  if (numPlayers >= 2) {
    const neededWords = numPlayers * 5 * 4;
    if (totalWords < neededWords) {
      const shortfall = neededWords - totalWords;
      const poolSize = (state.commonWords || []).filter((w) => !words.includes(w)).length;
      extra = poolSize >= shortfall
        ? `，字數不足將自動從常見詞語補 ${shortfall} 詞`
        : `，字數不足且常見詞語庫存也不夠（還缺 ${shortfall - poolSize} 詞）`;
    }
  }

  courseSummary.textContent = `將使用：${valid.map((l, i) => `${l}(${state.lessonDisplay[keys[i]] || keys[i]})`).join("、")}，共 ${totalWords} 詞${extra}`;
  courseSummary.className = "status-line ok";
}

function applyCsvSourceUI() {
  csvUrlInput.classList.toggle("hidden", !state.customUrlEnabled);
  if (state.customUrlEnabled) csvUrlInput.value = state.customCsvUrl || "";
}

// 回傳目前勾選的來源清單 [{label, url}, ...]，依畫面上的勾選順序排列
function selectedSources() {
  const sources = [];
  csvSourceCheckboxes().forEach((cb) => {
    if (cb.checked) sources.push({ label: cb.value, url: SHEET_PRESETS[cb.value] });
  });
  if (state.customUrlEnabled && csvUrlInput.value.trim()) {
    sources.push({ label: "自訂連結", url: csvUrlInput.value.trim() });
  }
  return sources;
}

async function loadCsv() {
  const sources = selectedSources();
  if (!sources.length) {
    csvStatus.textContent = "請至少勾選一個題庫來源。";
    csvStatus.className = "status-line error";
    return;
  }
  csvStatus.textContent = "讀取中…";
  csvStatus.className = "status-line";
  try {
    const fetched = await Promise.all(sources.map(async (src) => {
      const res = await fetch(src.url, { cache: "no-store" });
      if (!res.ok) throw new Error(`${src.label}：HTTP ${res.status}`);
      const text = await res.text();
      if (/^\s*<(!doctype|html)/i.test(text)) {
        throw new Error(`${src.label}：讀到的是網頁不是 CSV，請確認發布格式選的是 CSV（網址結尾應為 output=csv）`);
      }
      return { label: src.label, ...csvToLessons(text) };
    }));

    // 「常見詞語」（自訂詞彙分頁）不佔用課程字母，攤平去重後只當作補字數的詞庫
    const commonFetched = fetched.find((f) => f.label === "自訂詞彙");
    const courseFetched = fetched.filter((f) => f.label !== "自訂詞彙");
    const commonWords = commonFetched
      ? Array.from(new Set(commonFetched.order.flatMap((name) => commonFetched.lessons[name])))
      : [];

    const lessons = {};
    const order = [];
    const display = {};
    const multiSource = courseFetched.length > 1;
    courseFetched.forEach(({ label, lessons: subLessons, order: subOrder }) => {
      subOrder.forEach((name) => {
        const key = `${label}::${name}`;
        lessons[key] = subLessons[name];
        order.push(key);
        display[key] = multiSource ? `${name}（${label}）` : name;
      });
    });

    state.commonWords = commonWords;

    if (!order.length) {
      csvStatus.textContent = commonFetched
        ? `已讀取常見詞語 ${commonWords.length} 詞，但沒有勾選任何課文範圍（或自訂連結），請至少選一個課程來源才能產生課程代號。`
        : "讀不到資料，請確認第一列（標題列）每一欄有填課名，該欄底下有詞彙。";
      csvStatus.className = "status-line error";
      saveState();
      return;
    }
    state.lessons = lessons;
    state.lessonOrder = order;
    state.lessonDisplay = display;
    const lastLetter = letterForIndex(order.length - 1);
    csvStatus.textContent = `讀取成功，共 ${order.length} 個課數（字母 A ~ ${lastLetter}，來源：${courseFetched.map((s) => s.label).join("、")}）${commonFetched ? `，常見詞語 ${commonWords.length} 詞已備用於自動補字數` : ""}。`;
    csvStatus.className = "status-line ok";
    renderLessonList();
    updateCourseSummary();
    saveState();
  } catch (err) {
    csvStatus.textContent = "讀取失敗。（" + err.message + "）";
    csvStatus.className = "status-line error";
  }
}

async function downloadTemplate() {
  const sources = selectedSources();
  if (!sources.length) {
    csvStatus.textContent = "請先勾選至少一個題庫來源再下載範本。";
    csvStatus.className = "status-line error";
    return;
  }
  const target = sources[0];
  csvStatus.textContent = "下載範本中…";
  csvStatus.className = "status-line";
  try {
    const res = await fetch(target.url, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const text = await res.text();
    const blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${target.label}範本.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
    csvStatus.textContent = `已下載「${target.label}」的範本，你可以改內容後另外發布成自己的 Google 試算表，再勾選「自訂連結」貼上使用。`;
    csvStatus.className = "status-line ok";
  } catch (err) {
    csvStatus.textContent = "範本下載失敗。（" + err.message + "）";
    csvStatus.className = "status-line error";
  }
}

/* ============================================================
   ③ 開始遊戲
   ============================================================ */
function startGame() {
  setupError.textContent = "";

  const seedCode = seedCodeInput.value.trim();
  const roundNum = parseInt(roundNumInput.value, 10) || 1;
  const numPlayers = parseInt(numPlayersInput.value, 10) || 0;
  const playerNum = parseInt(myPlayerNumInput.value, 10) || 0;

  const letters = parseCourseLetters(courseLettersInput.value);
  if (!letters.length) {
    setupError.textContent = "請輸入要使用的課數字母（例如 A 或 ABC）。";
    return;
  }
  const { valid, invalid } = courseSelectionFromLetters(letters);
  if (invalid.length) {
    setupError.textContent = `找不到課程字母：${invalid.join("、")}，請確認題庫已讀取且字母正確。`;
    return;
  }
  if (!seedCode) {
    setupError.textContent = "請輸入牌局代碼。";
    return;
  }
  if (numPlayers < 2) {
    setupError.textContent = "玩家總人數至少要 2 人。";
    return;
  }
  if (playerNum < 1 || playerNum > numPlayers) {
    setupError.textContent = "「我是第幾位玩家」需介於 1 ~ 玩家總人數之間。";
    return;
  }

  const lessonNames = valid.map((l) => state.lessonOrder[indexForLetter(l)]);
  let words = Array.from(new Set(lessonNames.flatMap((n) => state.lessons[n])));
  const courseCode = valid.join("");

  // 課文範圍詞數不夠湊出這個人數需要的卡片數時，從常見詞語自動抽字補滿（跟 buildGame 同一套種子邏輯，確保每位玩家算出同一副牌）
  const neededWords = numPlayers * 5 * 4;
  if (words.length < neededWords) {
    const shortfall = neededWords - words.length;
    const pool = (state.commonWords || []).filter((w) => !words.includes(w));
    const backfillRng = makeRng(`${seedCode}|${roundNum}|${courseCode}|backfill`);
    const picked = shuffle(pool, backfillRng).slice(0, shortfall);
    words = words.concat(picked);
  }

  const game = buildGame({
    seedCode, roundNum, numPlayers, playerNum,
    lessonName: courseCode,
    words,
  });

  if (game.error) {
    setupError.textContent = game.error;
    return;
  }

  state.game = game;
  saveState();
  showScreen("writing");
  renderWritingBoard();
}

/* ============================================================
   寫密語畫面
   ============================================================ */
function renderWritingBoard() {
  const g = state.game;
  if (!g) return;

  const cardHtml = (slotIdx) => {
    const slot = g.boardSlots[slotIdx];
    if (!slot) return `<div class="clover-card empty"></div>`;
    const up = faceAt(slot, slot.rotation, 0);
    const right = faceAt(slot, slot.rotation, 1);
    const down = faceAt(slot, slot.rotation, 2);
    const left = faceAt(slot, slot.rotation, 3);
    const selected = g.selected === slotIdx ? " selected" : "";
    return `
      <div class="clover-card${selected}" data-slot="${slotIdx}">
        <button type="button" class="rotate-btn" data-rotate="${slotIdx}">⟳</button>
        <span class="word word-up">${up}</span>
        <span class="word word-right">${right}</span>
        <span class="word word-down">${down}</span>
        <span class="word word-left">${left}</span>
        <span class="center-mark">🧩</span>
      </div>`;
  };

  writingBoard.innerHTML = `
    <div class="edge-label-up"><div class="edge-slot">
      <span class="edge-tag">上</span>
      <input class="edge-input" data-ans="0" placeholder="密語..." value="${g.answers[0]}">
    </div></div>

    <div class="edge-label-left"><div class="edge-slot">
      <span class="edge-tag">左</span>
      <input class="edge-input" data-ans="3" placeholder="密語..." value="${g.answers[3]}">
    </div></div>

    <div class="grid2x2">
      ${cardHtml(0)}${cardHtml(1)}${cardHtml(2)}${cardHtml(3)}
    </div>

    <div class="edge-label-right"><div class="edge-slot">
      <span class="edge-tag">右</span>
      <input class="edge-input" data-ans="1" placeholder="密語..." value="${g.answers[1]}">
    </div></div>

    <div class="edge-label-down"><div class="edge-slot">
      <span class="edge-tag">下</span>
      <input class="edge-input" data-ans="2" placeholder="密語..." value="${g.answers[2]}">
    </div></div>
  `;

  writingBoard.querySelectorAll(".clover-card[data-slot]").forEach((cardEl) => {
    cardEl.addEventListener("click", (e) => {
      if (e.target.closest(".rotate-btn")) return;
      onCardClick(parseInt(cardEl.dataset.slot, 10));
    });
  });
  writingBoard.querySelectorAll("[data-rotate]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onRotate(parseInt(btn.dataset.rotate, 10));
    });
  });
  writingBoard.querySelectorAll("[data-ans]").forEach((input) => {
    input.addEventListener("input", () => {
      state.game.answers[parseInt(input.dataset.ans, 10)] = input.value;
      saveState();
    });
  });
}

function onRotate(slotIdx) {
  const g = state.game;
  const slot = g.boardSlots[slotIdx];
  if (!slot) return;
  slot.rotation = (slot.rotation + 1) % 4;
  saveState();
  renderWritingBoard();
}

function onCardClick(slotIdx) {
  const g = state.game;
  if (g.selected === null) {
    g.selected = slotIdx;
  } else if (g.selected === slotIdx) {
    g.selected = null;
  } else {
    const tmp = g.boardSlots[g.selected];
    g.boardSlots[g.selected] = g.boardSlots[slotIdx];
    g.boardSlots[slotIdx] = tmp;
    g.selected = null;
  }
  saveState();
  renderWritingBoard();
}

// 依目前板子上的最終排列與旋轉（含玩家手動旋轉/互換的結果）重新產生正確答案與候選卡，
// 密語才對得上。用固定種子洗牌，重複呼叫（例如重新整理頁面）也會得到同樣的候選卡順序。
function freezePresentDeck(g) {
  g.correctPositions = g.boardSlots.map((s) => s.cardId);
  const ownTrayCards = g.boardSlots.map((s) => ({ cardId: s.cardId, faces: s.faces, rotation: s.rotation }));
  const trayOrderRng = makeRng(`${g.seedCode}|${g.roundNum}|${g.lessonName}|trayorder|${g.playerNum}`);
  g.trayCards = shuffle(ownTrayCards.concat([g.distractorCard]), trayOrderRng);
}

function goToPresent() {
  const g = state.game;
  freezePresentDeck(g);
  g.presentBoard = [null, null, null, null];
  g.presentSelectedTrayIdx = null;
  g.revealed = false;
  saveState();
  showScreen("present");
  renderPresent();
}

/* ============================================================
   展示畫面
   ============================================================ */
function renderPresent() {
  const g = state.game;
  if (!g) return;

  const placedCardIds = new Set(g.presentBoard.filter((v) => v !== null).map((v) => v.cardId));

  const boardCellHtml = (slotIdx) => {
    const placed = g.presentBoard[slotIdx];
    if (!placed) {
      return `<div class="clover-card empty" data-board-cell="${slotIdx}"></div>`;
    }
    const up = faceAt(placed, placed.rotation, 0);
    const right = faceAt(placed, placed.rotation, 1);
    const down = faceAt(placed, placed.rotation, 2);
    const left = faceAt(placed, placed.rotation, 3);
    let statusClass = "";
    if (g.revealed) {
      statusClass = g.correctPositions[slotIdx] === placed.cardId ? " correct" : " wrong";
    }
    return `
      <div class="clover-card${statusClass}" data-board-cell="${slotIdx}">
        <span class="word word-up">${up}</span>
        <span class="word word-right">${right}</span>
        <span class="word word-down">${down}</span>
        <span class="word word-left">${left}</span>
        <span class="center-mark">🧩</span>
      </div>`;
  };

  presentBoard.innerHTML = `
    <div class="edge-label-up"><div class="edge-slot">
      <span class="edge-tag">上</span>
      <div class="answer-tag">${escapeHtml(g.answers[0]) || "（未填寫）"}</div>
    </div></div>
    <div class="edge-label-left"><div class="edge-slot">
      <span class="edge-tag">左</span>
      <div class="answer-tag">${escapeHtml(g.answers[3]) || "（未填寫）"}</div>
    </div></div>
    <div class="grid2x2">
      ${boardCellHtml(0)}${boardCellHtml(1)}${boardCellHtml(2)}${boardCellHtml(3)}
    </div>
    <div class="edge-label-right"><div class="edge-slot">
      <span class="edge-tag">右</span>
      <div class="answer-tag">${escapeHtml(g.answers[1]) || "（未填寫）"}</div>
    </div></div>
    <div class="edge-label-down"><div class="edge-slot">
      <span class="edge-tag">下</span>
      <div class="answer-tag">${escapeHtml(g.answers[2]) || "（未填寫）"}</div>
    </div></div>
  `;

  presentTray.innerHTML = g.trayCards
    .map((card, idx) => {
      const picked = placedCardIds.has(card.cardId);
      const selected = g.presentSelectedTrayIdx === idx ? " selected" : "";
      const up = faceAt(card, card.rotation, 0);
      const right = faceAt(card, card.rotation, 1);
      const down = faceAt(card, card.rotation, 2);
      const left = faceAt(card, card.rotation, 3);
      return `
        <div class="clover-card${picked ? " picked" : ""}${selected}" data-tray="${idx}">
          <span class="word word-up">${up}</span>
          <span class="word word-right">${right}</span>
          <span class="word word-down">${down}</span>
          <span class="word word-left">${left}</span>
          <span class="center-mark">🧩</span>
        </div>`;
    })
    .join("");

  presentTray.querySelectorAll("[data-tray]").forEach((elm) => {
    elm.addEventListener("click", () => onTrayClick(parseInt(elm.dataset.tray, 10)));
  });
  presentBoard.querySelectorAll("[data-board-cell]").forEach((elm) => {
    elm.addEventListener("click", () => onBoardCellClick(parseInt(elm.dataset.boardCell, 10)));
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function onTrayClick(idx) {
  const g = state.game;
  const card = g.trayCards[idx];
  const alreadyPlaced = g.presentBoard.some((v) => v && v.cardId === card.cardId);
  if (alreadyPlaced) return;
  g.presentSelectedTrayIdx = g.presentSelectedTrayIdx === idx ? null : idx;
  saveState();
  renderPresent();
}

function onBoardCellClick(slotIdx) {
  const g = state.game;
  if (g.revealed) return;
  const current = g.presentBoard[slotIdx];
  if (current) {
    g.presentBoard[slotIdx] = null;
    saveState();
    renderPresent();
    return;
  }
  if (g.presentSelectedTrayIdx === null) return;
  const card = g.trayCards[g.presentSelectedTrayIdx];
  g.presentBoard[slotIdx] = card;
  g.presentSelectedTrayIdx = null;
  saveState();
  renderPresent();
}

function resetPresent() {
  const g = state.game;
  g.presentBoard = [null, null, null, null];
  g.presentSelectedTrayIdx = null;
  g.revealed = false;
  revealResult.textContent = "";
  saveState();
  renderPresent();
}

function revealAnswer() {
  const g = state.game;
  g.revealed = true;
  const allCorrect = g.presentBoard.every((v, idx) => v && v.cardId === g.correctPositions[idx]);
  revealResult.textContent = allCorrect ? "🎉 全部正確！" : "還有卡片放錯位置，繼續討論看看～";
  revealResult.className = "status-line " + (allCorrect ? "ok" : "error");
  saveState();
  renderPresent();
}

/* ============================================================
   事件綁定
   ============================================================ */
loadCsvBtn.addEventListener("click", loadCsv);
downloadTemplateBtn.addEventListener("click", downloadTemplate);
csvSourceCheckboxes().forEach((cb) => {
  cb.addEventListener("change", () => {
    state.sourcesChecked = csvSourceCheckboxes().filter((c) => c.checked).map((c) => c.value);
    saveState();
  });
});
csvSourceCustomToggle.addEventListener("change", () => {
  state.customUrlEnabled = csvSourceCustomToggle.checked;
  applyCsvSourceUI();
  saveState();
});
csvUrlInput.addEventListener("input", () => {
  state.customCsvUrl = csvUrlInput.value;
  saveState();
});
courseLettersInput.addEventListener("input", () => {
  state.courseInput = courseLettersInput.value;
  saveState();
  renderLessonList();
  updateCourseSummary();
});
numPlayersInput.addEventListener("input", updateCourseSummary);
startBtn.addEventListener("click", startGame);
toPresentBtn.addEventListener("click", goToPresent);
backToSetupBtn1.addEventListener("click", () => showScreen("setup"));
backToSetupBtn2.addEventListener("click", () => { state.game = null; saveState(); showScreen("setup"); });
revealBtn.addEventListener("click", revealAnswer);
resetPresentBtn.addEventListener("click", resetPresent);

helpBtn.addEventListener("click", () => helpModal.classList.remove("hidden"));
closeHelpBtn.addEventListener("click", () => helpModal.classList.add("hidden"));
helpModal.addEventListener("click", (e) => { if (e.target === helpModal) helpModal.classList.add("hidden"); });

/* ============================================================
   初始化
   ============================================================ */
function init() {
  loadState();
  courseLettersInput.value = state.courseInput || "";
  const checkedSet = new Set(state.sourcesChecked || ["自訂詞彙"]);
  csvSourceCheckboxes().forEach((cb) => { cb.checked = checkedSet.has(cb.value); });
  csvSourceCustomToggle.checked = !!state.customUrlEnabled;
  applyCsvSourceUI();
  if (state.lessonOrder && state.lessonOrder.length) {
    renderLessonList();
    updateCourseSummary();
  }
  if (state.game) {
    if (state.screen === "present") {
      freezePresentDeck(state.game); // 修復舊版留下、可能沒對齊的候選卡資料
      saveState();
      showScreen("present");
      renderPresent();
    } else {
      showScreen("writing");
      renderWritingBoard();
    }
  } else {
    showScreen(state.screen || "setup");
  }
}

init();
