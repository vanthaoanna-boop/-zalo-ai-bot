
const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json({ limit: "15mb" }));

// ================= CONFIG =================

const TOKEN = process.env.ZALO_BOT_TOKEN || process.env.BOT_TOKEN;
const SECRET = process.env.ZALO_SECRET || process.env.WEBHOOK_SECRET;
const WEBHOOK_URL = (process.env.WEBHOOK_URL || "").replace(/\/+$/, "");
const PORT = process.env.PORT || 3000;

const GOLD_UIDS = (process.env.GOLD_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const SILVER_UIDS = (process.env.SILVER_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const API = `https://bot-api.zaloplatforms.com/bot${TOKEN}`;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, "database.json");

if (!TOKEN || !SECRET) {
  console.error("THIEU ZALO_BOT_TOKEN HOAC ZALO_SECRET");
}

// ================= DATABASE =================

function loadDB() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      return {
        chats: {},
        games: [
          "Đảo Quân Sự",
          "Đảo Thiên Đường",
          "Đảo Sa Mạc",
          "Đảo Thế Kỷ"
        ]
      };
    }

    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    data.chats ||= {};
    data.games ||= [
      "Đảo Quân Sự",
      "Đảo Thiên Đường",
      "Đảo Sa Mạc",
      "Đảo Thế Kỷ"
    ];
    return data;
  } catch (e) {
    console.error("LOI DOC DATABASE:", e.message);
    return { chats: {}, games: [] };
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
    qr: null,
    reminderMinutes: 0,
    reminderTimer: null
  };

  const c = db.chats[chatId];
  c.tables ||= [];
  return c;
}

// ================= ROLE =================

function getRole(uid) {
  if (!uid) return "MEMBER";
  if (GOLD_UIDS.includes(String(uid))) return "GOLD";
  if (SILVER_UIDS.includes(String(uid))) return "SILVER";
  return "MEMBER";
}

function canManage(role) {
  return role === "GOLD" || role === "SILVER";
}

// ================= ZALO API =================

async function api(method, data) {
  const res = await axios.post(`${API}/${method}`, data, {
    timeout: 20000
  });
  return res.data;
}

async function say(chatId, text) {
  if (!chatId || !text) return;
  try {
    return await api("sendMessage", {
      chat_id: chatId,
      text: String(text)
    });
  } catch (e) {
    console.error("SEND MESSAGE ERROR:", e.response?.data || e.message);
  }
}

async function sendPhoto(chatId, photo) {
  if (!chatId || !photo) return;
  try {
    return await api("sendPhoto", {
      chat_id: chatId,
      photo
    });
  } catch (e) {
    console.error("SEND PHOTO ERROR:", e.response?.data || e.message);
    await say(chatId, "Bot không gửi được ảnh QR. Có thể ảnh đã hết hạn.");
  }
}

// ================= HELPERS =================

function getText(event) {
  const m = event.message || event;
  return String(
    m.text ||
    m.content?.text ||
    event.text ||
    ""
  ).trim();
}

function getSenderId(event) {
  const m = event.message || event;
  return String(
    m.from?.id ||
    m.sender?.id ||
    m.sender_id ||
    event.from?.id ||
    event.sender?.id ||
    event.sender_id ||
    ""
  );
}

function getChatId(event) {
  const m = event.message || event;
  return String(
    m.chat?.id ||
    m.chat_id ||
    event.chat?.id ||
    event.chat_id ||
    m.from?.id ||
    event.from?.id ||
    ""
  );
}

function getMessage(event) {
  return event.message || event;
}

function getPhoto(event) {
  const m = getMessage(event);
  const photos = m.photo || m.photos || m.attachments || m.images || [];
  if (typeof photos === "string") return photos;

  if (Array.isArray(photos) && photos.length) {
    const p = photos[photos.length - 1];
    return p.url || p.file_url || p.src || p;
  }

  return (
    m.photo_url ||
    m.image_url ||
    m.attachment?.url ||
    m.content?.url ||
    null
  );
}

function getMentions(event) {
  const m = getMessage(event);
  const raw =
    m.mentions ||
    m.mention ||
    m.entities?.mentions ||
    m.metadata?.mentions ||
    event.mentions ||
    [];

  if (!Array.isArray(raw)) return [];

  return raw.map(x => ({
    uid: String(x.uid || x.user_id || x.id || x.mention_id || ""),
    name: String(x.name || x.display_name || x.username || "")
  })).filter(x => x.uid);
}

function normalizeTime(value) {
  let s = String(value || "").toLowerCase().replace(/\s/g, "");
  const m = s.match(/^(\d{1,2})(?:h|:)(\d{0,2})$/);
  if (!m) return null;

  const h = Number(m[1]);
  const min = Number(m[2] || 0);

  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}h${String(min).padStart(2, "0")}`;
}

function timeIcon(time) {
  const h = Number(time.slice(0, 2));
  const icons = {
    0: "🕛", 1: "🕐", 2: "🕑", 3: "🕒",
    4: "🕓", 5: "🕔", 6: "🕕", 7: "🕖",
    8: "🕗", 9: "🕘", 10: "🕙", 11: "🕚",
    12: "🕛", 13: "🕐", 14: "🕑", 15: "🕒",
    16: "🕓", 17: "🕔", 18: "🕕", 19: "🕖",
    20: "🕗", 21: "🕘", 22: "🕙", 23: "🕚"
  };
  return icons[h] || "🕗";
}

const NUMBER_EMOJI = [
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
  return String(text || "")
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 3);
}

function makeTable(time, fee, capacity, prizes) {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    time,
    fee,
    capacity,
    prizes,
    slots: Array.from({ length: capacity }, () => null),
    label: ""
  };
}

// ================= TEMPLATE =================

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
        capacity < 1 || capacity > 50 || prizes.length !== 3) {
      continue;
    }

    tables.push(makeTable(time, fee, capacity, prizes));
  }

  // Trùng giờ + giá thì đánh A, B, C...
  const groups = {};

  for (const table of tables) {
    const key = `${table.time}|${table.fee}`;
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

// ================= RENDER TABLE =================

function renderTable(chat) {
  if (!chat.tables.length) return "Chưa có bảng nào. Quản lý dùng .luumau để tạo bảng.";

  const lines = ["CusTom HV", ""];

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
    const label = table.label ? ` (${table.label})` : "";
    lines.push(`${table.time} ${timeIcon(table.time)} ${table.fee}${label}`);

    for (let i = 0; i < table.capacity; i++) {
      const player = table.slots[i];
      const number = NUMBER_EMOJI[i] || `${i + 1}.`;

      if (!player) {
        lines.push(number);
      } else {
        lines.push(`${number} ${player.displayName}`);
      }
    }

    lines.push("", "━━━━━━━━━━━━━━━━━━");
  }

  lines.push("");

  db.games.forEach((game, i) => {
    lines.push(`G${i + 1} ${game}`);
  });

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

  if (label) {
    return tables.find(t => t.label === label.toUpperCase()) || null;
  }

  return tables.find(t => t.slots.some(s => !s)) || tables[0];
}

// ================= REGISTER =================

function addRegistration(table, uid, displayName) {
  const index = table.slots.findIndex(s => !s);
  if (index < 0) return null;

  const sameUserCount = table.slots.filter(
    s => s && s.uid === String(uid)
  ).length;

  const number = sameUserCount + 1;

  table.slots[index] = {
    uid: String(uid),
    displayName: number > 1
      ? `${displayName} ${number}`
      : displayName
  };

  return index + 1;
}

function parseRegistration(text) {
  // .Tên người chơi 22h 3k [A]
  const clean = text.replace(/^\./, "").trim();
  const match = clean.match(/^(.+?)\s+(\d{1,2}(?:h|:\d{0,2}))\s+(\S+)(?:\s+([A-Za-z]))?$/i);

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

  let parsed;
  let uid;
  let name;

  if (text.startsWith("@") && mention) {
    const clean = text.replace(/^@\S+\s*/, "").trim();
    parsed = parseRegistration(`.${clean}`);
    uid = mention.uid;
    name = mention.name || "Thành viên";
  } else {
    parsed = parseRegistration(text);
    uid = getSenderId(event);
    name = parsed?.name;
  }

  if (!parsed || !uid) {
    await say(getChatId(event),
      "Sai cú pháp đăng ký.\nVí dụ: .Minh tien 22h 3k\nHoặc tag: @Minh tien 22h 3k");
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
    `Đăng ký thành công!\n${name || parsed.name}\n${table.time} ${table.fee}${table.label ? ` (${table.label})` : ""}\nSlot ${slot}`);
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
  return { name: player.displayName, table };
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

  // Thành viên đăng ký bằng dấu chấm
  if (text.startsWith(".") &&
      !/^\.(bang|slot|luumau|xoa|nhac|tatnhac|luuqr|xoaqr|themg|xoagame|help|menu)\b/i.test(text)) {
    await processRegistration(event, chat, text);
    return true;
  }

  if (!canManage(role)) {
    return false;
  }

  if (lower === ".bang" || lower === ".slot") {
    await say(chatId, renderTable(chat));
    return true;
  }

  if (lower === ".help" || lower === ".menu") {
    await say(chatId,
`SUN BOT MENU

.luumau
Gửi tiếp mẫu bảng để lưu

.bang
Hiện bảng slot

.xoa 1 22h 3k
Xóa slot 1

.xoa 1 22h 3k B
Xóa slot 1 bảng B

.nhac 5
Nhắc bảng mỗi 5 phút

.tatnhac
Tắt nhắc bảng

.themsgame Tên game
Thêm game

.xoagame 5
Xóa game số 5

.luuqr
Gửi lệnh rồi gửi ảnh QR

.xoaqr
Xóa QR đã lưu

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
23h | 3k | 12 | 21k - 6k 3k`);
    return true;
  }

  if (lower.startsWith(".xoa ")) {
    const m = text.match(/^\.xoa\s+(\d+)\s+(\S+)\s+(\S+)(?:\s+([A-Za-z]))?$/i);
    if (!m) {
      await say(chatId, "Cú pháp: .xoa 1 22h 3k\nBảng B: .xoa 1 22h 3k B");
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
    const game = text.slice(11).trim();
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
    const c = getChat(chatId);
    const hasEmpty = c.tables.some(t => t.slots.some(s => !s));

    if (!hasEmpty) {
      stopReminder(chatId);
      return;
    }

    await say(chatId, renderTable(c));
  }, chat.reminderMinutes * 60 * 1000);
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

  // Chờ nhận mẫu bảng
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
    await say(chatId, `Đã lưu ${tables.length} bảng.`);
    await say(chatId, renderTable(chat));
    return;
  }

  // Chờ nhận QR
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

  // Có người yêu cầu QR
if (/\b(qr|mã qr|ma qr|xin qr|gửi qr|gui qr)\b/i.test(text)) {
  if (chat.qr) {
    await sendPhoto(chatId, chat.qr);
    await say(chatId, "Custom HV chuyển khoản + bill để có slot nhá ❤️");
  } else {
    await say(chatId, "Box chưa có QR.");
  }
  return;
}

  // Lệnh quản lý
  const handled = await handleCommand(event, chat, text, role);
  if (handled) return;

  // Tag đăng ký
  if (text.startsWith("@") && getMentions(event).length) {
    await processRegistration(event, chat, text);
    return;
  }

  // Member không được dùng lệnh quản lý
  if (text.startsWith(".")) {
    await say(chatId, "Bạn chỉ được dùng .myid và đăng ký slot nha 😆");
    return;
  }

  // Chat thường: trả lời vui
  if (/\b(hello|hi|chào|alo|ad ơi|bot ơi)\b/i.test(text)) {
    await say(chatId, "Có SUN BOT đây 😎 cần đăng ký slot thì tag tên + giờ + giá nha!");
    return;
  }

  if (/\b(còn slot|con slot|xin slot|đăng ký|dang ky)\b/i.test(text)) {
    await say(chatId, "Muốn đăng ký thì nhập: .Tên 22h 3k hoặc tag người chơi nha 😆");
    return;
  }

  if (text) {
    const replies = [
      "Ủa gì dạ 😆",
      "SUN BOT đang canh slot nha 🗿",
      "Nói gì nói rõ coi :))",
      "Có gì đăng ký slot đi bạn ơi 😎"
    ];
    await say(chatId, replies[Math.floor(Math.random() * replies.length)]);
  }
}

// ================= WEBHOOK =================

app.get("/", (req, res) => {
  res.send("SUN BOT IS RUNNING");
});

app.get("/health", (req, res) => {
  res.json({ ok: true });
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
    console.log("Chua co WEBHOOK_URL, bo qua dang ky webhook.");
    return;
  }

  try {
    const result = await api("setWebhook", {
      url: `${WEBHOOK_URL}/webhook`,
      secret_token: SECRET
    });
    console.log("WEBHOOK RESULT:", JSON.stringify(result));
  } catch (e) {
    console.error("WEBHOOK REGISTER ERROR:", e.response?.data || e.message);
  }
}

// ================= START =================

app.listen(PORT, async () => {
  console.log(`SUN BOT RUNNING ON PORT ${PORT}`);

  for (const [chatId, chat] of Object.entries(db.chats)) {
    if (chat.reminderMinutes) startReminder(chatId);
  }

  await registerWebhook();
});
