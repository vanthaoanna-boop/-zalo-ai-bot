
const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const dns = require("dns");
const { Resvg } = require("@resvg/resvg-js");

dns.setDefaultResultOrder("ipv4first");

const app = express();
app.use(express.json({ limit: "20mb" }));

// ================= CONFIG =================

const TOKEN = process.env.ZALO_BOT_TOKEN || process.env.BOT_TOKEN;
const SECRET = process.env.ZALO_SECRET || process.env.WEBHOOK_SECRET;
const WEBHOOK_URL = (process.env.WEBHOOK_URL || "").replace(/\/+$/, "");
const PORT = process.env.PORT || 3000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const GOLD_UIDS = (process.env.GOLD_UIDS || "").split(",").map(x => x.trim()).filter(Boolean);
const SILVER_UIDS = (process.env.SILVER_UIDS || "").split(",").map(x => x.trim()).filter(Boolean);

const API = `https://bot-api.zaloplatforms.com/bot${TOKEN}`;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, "database.json");
const OUTPUT_DIR = path.join(DATA_DIR, "generated");
const MAP_DIR = path.join(DATA_DIR, "maps");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(MAP_DIR, { recursive: true });

app.use("/generated", express.static(OUTPUT_DIR));

// ================= MAPS =================

// Thứ tự map cố định. Không cần AI nhận diện tên ảnh.
const MAP_ASSETS = [
  { id: 1, name: "ĐẢO QUÂN SỰ", file: "map1" },
  { id: 2, name: "ĐẢO THIÊN ĐƯỜNG", file: "map2" },
  { id: 3, name: "ĐẢO SA MẠC", file: "map3" },
  { id: 4, name: "ĐẢO THẾ KỶ", file: "map4" }
];

function getMapFile(index) {
  const map = MAP_ASSETS[index - 1];
  if (!map) return null;

  const extensions = [".jpg", ".jpeg", ".png", ".webp"];
  for (const ext of extensions) {
    const file = path.join(MAP_DIR, map.file + ext);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
  }
  return null;
}

function getMapDataUri(map) {
  const filePath = getMapFile(map.id);
  if (!filePath) return null;

  const buffer = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === ".png" ? "image/png" :
    ext === ".webp" ? "image/webp" : "image/jpeg";

  return `data:${mime};base64,${buffer.toString("base64")}`;
}

function mapStatus() {
  return MAP_ASSETS.map(map => {
    const file = getMapFile(map.id);
    return `${file ? "✅" : "❌"} ${map.id}. ${map.name}${file ? " - Đã lưu" : " - Chưa có ảnh"}`;
  }).join("\n");
}

async function saveMapImage(index, imageUrl) {
  const map = MAP_ASSETS[index - 1];
  if (!map) throw new Error("Số map phải từ 1 đến 4.");

  const image = await downloadImage(imageUrl);

  let ext = ".jpg";
  if (image.mimeType.includes("png")) ext = ".png";
  else if (image.mimeType.includes("webp")) ext = ".webp";
  else if (image.mimeType.includes("jpeg")) ext = ".jpg";

  // Xóa ảnh cũ trước khi lưu ảnh mới.
  for (const oldExt of [".jpg", ".jpeg", ".png", ".webp"]) {
    const oldFile = path.join(MAP_DIR, map.file + oldExt);
    if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
  }

  const filePath = path.join(MAP_DIR, map.file + ext);
  fs.writeFileSync(filePath, image.data);

  return filePath;
}

function deleteMapImage(index) {
  const map = MAP_ASSETS[index - 1];
  if (!map) return false;

  let deleted = false;
  for (const ext of [".jpg", ".jpeg", ".png", ".webp"]) {
    const file = path.join(MAP_DIR, map.file + ext);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      deleted = true;
    }
  }
  return deleted;
}

// ================= DATABASE =================

function loadDB() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      return {
        chats: {},
        games: ["Đảo Quân Sự", "Đảo Thiên Đường", "Đảo Sa Mạc", "Đảo Thế Kỷ"],
        leaderboardDesign: {
          accent: "#facc15",
          background: "#09090b",
          title: "LEADERBOARD",
          showMaps: true,
          showLogo: true,
          instructions: ""
        }
      };
    }

    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    data.chats ||= {};
    data.games ||= ["Đảo Quân Sự", "Đảo Thiên Đường", "Đảo Sa Mạc", "Đảo Thế Kỷ"];
    data.leaderboardDesign ||= {};
    data.leaderboardDesign.accent ||= "#facc15";
    data.leaderboardDesign.background ||= "#09090b";
    data.leaderboardDesign.title ||= "LEADERBOARD";
    if (data.leaderboardDesign.showMaps === undefined) data.leaderboardDesign.showMaps = true;
    if (data.leaderboardDesign.showLogo === undefined) data.leaderboardDesign.showLogo = true;
    data.leaderboardDesign.instructions ||= "";
    return data;
  } catch (e) {
    console.error("LOI DATABASE:", e.message);
    return {
      chats: {},
      games: [],
      leaderboardDesign: {
        accent: "#facc15",
        background: "#09090b",
        title: "LEADERBOARD",
        showMaps: true,
        showLogo: true,
        instructions: ""
      }
    };
  }
}

let db = loadDB();

function saveDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getChat(chatId) {
  db.chats[chatId] ||= {
    tables: [],
    waitingTemplate: false,
    waitingQR: false,
    waitingScoreImage: null,
    waitingMapImage: null,
    qr: null,
    reminderMinutes: 0
  };

  const chat = db.chats[chatId];
  chat.tables ||= [];
  if (chat.waitingScoreImage === undefined) chat.waitingScoreImage = null;
  if (chat.waitingMapImage === undefined) chat.waitingMapImage = null;
  return chat;
}

// ================= ROLE =================

function getRole(uid) {
  if (GOLD_UIDS.includes(String(uid))) return "GOLD";
  if (SILVER_UIDS.includes(String(uid))) return "SILVER";
  return "MEMBER";
}

function canManage(role) {
  return role === "GOLD" || role === "SILVER";
}

// ================= ZALO API =================

async function api(method, data) {
  if (!TOKEN) throw new Error("Thiếu ZALO_BOT_TOKEN");
  const res = await axios.post(`${API}/${method}`, data, {
    timeout: 30000,
    family: 4
  });
  return res.data;
}

async function say(chatId, text) {
  try {
    return await api("sendMessage", { chat_id: chatId, text: String(text) });
  } catch (e) {
    console.error("SEND MESSAGE:", e.response?.data || e.message);
  }
}

async function sendPhoto(chatId, photo) {
  try {
    return await api("sendPhoto", { chat_id: chatId, photo });
  } catch (e) {
    console.error("SEND PHOTO:", e.response?.data || e.message);
    await say(chatId, "Bot không gửi được ảnh. Kiểm tra URL ảnh hoặc API Zalo.");
  }
}

// ================= EVENT DATA =================

function getMessage(event) {
  return event.message || event;
}

function getText(event) {
  const m = getMessage(event);
  return String(m.text || m.content?.text || event.text || "").trim();
}

function getSenderId(event) {
  const m = getMessage(event);
  return String(
    m.from?.id || m.sender?.id || m.sender_id ||
    event.from?.id || event.sender?.id || event.sender_id || ""
  );
}

function getChatId(event) {
  const m = getMessage(event);
  return String(
    m.chat?.id || m.chat_id || event.chat?.id ||
    event.chat_id || m.from?.id || event.from?.id || ""
  );
}

function findImageUrl(value) {
  if (!value) return null;

  if (typeof value === "string") {
    return /^https?:\/\//i.test(value) ? value : null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findImageUrl(item);
      if (found) return found;
    }
    return null;
  }

  if (typeof value === "object") {
    for (const key of [
      "url", "file_url", "src", "photo_url",
      "image_url", "download_url", "thumbnail_url"
    ]) {
      if (value[key]) {
        const found = findImageUrl(value[key]);
        if (found) return found;
      }
    }

    for (const key of ["photo", "photos", "images", "attachments", "attachment"]) {
      if (value[key]) {
        const found = findImageUrl(value[key]);
        if (found) return found;
      }
    }
  }

  return null;
}

function getPhoto(event) {
  const m = getMessage(event);
  return findImageUrl(
    m.photo || m.photos || m.attachments || m.images ||
    m.attachment || m.photo_url || m.image_url ||
    m.content || event.photo || event.attachments || event.images
  );
}

function getMentions(event) {
  const m = getMessage(event);
  const raw =
    m.mentions || m.mention || m.entities?.mentions ||
    m.metadata?.mentions || event.mentions || [];

  if (!Array.isArray(raw)) return [];

  return raw.map(x => ({
    uid: String(x.uid || x.user_id || x.id || x.mention_id || ""),
    name: String(x.name || x.display_name || x.username || "")
  })).filter(x => x.uid);
}

// ================= FORMAT =================

function normalizeTime(value) {
  const m = String(value || "").toLowerCase().replace(/\s/g, "")
    .match(/^(\d{1,2})(?:h|:)(\d{0,2})$/);

  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return null;

  return `${String(h).padStart(2, "0")}h${String(min).padStart(2, "0")}`;
}

function displayTime(time) {
  return time.replace(/^0/, "");
}

function timeIcon(time) {
  const h = Number(time.slice(0, 2));
  const icons = ["🕛", "🕐", "🕑", "🕒", "🕓", "🕔",
    "🕕", "🕖", "🕗", "🕘", "🕙", "🕚"];
  return icons[h % 12];
}

const NUMBERS = [
  "0️⃣1️⃣", "0️⃣2️⃣", "0️⃣3️⃣", "0️⃣4️⃣", "0️⃣5️⃣",
  "0️⃣6️⃣", "0️⃣7️⃣", "0️⃣8️⃣", "0️⃣9️⃣", "1️⃣0️⃣",
  "1️⃣1️⃣", "1️⃣2️⃣", "1️⃣3️⃣", "1️⃣4️⃣", "1️⃣5️⃣",
  "1️⃣6️⃣", "1️⃣7️⃣", "1️⃣8️⃣", "1️⃣9️⃣", "2️⃣0️⃣",
  "2️⃣1️⃣", "2️⃣2️⃣", "2️⃣3️⃣", "2️⃣4️⃣", "2️⃣5️⃣",
  "2️⃣6️⃣", "2️⃣7️⃣", "2️⃣8️⃣", "2️⃣9️⃣", "3️⃣0️⃣",
  "3️⃣1️⃣", "3️⃣2️⃣", "3️⃣3️⃣", "3️⃣4️⃣", "3️⃣5️⃣",
  "3️⃣6️⃣", "3️⃣7️⃣", "3️⃣8️⃣", "3️⃣9️⃣", "4️⃣0️⃣",
  "4️⃣1️⃣", "4️⃣2️⃣", "4️⃣3️⃣", "4️⃣4️⃣", "4️⃣5️⃣",
  "4️⃣6️⃣", "4️⃣7️⃣", "4️⃣8️⃣", "4️⃣9️⃣", "5️⃣0️⃣"
];

function splitPrize(text) {
  return String(text || "").trim().split(/[\s-]+/).filter(Boolean).slice(0, 3);
}

// ================= TABLE TEMPLATE =================

function makeTable(time, fee, capacity, prizes) {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    time, fee, capacity, prizes,
    slots: Array.from({ length: capacity }, () => null),
    label: ""
  };
}

function parseTemplate(text) {
  const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const tables = [];

  for (const line of lines) {
    const parts = line.split("|").map(x => x.trim());
    if (parts.length < 4) continue;

    const time = normalizeTime(parts[0]);
    const fee = parts[1];
    const capacity = Number(parts[2]);
    const prizes = splitPrize(parts.slice(3).join(" "));

    if (!time || !fee || !Number.isInteger(capacity) ||
        capacity < 1 || capacity > 50 || prizes.length !== 3) continue;

    tables.push(makeTable(time, fee, capacity, prizes));
  }

  const groups = {};
  for (const table of tables) {
    const key = `${table.time}|${table.fee.toLowerCase()}`;
    groups[key] ||= [];
    groups[key].push(table);
  }

  for (const group of Object.values(groups)) {
    if (group.length > 1) {
      group.forEach((table, i) => {
        table.label = String.fromCharCode(65 + i);
      });
    }
  }

  return tables;
}

// ================= RENDER SLOT TABLE =================

function renderTable(chat) {
  if (!chat.tables.length) {
    return "Chưa có bảng nào. Quản lý dùng .luumau để tạo bảng.";
  }

  const lines = ["CUSTOM HV", ""];
  const prizeSeen = new Set();

  for (const table of chat.tables) {
    const key = `${table.fee}|${table.prizes.join("|")}`;
    if (!prizeSeen.has(key)) {
      prizeSeen.add(key);
      lines.push(`${table.fee} 🍀 ${table.prizes.join(" - ")}`);
    }
  }

  lines.push("", "━━━━━━━━━━━━━━━━━━");

  for (const table of chat.tables) {
    const label = table.label ? ` ${table.label}` : "";
    lines.push(`${displayTime(table.time)} ${timeIcon(table.time)} ${table.fee}${label}`);

    for (let i = 0; i < table.capacity; i++) {
      const player = table.slots[i];
      const number = NUMBERS[i] || `${i + 1}.`;
      lines.push(player ? `${number} ${player.displayName}` : number);
    }

    lines.push("", "━━━━━━━━━━━━━━━━━━");
  }

  lines.push("");
  db.games.forEach((game, i) => lines.push(`G${i + 1} ${game}`));
  return lines.join("\n");
}

// ================= AVAILABLE SLOT =================

function renderAvailableSlots(chat) {
  const lines = [
    "Dạ, ban quản lý CUSTOM HV kính chào thượng đế ạ ❤️",
    "Custom hôm nay còn slot, thượng đế có muốn em xếp chỗ không ạ?",
    "",
    "Chỗ còn lại:"
  ];

  const available = chat.tables.filter(table => table.slots.some(slot => !slot));

  if (!available.length) {
    lines.push("• Hôm nay hiện đã hết slot ạ.");
  } else {
    for (const table of available) {
      const remaining = table.slots.filter(slot => !slot).length;
      const label = table.label ? ` ${table.label}` : "";
      lines.push(`• ${displayTime(table.time)}-${table.fee}${label}: còn ${remaining} slot`);
    }
  }

  lines.push(
    "",
    "Thượng đế gõ giờ muốn lên (VD: qr lên 13h), em gửi qr đăng ký liền.",
    "Rất mong được đồng hành cùng thượng đế ạ ❤️"
  );

  return lines.join("\n");
}

// ================= FIND TABLE =================

function findTables(chat, time, fee) {
  return chat.tables.filter(t =>
    t.time === normalizeTime(time) &&
    t.fee.toLowerCase() === String(fee).toLowerCase()
  );
}

function chooseTable(chat, time, fee, label) {
  const tables = findTables(chat, time, fee);
  if (!tables.length) return null;
  if (label) return tables.find(t => t.label === label.toUpperCase()) || null;
  return tables.find(t => t.slots.some(s => !s)) || tables[0];
}

// ================= REGISTER =================

function addRegistration(table, uid, displayName) {
  const index = table.slots.findIndex(s => !s);
  if (index < 0) return null;

  const sameCount = table.slots.filter(s => s && s.uid === String(uid)).length;
  const number = sameCount + 1;

  table.slots[index] = {
    uid: String(uid),
    displayName: number > 1 ? `${displayName} ${number}` : displayName
  };

  return index + 1;
}

function parseRegistration(text) {
  const clean = text.replace(/^\./, "").trim();
  const match = clean.match(
    /^(.+?)\s+(\d{1,2}(?:h|:\d{0,2}))\s+(\S+)(?:\s+([A-Za-z]))?$/i
  );

  if (!match) return null;

  return {
    name: match[1].trim(),
    time: match[2],
    fee: match[3],
    label: match[4] ? match[4].toUpperCase() : null
  };
}

async function processRegistration(event, chat, text) {
  const mentions = getMentions(event);
  const mention = mentions[0];

  let parsed, uid, name;

  if (text.startsWith("@") && mention) {
    const match = text.match(
      /(\d{1,2}(?:h|:\d{0,2}))\s+(\S+)(?:\s+([A-Za-z]))?$/i
    );

    if (!match) {
      await say(getChatId(event), "Sai cú pháp. Ví dụ: @Minh tien 22h 3k");
      return;
    }

    parsed = {
      time: match[1],
      fee: match[2],
      label: match[3] ? match[3].toUpperCase() : null
    };

    uid = mention.uid;
    name = mention.name || "Thành viên";
  } else {
    parsed = parseRegistration(text);
    uid = getSenderId(event);
    name = parsed?.name;
  }

  if (!parsed || !uid) {
    await say(getChatId(event), "Sai cú pháp đăng ký.\nVí dụ: .Minh tien 22h 3k");
    return;
  }

  const table = chooseTable(chat, parsed.time, parsed.fee, parsed.label);
  if (!table) {
    await say(getChatId(event), "Không tìm thấy bảng giờ và giá này.");
    return;
  }

  const slot = addRegistration(table, uid, name || parsed.name);
  if (!slot) {
    await say(getChatId(event), "Bảng này đã đầy slot rồi.");
    return;
  }

  saveDB();

  await say(getChatId(event),
    `Đăng ký thành công!\n${name || parsed.name}\n${displayTime(table.time)} ${table.fee}${table.label ? ` ${table.label}` : ""}\nSlot ${slot}`);

  await say(getChatId(event), renderTable(chat));
}

// ================= DELETE SLOT =================

function deleteSlot(chat, slotNumber, time, fee, label) {
  const table = chooseTable(chat, time, fee, label);
  if (!table) return { error: "Không tìm thấy bảng." };

  const index = Number(slotNumber) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= table.capacity) {
    return { error: "Số slot không hợp lệ." };
  }

  const player = table.slots[index];
  if (!player) return { error: "Slot này đang trống." };

  table.slots[index] = null;
  return { name: player.displayName };
}

// ================= REMINDER =================

const reminderTimers = {};

function stopReminder(chatId) {
  if (reminderTimers[chatId]) {
    clearInterval(reminderTimers[chatId]);
    delete reminderTimers[chatId];
  }
}

function startReminder(chatId) {
  stopReminder(chatId);
  const chat = getChat(chatId);
  if (!chat.reminderMinutes) return;

  reminderTimers[chatId] = setInterval(async () => {
    const current = getChat(chatId);
    const hasEmpty = current.tables.some(t => t.slots.some(s => !s));

    if (!hasEmpty) {
      stopReminder(chatId);
      return;
    }

    await say(chatId, renderTable(current));
  }, chat.reminderMinutes * 60 * 1000);
}

// ================= GEMINI AI =================

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function geminiRequest(parts) {
  if (!GEMINI_API_KEY) {
    throw new Error("Chưa cấu hình GEMINI_API_KEY trên Render.");
  }

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

  const payload = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          rows: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                team: { type: "STRING" },
                elims: { type: "STRING" },
                by: { type: "STRING" },
                pts: { type: "STRING" },
                rank: { type: "STRING" }
              },
              required: ["team", "elims", "by", "pts", "rank"]
            }
          },
          unclear: {
            type: "ARRAY",
            items: { type: "STRING" }
          },
          note: { type: "STRING" }
        },
        required: ["rows", "unclear", "note"]
      }
    }
  };

  let lastError;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await axios.post(url, payload, {
        headers: {
          "x-goog-api-key": GEMINI_API_KEY,
          "Content-Type": "application/json"
        },
        timeout: 120000,
        family: 4,
        transitional: { clarifyTimeoutError: true }
      });

      const candidate = response.data?.candidates?.[0];
      const output = candidate?.content?.parts?.map(p => p.text || "").join("");

      if (!output) throw new Error("Gemini không trả dữ liệu.");
      return JSON.parse(output);

    } catch (e) {
      lastError = e;
      const networkError = [
        "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN",
        "ECONNABORTED", "ENETUNREACH"
      ].includes(e.code);

      if (!networkError || attempt === 3) throw e;

      console.log(`GEMINI RETRY ${attempt}/3:`, e.code || e.message);
      await wait(attempt * 3000);
    }
  }

  throw lastError;
}

async function testGemini() {
  return geminiRequest([{
    text: "Trả về JSON đúng cấu trúc: rows là mảng rỗng, unclear là mảng rỗng, note là OK."
  }]);
}

async function downloadImage(url) {
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("URL ảnh không hợp lệ.");
  }

  const response = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 30000,
    maxContentLength: 15 * 1024 * 1024,
    family: 4,
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Accept": "image/*"
    }
  });

  const contentType = String(response.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("image/")) {
    throw new Error("Đường dẫn Zalo không trả về dữ liệu ảnh.");
  }

  const data = Buffer.from(response.data);
  if (!data.length || data.length > 15 * 1024 * 1024) {
    throw new Error("Ảnh rỗng hoặc vượt quá 15MB.");
  }

  return {
    data,
    mimeType: contentType.split(";")[0]
  };
}

async function readScoreImage(imageUrl, timeLabel) {
  const image = await downloadImage(imageUrl);

  return geminiRequest([
    {
      text:
`Bạn là hệ thống đọc bảng điểm Free Fire từ ảnh.

Đọc chính xác tất cả hàng dữ liệu trong bảng.
Giữ nguyên tên team, không tự sửa chính tả.
Đọc đúng các cột Team, Elims, By, PTS.
Rank là thứ hạng của team nếu ảnh có thể hiện.
Không tự tính lại điểm, không suy luận số bị mờ.
Nếu không đọc được trường nào, ghi "KHONG_RO" và ghi rõ trong unclear.
Không thêm team không có trong ảnh.
Thời gian bảng: ${timeLabel}

Chỉ trả về JSON theo cấu trúc được yêu cầu.`
    },
    {
      inlineData: {
        mimeType: image.mimeType,
        data: image.data.toString("base64")
      }
    }
  ]);
}

// ================= LEADERBOARD DESIGN =================

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeScoreRows(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error("Không tìm thấy hàng điểm nào trong ảnh.");
  }

  if (rows.length > 40) {
    throw new Error("Ảnh có quá nhiều hàng dữ liệu. Hãy gửi ảnh rõ hơn.");
  }

  return rows.map((row, index) => ({
    team: String(row.team || "KHONG_RO"),
    elims: String(row.elims ?? "KHONG_RO"),
    by: String(row.by ?? "KHONG_RO"),
    pts: String(row.pts ?? "KHONG_RO"),
    rank: String(row.rank || index + 1)
  }));
}

function getDesign() {
  return db.leaderboardDesign;
}

// Chỉ nhận mã màu hợp lệ, tránh chèn nội dung SVG lạ.
function validColor(color, fallback) {
  return /^#[0-9a-fA-F]{6}$/.test(String(color || "")) ? color : fallback;
}

function buildLeaderboardSvg(rows, timeLabel, games, mapImages) {
  const design = getDesign();
  const accent = validColor(design.accent, "#facc15");
  const background = validColor(design.background, "#09090b");
  const showMaps = design.showMaps !== false;
  const showLogo = design.showLogo !== false;
  const title = xmlEscape(design.title || "LEADERBOARD");

  const width = 1200;
  const rowHeight = 72;
  const tableTop = 330;
  const tableHeight = 100 + rows.length * rowHeight;
  const mapTop = tableTop + tableHeight + 40;
  const height = mapTop + (showMaps ? 440 : 90);

  let svg = `
  <svg xmlns="http://www.w3.org/2000/svg"
       xmlns:xlink="http://www.w3.org/1999/xlink"
       width="${width}" height="${height}"
       viewBox="0 0 ${width} ${height}">

  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${background}"/>
      <stop offset="100%" stop-color="#27272a"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fff1a8"/>
      <stop offset="45%" stop-color="${accent}"/>
      <stop offset="100%" stop-color="#a16207"/>
    </linearGradient>
    <linearGradient id="silver">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#64748b"/>
    </linearGradient>
    <linearGradient id="bronze">
      <stop offset="0%" stop-color="#fdba74"/>
      <stop offset="100%" stop-color="#9a3412"/>
    </linearGradient>
    <clipPath id="mapClip">
      <rect width="520" height="160" rx="15"/>
    </clipPath>
  </defs>

  <rect width="1200" height="${height}" fill="url(#bg)"/>
  <circle cx="1000" cy="100" r="180" fill="${accent}" opacity="0.08"/>
  <circle cx="150" cy="250" r="220" fill="${accent}" opacity="0.05"/>

  <rect x="24" y="24" width="1152" height="${height - 48}"
        rx="28" fill="none" stroke="#a1a1aa"
        stroke-opacity="0.35" stroke-width="2"/>

  <path d="M40 230 L1160 230" stroke="${accent}"
        stroke-width="2" opacity="0.5"/>

  <text x="600" y="85" text-anchor="middle"
        font-family="Arial" font-size="25"
        font-weight="bold" letter-spacing="8"
        fill="${accent}">FREE FIRE CUSTOM TOURNAMENT</text>

  <text x="600" y="155" text-anchor="middle"
        font-family="Arial" font-size="66"
        font-weight="bold" letter-spacing="3"
        fill="#ffffff">${title}</text>

  ${showLogo ? `
  <text x="600" y="205" text-anchor="middle"
        font-family="Arial" font-size="32"
        font-weight="bold" fill="url(#gold)">SUN BOT • CUSTOM HV</text>` : ""}

  <rect x="390" y="245" width="420" height="48"
        rx="24" fill="#27272a" stroke="${accent}" stroke-width="1.5"/>

  <text x="600" y="277" text-anchor="middle"
        font-family="Arial" font-size="22"
        font-weight="bold" fill="#ffffff">${xmlEscape(timeLabel)}</text>

  <rect x="45" y="${tableTop}" width="1110"
        height="${tableHeight}" rx="22"
        fill="#09090b" stroke="#52525b" stroke-width="2"/>

  <rect x="45" y="${tableTop}" width="1110" height="72"
        rx="20" fill="#27272a"/>

  <text x="105" y="${tableTop + 46}" text-anchor="middle"
        font-family="Arial" font-size="22"
        font-weight="bold" fill="${accent}">RANK</text>

  <text x="190" y="${tableTop + 46}"
        font-family="Arial" font-size="22"
        font-weight="bold" fill="#ffffff">TEAM NAME</text>

  <text x="760" y="${tableTop + 46}" text-anchor="middle"
        font-family="Arial" font-size="22"
        font-weight="bold" fill="#ffffff">ELIMS</text>

  <text x="920" y="${tableTop + 46}" text-anchor="middle"
        font-family="Arial" font-size="22"
        font-weight="bold" fill="#ffffff">BY</text>

  <text x="1070" y="${tableTop + 46}" text-anchor="middle"
        font-family="Arial" font-size="22"
        font-weight="bold" fill="${accent}">PTS</text>
  `;

  rows.forEach((row, i) => {
    const y = tableTop + 82 + i * rowHeight;

    const backgroundRow =
      i === 0 ? "#713f12" :
      i === 1 ? "#334155" :
      i === 2 ? "#7c2d12" :
      i % 2 === 0 ? "#18181b" : "#27272a";

    const rankColor =
      i === 0 ? "url(#gold)" :
      i === 1 ? "url(#silver)" :
      i === 2 ? "url(#bronze)" : "#d4d4d8";

    const medal = i === 0 ? "TOP 1" : i === 1 ? "TOP 2" : i === 2 ? "TOP 3" : "";

    svg += `
      <rect x="60" y="${y}" width="1080" height="64"
            rx="12" fill="${backgroundRow}"/>

      <text x="105" y="${y + 43}" text-anchor="middle"
            font-family="Arial" font-size="27"
            font-weight="bold" fill="${rankColor}">
        ${xmlEscape(row.rank)}
      </text>

      <text x="155" y="${y + 42}"
            font-family="Arial" font-size="17"
            font-weight="bold" fill="${rankColor}">
        ${medal}
      </text>

      <text x="225" y="${y + 42}"
            font-family="Arial" font-size="25"
            font-weight="bold" fill="#ffffff">
        ${xmlEscape(row.team)}
      </text>

      <text x="760" y="${y + 42}" text-anchor="middle"
            font-family="Arial" font-size="25"
            fill="#ffffff">${xmlEscape(row.elims)}</text>

      <text x="920" y="${y + 42}" text-anchor="middle"
            font-family="Arial" font-size="25"
            fill="#ffffff">${xmlEscape(row.by)}</text>

      <text x="1070" y="${y + 42}" text-anchor="middle"
            font-family="Arial" font-size="27"
            font-weight="bold" fill="${rankColor}">
        ${xmlEscape(row.pts)}
      </text>
    `;
  });

  if (showMaps) {
    svg += `
      <text x="600" y="${mapTop + 20}" text-anchor="middle"
            font-family="Arial" font-size="30"
            font-weight="bold" letter-spacing="3"
            fill="url(#gold)">OFFICIAL MAP POOL</text>
    `;

    for (let i = 0; i < 4; i++) {
      const col = i % 2;
      const r = Math.floor(i / 2);
      const x = 65 + col * 545;
      const y = mapTop + 45 + r * 180;
      const map = MAP_ASSETS[i];
      const image = mapImages[i];

      svg += `
        <g transform="translate(${x},${y})">
          <rect width="520" height="160" rx="15"
                fill="#18181b" stroke="#71717a" stroke-width="2"/>
      `;

      if (image) {
        svg += `
          <g clip-path="url(#mapClip)">
            <image x="0" y="0" width="520" height="160"
                   xlink:href="${image}"
                   preserveAspectRatio="xMidYMid slice"/>
            <rect width="520" height="160"
                  fill="#09090b" opacity="0.25"/>
          </g>
        `;
      } else {
        svg += `
          <rect width="520" height="160" rx="15" fill="#27272a"/>
          <text x="260" y="80" text-anchor="middle"
                font-family="Arial" font-size="19"
                fill="#a1a1aa">CHƯA CÓ ẢNH MAP</text>
        `;
      }

      svg += `
          <rect x="0" y="112" width="520" height="48"
                fill="#09090b" opacity="0.88"/>
          <text x="260" y="145" text-anchor="middle"
                font-family="Arial" font-size="24"
                font-weight="bold" fill="#ffffff">
            ${xmlEscape(map.name)}
          </text>
        </g>
      `;
    }
  }

  if (showLogo) {
    svg += `
      <text x="600" y="${height - 20}" text-anchor="middle"
            font-family="Arial" font-size="17"
            font-weight="bold" letter-spacing="4"
            fill="#a1a1aa">SUN BOT • CUSTOM HV</text>
    `;
  }

  svg += `</svg>`;
  return svg;
}

async function createLeaderboard(rows, timeLabel, games) {
  if (!WEBHOOK_URL) {
    throw new Error("Thiếu WEBHOOK_URL trên Render nên bot không thể gửi ảnh BXH.");
  }

  const mapImages = MAP_ASSETS.map(map => getMapDataUri(map));
  const svg = buildLeaderboardSvg(rows, timeLabel, games, mapImages);

  const png = new Resvg(svg, {
    fitTo: { mode: "width", value: 1200 }
  }).render().asPng();

  const fileName = `score_${Date.now()}.png`;
  const filePath = path.join(OUTPUT_DIR, fileName);

  fs.writeFileSync(filePath, png);
  return `${WEBHOOK_URL}/generated/${fileName}`;
}

function scoreHasUnclear(rows, unclear) {
  if (Array.isArray(unclear) && unclear.length) return true;

  return rows.some(row =>
    Object.values(row).some(value =>
      String(value).toUpperCase().includes("KHONG_RO")
    )
  );
}

async function processScoreImage(chatId, chat, imageUrl) {
  const waiting = chat.waitingScoreImage;
  if (!waiting) return;

  chat.waitingScoreImage = null;
  saveDB();

  await say(chatId, "SUN BOT đang đọc bảng điểm bằng AI. Chờ một chút nhé...");

  try {
    const result = await readScoreImage(imageUrl, waiting.timeLabel);
    const rows = safeScoreRows(result.rows);
    const unclear = Array.isArray(result.unclear) ? result.unclear : [];

    if (scoreHasUnclear(rows, unclear)) {
      const details = unclear.slice(0, 8).join("\n• ");

      const rowDetails = rows
        .filter(row => Object.values(row).some(v =>
          String(v).toUpperCase().includes("KHONG_RO")
        ))
        .map(row =>
          `${row.team}: Elims ${row.elims}, By ${row.by}, PTS ${row.pts}`
        ).join("\n");

      await say(chatId,
`AI đã đọc ảnh nhưng có dữ liệu chưa rõ.
Bot chưa tạo bảng để tránh sai điểm.

${details ? "Các vị trí chưa rõ:\n• " + details : ""}
${rowDetails ? "\nCác dòng cần kiểm tra:\n" + rowDetails : ""}

Bạn hãy gửi ảnh rõ hơn hoặc kiểm tra lại bảng điểm.`);
      return;
    }

    const image = await createLeaderboard(rows, waiting.timeLabel, db.games);

    await say(chatId, `Đã đọc được ${rows.length} team. Đang gửi bảng xếp hạng...`);
    await sendPhoto(chatId, image);

    const missingMaps = MAP_ASSETS.filter(map => !getMapFile(map.id));
    if (missingMaps.length) {
      await say(chatId,
        `Lưu ý: BXH đang có ${missingMaps.length} map chưa được tải ảnh lên.\nDùng .dsmap để xem map còn thiếu.`);
    }

  } catch (e) {
    console.error("SCORE AI ERROR:", e.response?.data || e.stack || e.message);

    const status = e.response?.status;
    let message = "Không đọc được ảnh bảng điểm.";

    if (!GEMINI_API_KEY) {
      message = "Chưa có GEMINI_API_KEY trên Render.";
    } else if (status === 400 || status === 401) {
      message = "Gemini báo lỗi yêu cầu hoặc API key. Kiểm tra lại key và model.";
    } else if (status === 403) {
      message = "Gemini từ chối quyền truy cập API key hoặc model.";
    } else if (status === 429) {
      message = "Gemini đang hết quota hoặc vượt giới hạn sử dụng.";
    } else if (status === 404) {
      message = "Không tìm thấy model Gemini. Kiểm tra GEMINI_MODEL.";
    } else {
      message = e.code ? `Lỗi kết nối ${e.code}: ${e.message}` : e.message;
    }

    await say(chatId, `Lỗi đọc bảng điểm: ${message}`);
  }
}

// ================= DESIGN COMMANDS =================

function applyDesignInstruction(instruction) {
  const d = db.leaderboardDesign;
  const raw = String(instruction || "").trim();
  const text = raw.toLowerCase();

  if (!raw) return "Mày chưa nhập yêu cầu chỉnh BXH.";

  d.instructions = raw;

  // Màu sắc
  if (text.includes("đỏ đen") || text.includes("do den")) {
    d.background = "#09090b";
    d.accent = "#ef4444";
  } else if (text.includes("xanh đen") || text.includes("xanh dương")) {
    d.background = "#071426";
    d.accent = "#38bdf8";
  } else if (text.includes("vàng đen") || text.includes("vang den")) {
    d.background = "#09090b";
    d.accent = "#facc15";
  } else if (text.includes("tím") || text.includes("tim")) {
    d.background = "#160b24";
    d.accent = "#c084fc";
  } else if (text.includes("xanh lá") || text.includes("xanh la")) {
    d.background = "#071b13";
    d.accent = "#22c55e";
  } else if (text.includes("hồng") || text.includes("hong") || text.includes("pink")) {
    d.background = "#240d1b";
    d.accent = "#f472b6";
  } else if (text.includes("trắng") || text.includes("trang")) {
    d.background = "#e5e7eb";
    d.accent = "#2563eb";
  }

  // Hiện / ẩn map
  if (text.includes("bỏ map") || text.includes("bo map") ||
      text.includes("ẩn map") || text.includes("an map")) {
    d.showMaps = false;
  }
  if (text.includes("thêm map") || text.includes("them map") ||
      text.includes("hiện map") || text.includes("hien map")) {
    d.showMaps = true;
  }

  // Hiện / ẩn logo
  if (text.includes("bỏ logo") || text.includes("bo logo") ||
      text.includes("ẩn logo") || text.includes("an logo")) {
    d.showLogo = false;
  }
  if (text.includes("thêm logo") || text.includes("them logo") ||
      text.includes("hiện logo") || text.includes("hien logo")) {
    d.showLogo = true;
  }

  // Đổi tiêu đề: .suabxh đổi tiêu đề TÊN
  const titleMatch = raw.match(/(?:đổi tiêu đề|doi tieu de)\s+(.+)/i);
  if (titleMatch) d.title = titleMatch[1].trim().slice(0, 40);

  saveDB();

  return `Đã lưu yêu cầu chỉnh BXH.

Yêu cầu: ${raw}

Màu nền: ${d.background}
Màu nhấn: ${d.accent}
Tiêu đề: ${d.title}
Hiện map: ${d.showMaps ? "Có" : "Không"}
Hiện logo: ${d.showLogo ? "Có" : "Không"}

Yêu cầu này sẽ áp dụng cho các BXH tiếp theo.`;
}

// ================= COMMANDS =================

async function handleCommand(event, chat, text, role) {
  const chatId = getChatId(event);
  const uid = getSenderId(event);
  const lower = text.toLowerCase();

  if (lower === ".myid" || lower === ".id") {
    await say(chatId, `ZALO ID: ${uid}\nQUYỀN: ${role}`);
    return true;
  }

  if (lower === ".testai") {
    if (!canManage(role)) {
      await say(chatId, "Bạn không có quyền dùng lệnh này.");
      return true;
    }

    await say(chatId, "Đang kiểm tra kết nối Gemini...");

    try {
      await testGemini();
      await say(chatId, `Kết nối Gemini thành công!\nModel: ${GEMINI_MODEL}`);
    } catch (e) {
      console.error("TEST AI:", e.response?.data || e.stack || e.message);
      await say(chatId,
        `Gemini chưa hoạt động.\nHTTP: ${e.response?.status || "Không rõ"}\nMã lỗi: ${e.code || "Không rõ"}\nLỗi: ${e.response?.data?.error?.message || e.message}`);
    }

    return true;
  }

  // Lưu ảnh map
  const saveMapMatch = text.match(/^\.luumap\s+([1-4])$/i);
  if (saveMapMatch) {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được lưu ảnh map.");
      return true;
    }

    const index = Number(saveMapMatch[1]);
    chat.waitingMapImage = index;
    saveDB();

    await say(chatId,
`Đang chờ ảnh ${MAP_ASSETS[index - 1].name}.

Gửi ảnh map vào tin nhắn tiếp theo.
Bot sẽ lưu ảnh này lâu dài và tự chèn vào BXH số ${index}.

Muốn hủy: .huyluumap`);
    return true;
  }

  if (lower === ".huyluumap") {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được dùng lệnh này.");
      return true;
    }

    chat.waitingMapImage = null;
    saveDB();
    await say(chatId, "Đã hủy chờ ảnh map.");
    return true;
  }

  if (lower === ".dsmap") {
    await say(chatId, "DANH SÁCH 4 MAP\n\n" + mapStatus());
    return true;
  }

  const deleteMapMatch = text.match(/^\.xoamap\s+([1-4])$/i);
  if (deleteMapMatch) {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được xóa ảnh map.");
      return true;
    }

    const index = Number(deleteMapMatch[1]);
    const deleted = deleteMapImage(index);
    await say(chatId, deleted
      ? `Đã xóa ảnh ${MAP_ASSETS[index - 1].name}.`
      : `Map ${MAP_ASSETS[index - 1].name} chưa có ảnh để xóa.`);
    return true;
  }

  // Chỉnh giao diện BXH
  if (lower.startsWith(".suabxh ")) {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được chỉnh giao diện BXH.");
      return true;
    }

    const instruction = text.slice(".suabxh".length).trim();
    await say(chatId, applyDesignInstruction(instruction));
    return true;
  }

  if (lower === ".suabxh") {
    const d = getDesign();
    await say(chatId,
`CẤU HÌNH BXH HIỆN TẠI

Màu nền: ${d.background}
Màu nhấn: ${d.accent}
Tiêu đề: ${d.title}
Hiện map: ${d.showMaps ? "Có" : "Không"}
Hiện logo: ${d.showLogo ? "Có" : "Không"}

Ví dụ chỉnh:
.suabxh đổi nền đỏ đen
.suabxh đổi nền tím
.suabxh bỏ logo
.suabxh bỏ map
.suabxh thêm map
.suabxh đổi tiêu đề CUSTOM HV`);
    return true;
  }

  if (lower === ".resetbxh" || lower === ".xoa_suabxh") {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được đặt lại BXH.");
      return true;
    }

    db.leaderboardDesign = {
      accent: "#facc15",
      background: "#09090b",
      title: "LEADERBOARD",
      showMaps: true,
      showLogo: true,
      instructions: ""
    };
    saveDB();
    await say(chatId, "Đã đặt lại giao diện BXH mặc định.");
    return true;
  }

  if (lower.startsWith(".bangdiem")) {
    if (!canManage(role)) {
      await say(chatId, "Bạn không có quyền dùng lệnh này.");
      return true;
    }

    const timeLabel = text.slice(".bangdiem".length).trim();

    if (!timeLabel) {
      await say(chatId, "Cú pháp: .bangdiem 22h 19/12/2026");
      return true;
    }

    if (!GEMINI_API_KEY) {
      await say(chatId, "Chưa cấu hình GEMINI_API_KEY trên Render.");
      return true;
    }

    chat.waitingScoreImage = {
      timeLabel,
      createdAt: Date.now(),
      uid
    };

    saveDB();

    await say(chatId,
`Đã mở chế độ tạo bảng điểm CUSTOM HV.

Thời gian: ${timeLabel}

Gửi ảnh bảng điểm vào tin nhắn tiếp theo.
Bot sẽ đọc Team, Elims, By, PTS và tạo ảnh xếp hạng.

Dùng .huybangdiem nếu muốn hủy.`);
    return true;
  }

  if (lower === ".huybangdiem") {
    if (!canManage(role)) {
      await say(chatId, "Bạn không có quyền dùng lệnh này.");
      return true;
    }

    chat.waitingScoreImage = null;
    saveDB();
    await say(chatId, "Đã hủy chế độ tạo bảng điểm.");
    return true;
  }

  if (
    text.startsWith(".") &&
    !/^\.(bang|slot|luumau|xoa|nhac|tatnhac|luuqr|xoaqr|themsgame|xoagame|help|menu|testai|bangdiem|huybangdiem|luumap|xoamap|dsmap|huyluumap|suabxh|resetbxh|xoa_suabxh)\b/i.test(text)
  ) {
    await processRegistration(event, chat, text);
    return true;
  }

  if (!canManage(role)) return false;

  if (lower === ".bang" || lower === ".slot") {
    await say(chatId, renderTable(chat));
    return true;
  }

  if (lower === ".help" || lower === ".menu") {
    await say(chatId,
`SUN BOT MENU

.luumau
Gửi mẫu bảng mới

.bang
Hiện bảng slot

.xoa 1 22h 3k
Xóa slot 1

.xoa 1 22h 3k B
Xóa slot bảng B

.nhac 5
Nhắc bảng mỗi 5 phút

.tatnhac
Tắt nhắc bảng

.themsgame Tên game
Thêm game

.xoagame 5
Xóa game số 5

.luuqr
Lưu QR (KEY VÀNG)

.xoaqr
Xóa QR (KEY VÀNG)

.testai
Kiểm tra Gemini

.bangdiem 22h 19/12/2026
Tạo bảng điểm từ ảnh

.huybangdiem
Hủy tạo bảng điểm

.luumap 1 đến .luumap 4
Lưu 4 ảnh map (KEY VÀNG)

.dsmap
Xem trạng thái ảnh map

.xoamap 1
Xóa ảnh map (KEY VÀNG)

.suabxh
Xem cấu hình BXH

.suabxh đổi nền đỏ đen
Chỉnh giao diện BXH

.resetbxh
Đặt lại giao diện mặc định

.myid
Xem ID và quyền`);
    return true;
  }

  if (lower === ".luumau") {
    chat.waitingTemplate = true;
    saveDB();

    await say(chatId,
`Gửi mẫu bảng ở tin nhắn tiếp theo.

Ví dụ:
20h | 2k | 12 | 14k 4k 2k
23h | 3k | 12 | 21k - 6k 3k

Mẫu mới sẽ thay thế toàn bộ bảng cũ.`);
    return true;
  }

  if (lower.startsWith(".xoa ")) {
    const m = text.match(/^\.xoa\s+(\d+)\s+(\S+)\s+(\S+)(?:\s+([A-Za-z]))?$/i);

    if (!m) {
      await say(chatId, "Cú pháp: .xoa 1 22h 3k B");
      return true;
    }

    const result = deleteSlot(chat, m[1], m[2], m[3], m[4]);

    if (result.error) {
      await say(chatId, result.error);
    } else {
      saveDB();
      await say(chatId, `Đã xóa slot ${m[1]}: ${result.name}`);
      await say(chatId, renderTable(chat));
    }

    return true;
  }

  if (lower.startsWith(".nhac ")) {
    const minutes = Number(text.split(/\s+/)[1]);

    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      await say(chatId, "Nhập số phút từ 1 đến 1440. Ví dụ: .nhac 5");
      return true;
    }

    chat.reminderMinutes = minutes;
    saveDB();
    startReminder(chatId);
    await say(chatId, `Đã bật nhắc bảng mỗi ${minutes} phút.`);
    return true;
  }

  if (lower === ".tatnhac") {
    stopReminder(chatId);
    chat.reminderMinutes = 0;
    saveDB();
    await say(chatId, "Đã tắt nhắc bảng.");
    return true;
  }

  if (lower === ".luuqr") {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được lưu QR.");
      return true;
    }

    chat.waitingQR = true;
    saveDB();
    await say(chatId, "Gửi ảnh QR ngay tin nhắn tiếp theo để bot lưu.");
    return true;
  }

  if (lower === ".xoaqr") {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được xóa QR.");
      return true;
    }

    chat.qr = null;
    saveDB();
    await say(chatId, "Đã xóa QR.");
    return true;
  }

  if (lower.startsWith(".themsgame ")) {
    const game = text.slice(".themsgame".length).trim();

    if (!game) {
      await say(chatId, "Ví dụ: .themsgame Đảo Rồng");
      return true;
    }

    db.games.push(game);
    saveDB();
    await say(chatId, `Đã thêm G${db.games.length} ${game}`);
    return true;
  }

  if (lower.startsWith(".xoagame ")) {
    const index = Number(text.split(/\s+/)[1]) - 1;

    if (!Number.isInteger(index) || index < 0 || index >= db.games.length) {
      await say(chatId, "Không tìm thấy game đó.");
      return true;
    }

    const removed = db.games.splice(index, 1)[0];
    saveDB();
    await say(chatId, `Đã xóa game: ${removed}`);
    return true;
  }

  return false;
}

// ================= EVENT HANDLER =================

async function handleEvent(event) {
  const chatId = getChatId(event);
  const uid = getSenderId(event);
  const text = getText(event);
  const role = getRole(uid);

  if (!chatId || !uid) return;

  const chat = getChat(chatId);
  const photo = getPhoto(event);

  // Đang chờ mẫu bảng
  if (chat.waitingTemplate && text) {
    const tables = parseTemplate(text);
    chat.waitingTemplate = false;

    if (!tables.length) {
      saveDB();
      await say(chatId,
        "Mẫu chưa đúng hoặc thiếu dữ liệu.\nVí dụ:\n20h | 2k | 12 | 14k 4k 2k");
      return;
    }

    chat.tables = tables;
    saveDB();

    await say(chatId, `Đã lưu ${tables.length} bảng mới. Bảng cũ đã được thay thế.`);
    await say(chatId, renderTable(chat));
    return;
  }

  // Đang chờ ảnh map
  if (chat.waitingMapImage && photo) {
    if (role !== "GOLD") {
      await say(chatId, "Chỉ KEY VÀNG mới được gửi ảnh map.");
      return;
    }

    const index = Number(chat.waitingMapImage);
    chat.waitingMapImage = null;
    saveDB();

    try {
      await saveMapImage(index, photo);
      await say(chatId,
        `Đã lưu ảnh ${MAP_ASSETS[index - 1].name} thành công!\n\n${mapStatus()}`);
    } catch (e) {
      console.error("SAVE MAP ERROR:", e.response?.data || e.message);
      await say(chatId, `Không lưu được ảnh map: ${e.message}\nHãy thử gửi lại ảnh.`);
    }
    return;
  }

  // Đang chờ ảnh bảng điểm
  if (chat.waitingScoreImage && photo) {
    if (!canManage(role)) {
      await say(chatId, "Chỉ quản lý được gửi ảnh bảng điểm.");
      return;
    }

    await processScoreImage(chatId, chat, photo);
    return;
  }

  // Đang chờ QR
  if (chat.waitingQR && photo) {
    if (role !== "GOLD") {
      chat.waitingQR = false;
      saveDB();
      return;
    }

    chat.qr = photo;
    chat.waitingQR = false;
    saveDB();

    await say(chatId, "Đã lưu QR thành công.");
    return;
  }

  // Lệnh
  const handled = await handleCommand(event, chat, text, role);
  if (handled) return;

  // Xin QR
  if (/\b(qr|mã qr|ma qr|xin qr|gửi qr|gui qr)\b/i.test(text)) {
    if (chat.qr) {
      await sendPhoto(chatId, chat.qr);
      await say(chatId, "Custom HV chuyển khoản + bill để có slot nhá ❤️");
    } else {
      await say(chatId, "Box chưa có QR.");
    }
    return;
  }

  if (text.startsWith("@") && getMentions(event).length) {
    await processRegistration(event, chat, text);
    return;
  }

  if (text.startsWith(".")) {
    await say(chatId, "Bạn chỉ được dùng .myid và đăng ký slot nha.");
    return;
  }

  if (text) {
    await say(chatId, renderAvailableSlots(chat));
    return;
  }
}

// ================= WEBHOOK =================

app.get("/", (req, res) => {
  res.send("SUN BOT IS RUNNING");
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(GEMINI_API_KEY),
    model: GEMINI_MODEL,
    maps: MAP_ASSETS.map(map => ({
      id: map.id,
      name: map.name,
      saved: Boolean(getMapFile(map.id))
    }))
  });
});

app.post("/webhook", async (req, res) => {
  try {
    const receivedSecret =
      req.headers["x-bot-secret"] ||
      req.headers["x-zalo-secret"] ||
      req.query.secret ||
      req.body.secret;

    if (SECRET && receivedSecret && String(receivedSecret) !== String(SECRET)) {
      return res.status(401).json({ ok: false, error: "Invalid secret" });
    }

    res.status(200).json({ ok: true });

    const body = req.body || {};
    const event = body.event || body.data || body;

    await handleEvent(event);

  } catch (e) {
    console.error("WEBHOOK ERROR:", e.response?.data || e.stack || e.message);
  }
});

// ================= WEBHOOK REGISTER =================

async function registerWebhook() {
  if (!WEBHOOK_URL) {
    console.log("CHUA CO WEBHOOK_URL");
    return;
  }

  try {
    const result = await api("setWebhook", {
      url: `${WEBHOOK_URL}/webhook`,
      secret_token: SECRET
    });

    console.log("WEBHOOK RESULT:", JSON.stringify(result));

  } catch (e) {
    console.error("WEBHOOK REGISTER:", e.response?.data || e.message);
  }
}

// ================= START =================

app.listen(PORT, async () => {
  console.log(`SUN BOT RUNNING ON PORT ${PORT}`);
  console.log("MAP STATUS:\n" + mapStatus());

  for (const [chatId, chat] of Object.entries(db.chats)) {
    if (chat.reminderMinutes) startReminder(chatId);
  }

  await registerWebhook();
});
