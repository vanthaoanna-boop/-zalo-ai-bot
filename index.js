
const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json({ limit: "15mb" }));

// ================= CONFIG =================

const TOKEN = process.env.ZALO_BOT_TOKEN || process.env.BOT_TOKEN;
const SECRET = process.env.ZALO_SECRET || process.env.WEBHOOK_SECRET;
const WEBHOOK_URL = process.env.WEBHOOK_URL;
const PORT = process.env.PORT || 3000;
const GOLD_UIDS = (process.env.GOLD_UIDS || "").split(",").map(x => x.trim()).filter(Boolean);
const SILVER_UIDS = (process.env.SILVER_UIDS || "").split(",").map(x => x.trim()).filter(Boolean);

if (!TOKEN || !SECRET || !WEBHOOK_URL) {
  console.error("THIEU ZALO_BOT_TOKEN, ZALO_SECRET HOAC WEBHOOK_URL");
  process.exit(1);
}

const API = `https://bot-api.zaloplatforms.com/bot${TOKEN}`;

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_FILE = path.join(DATA_DIR, "database.json");
const QR_DIR = path.join(DATA_DIR, "qr");

fs.mkdirSync(QR_DIR, { recursive: true });

app.use("/qr", express.static(QR_DIR));

let db = {
  chats: {},
  qr: null
};

try {
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  }
} catch (e) {
  console.error("Loi doc database:", e.message);
}

if (!db.chats) db.chats = {};

function saveDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getChat(chatId) {
  if (!db.chats[chatId]) {
    db.chats[chatId] = {
      template: null,
      waitingTemplate: false,
      waitingQR: false,
      reminderEnabled: false,
      reminderMinutes: 5,
      lastReminder: 0
    };
    saveDB();
  }
  return db.chats[chatId];
}

// ================= ZALO API =================

async function api(method, data) {
  const r = await axios.post(`${API}/${method}`, data, {
    timeout: 20000
  });
  return r.data;
}

async function sendMessage(chatId, text) {
  try {
    return await api("sendMessage", {
      chat_id: chatId,
      text: String(text)
    });
  } catch (e) {
    console.error("SEND MESSAGE ERROR:", e.response?.data || e.message);
  }
}

async function sendPhoto(chatId, photo, caption = "") {
  try {
    return await api("sendPhoto", {
      chat_id: chatId,
      photo,
      caption
    });
  } catch (e) {
    console.error("SEND PHOTO ERROR:", e.response?.data || e.message);
    await sendMessage(chatId, caption + "\n" + photo);
  }
}

// ================= ROLE =================

function getRole(uid) {
  uid = String(uid || "");

  if (GOLD_UIDS.includes(uid)) return "GOLD";
  if (SILVER_UIDS.includes(uid)) return "SILVER";

  return "MEMBER";
}

function canManage(uid) {
  return ["GOLD", "SILVER"].includes(getRole(uid));
}

function isGold(uid) {
  return getRole(uid) === "GOLD";
}

// ================= TEMPLATE =================

// Mỗi dòng: GIỜ | PHÍ | SỐ SLOT
// Ví dụ:
// 22h | 2k | 3
// 22h | 3k | 3
// 23h | 2k | 4

function normalizeTime(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function normalizeFee(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function parseTemplate(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map(x => x.trim())
    .filter(Boolean);

  const rows = [];

  for (const line of lines) {
    const parts = line.split("|").map(x => x.trim());

    if (parts.length !== 3) continue;

    const time = normalizeTime(parts[0]);
    const fee = normalizeFee(parts[1]);
    const capacity = Number(parts[2]);

    if (!time || !fee || !Number.isInteger(capacity)) continue;
    if (capacity < 1 || capacity > 50) continue;

    rows.push({
      time,
      fee,
      capacity,
      slots: Array(capacity).fill(null)
    });
  }

  if (!rows.length) return null;

  return {
    rows,
    createdAt: Date.now()
  };
}

function renderTable(template) {
  if (!template || !template.rows?.length) {
    return "Chưa có mẫu bảng. Key Vàng/Bạc dùng .luumau để lưu mẫu.";
  }

  let output = "☀️ SUN CUSTOM FF\n";
  output += "━━━━━━━━━━━━━━\n";

  let number = 0;

  for (const row of template.rows) {
    const occupied = row.slots.filter(Boolean).length;
    const remaining = row.capacity - occupied;

    output += `\n⏰ ${row.time} | 💰 ${row.fee}\n`;
    output += `Còn ${remaining}/${row.capacity} slot\n`;

    row.slots.forEach((player, index) => {
      number++;

      output += `${number}. `;
      output += player ? player.name : "Trống";
      output += "\n";
    });
  }

  output += "\n━━━━━━━━━━━━━━";
  output += "\n☀️ SUN BOT";

  return output;
}

function findRow(template, time, fee) {
  const t = normalizeTime(time);
  const f = normalizeFee(fee);

  return template.rows.find(row =>
    row.time === t && row.fee === f
  );
}

// ================= REGISTER =================

function registerPlayer(chat, uid, name, time, fee) {
  const template = chat.template;

  if (!template) {
    return "Nhóm chưa có mẫu bảng. Quản lý hãy dùng .luumau.";
  }

  uid = String(uid);

  for (const row of template.rows) {
    if (row.slots.some(x => x && String(x.uid) === uid)) {
      return "Bạn đã có tên trong bảng rồi nhé.";
    }
  }

  const row = findRow(template, time, fee);

  if (!row) {
    return `Không tìm thấy mục ${time} - ${fee}.\nKiểm tra lại giờ và phí nhé.`;
  }

  const index = row.slots.findIndex(x => x === null);

  if (index === -1) {
    return `Mục ${time} - ${fee} đã FULL slot rồi.`;
  }

  row.slots[index] = {
    uid,
    name: String(name || "Người chơi").trim(),
    joinedAt: Date.now()
  };

  saveDB();

  return `☀️ ĐĂNG KÝ THÀNH CÔNG\nTên: ${name}\nGiờ: ${row.time}\nPhí: ${row.fee}\nSlot: ${index + 1}\n\n${renderTable(template)}`;
}

function deleteSlots(chat, ranges) {
  if (!chat.template) return "Chưa có mẫu bảng.";

  const indexes = [];

  for (const part of ranges.split(",")) {
    const p = part.trim();

    if (p.includes("-")) {
      const [a, b] = p.split("-").map(Number);

      if (!Number.isInteger(a) || !Number.isInteger(b)) continue;

      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
        indexes.push(i);
      }
    } else {
      const n = Number(p);
      if (Number.isInteger(n)) indexes.push(n);
    }
  }

  let count = 0;
  let number = 0;

  for (const row of chat.template.rows) {
    for (let i = 0; i < row.slots.length; i++) {
      number++;

      if (indexes.includes(number) && row.slots[i]) {
        row.slots[i] = null;
        count++;
      }
    }
  }

  saveDB();

  return `Đã xóa ${count} người chơi.\n\n${renderTable(chat.template)}`;
}

// ================= QR =================

function getImageUrl(message) {
  if (!message) return null;

  const candidates = [
    message.photo_url,
    message.image_url,
    message.photo,
    message.image,
    message.url,
    message.attachments?.[0]?.url,
    message.attachments?.[0]?.payload?.url
  ];

  for (const value of candidates) {
    if (typeof value === "string" && /^https?:\/\//i.test(value)) {
      return value;
    }
  }

  return null;
}

async function sendQR(chatId) {
  if (!db.qr) {
    return sendMessage(chatId, "Chưa có QR thanh toán. Liên hệ quản lý nhé.");
  }

  await sendPhoto(
    chatId,
    db.qr,
    "☀️ SUN CUSTOM FF\nChuyển khoản + gửi bill để có slot nhé!"
  );
}

// ================= MENU =================

function menu(uid) {
  const role = getRole(uid);

  let text = `☀️ SUN BOT - CUSTOM FF
━━━━━━━━━━━━━━
👤 Quyền: ${role}

📌 ĐĂNG KÝ
.Ten 22h 2k
Ví dụ: .Hoangvu 22h 2k

📋 BẢNG
.bang
.slot

🆔 TÀI KHOẢN
.myid
.id
.quyen
.ping

💳 THANH TOÁN
.qr`;

  if (canManage(uid)) {
    text += `

🛠 QUẢN LÝ MẪU BẢNG
.luumau
.xoamau
.xoa 1-3

⏰ NHẮC SLOT
.nhac 5
.batnhac
.tatnhac`;
  }

  if (isGold(uid)) {
    text += `

👑 KEY VÀNG
.luuqr
.xoaqr`;
  }

  return text;
}

// ================= AUTO REPLY =================

async function autoReply(chatId, uid, text, message) {
  const chat = getChat(chatId);
  const lower = text.toLowerCase().trim();

  // Lưu mẫu bảng
  if (chat.waitingTemplate && canManage(uid)) {
    const template = parseTemplate(text);

    if (!template) {
      return sendMessage(
        chatId,
        "Mẫu chưa đúng định dạng.\nHãy gửi mỗi dòng theo dạng:\n22h | 2k | 3\n22h | 3k | 3"
      );
    }

    chat.template = template;
    chat.waitingTemplate = false;
    chat.reminderEnabled = false;

    saveDB();

    return sendMessage(
      chatId,
      "☀️ ĐÃ LƯU MẪU BẢNG!\n\n" + renderTable(template)
    );
  }

  // Chờ lưu QR
  if (chat.waitingQR && isGold(uid)) {
    const imageUrl = getImageUrl(message);

    if (!imageUrl) {
      return sendMessage(
        chatId,
        "Không đọc được đường dẫn ảnh QR từ tin nhắn này. Hãy kiểm tra định dạng ảnh webhook Zalo."
      );
    }

    db.qr = imageUrl;
    chat.waitingQR = false;
    saveDB();

    return sendMessage(chatId, "Đã lưu đường dẫn QR.");
  }

  if (lower === ".ping") {
    return sendMessage(chatId, "☀️ SUN BOT đang hoạt động!");
  }

  if (lower === ".myid" || lower === ".id") {
    return sendMessage(chatId, `UID ZALO CỦA BẠN:\n${uid}`);
  }

  if (lower === ".quyen") {
    return sendMessage(chatId, `Quyền hiện tại: ${getRole(uid)}`);
  }

  if (lower === ".menu" || lower === "/menu") {
    return sendMessage(chatId, menu(uid));
  }

  if (lower === ".qr" || lower.includes("xin qr") ||
      lower.includes("lấy qr") || lower.includes("thanh toan") ||
      lower.includes("thanh toán")) {
    return sendQR(chatId);
  }

  if (lower === ".luuqr") {
    if (!isGold(uid)) return sendMessage(chatId, "Chỉ Key Vàng được lưu QR.");

    chat.waitingQR = true;
    saveDB();

    return sendMessage(chatId, "Gửi ảnh QR ngay sau tin nhắn này nhé.");
  }

  if (lower === ".xoaqr") {
    if (!isGold(uid)) return sendMessage(chatId, "Chỉ Key Vàng được xóa QR.");

    db.qr = null;
    saveDB();

    return sendMessage(chatId, "Đã xóa QR.");
  }

  if (lower === ".luumau") {
    if (!canManage(uid)) return sendMessage(chatId, "Bạn không có quyền lưu mẫu.");

    chat.waitingTemplate = true;
    saveDB();

    return sendMessage(
      chatId,
      "Gửi mẫu bảng dạng văn bản, mỗi dòng theo cấu trúc:\n\n22h | 2k | 3\n22h | 3k | 3\n23h | 2k | 4\n\nCột lần lượt là Giờ | Phí | Số slot."
    );
  }

  if (lower === ".xoamau") {
    if (!canManage(uid)) return sendMessage(chatId, "Bạn không có quyền.");

    chat.template = null;
    chat.waitingTemplate = false;
    chat.reminderEnabled = false;
    saveDB();

    return sendMessage(chatId, "Đã xóa mẫu bảng của nhóm.");
  }

  if (lower === ".bang" || lower === ".slot") {
    return sendMessage(chatId, renderTable(chat.template));
  }

  if (lower.startsWith(".xoa ")) {
    if (!canManage(uid)) return sendMessage(chatId, "Bạn không có quyền xóa slot.");

    const ranges = text.substring(5).trim();

    if (!ranges) return sendMessage(chatId, "Ví dụ: .xoa 1-3");

    return sendMessage(chatId, deleteSlots(chat, ranges));
  }

  if (lower.startsWith(".nhac ")) {
    if (!canManage(uid)) return sendMessage(chatId, "Bạn không có quyền.");

    const minutes = Number(text.substring(6).trim());

    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return sendMessage(chatId, "Nhập số phút từ 1 đến 1440. Ví dụ .nhac 5");
    }

    chat.reminderMinutes = minutes;
    saveDB();

    return sendMessage(chatId, `Đã đặt thời gian nhắc ${minutes} phút.`);
  }

  if (lower === ".batnhac") {
    if (!canManage(uid)) return sendMessage(chatId, "Bạn không có quyền.");

    if (!chat.template) return sendMessage(chatId, "Nhóm chưa có mẫu bảng.");

    chat.reminderEnabled = true;
    chat.lastReminder = 0;
    saveDB();

    return sendMessage(chatId, `Đã bật nhắc slot mỗi ${chat.reminderMinutes} phút.`);
  }

  if (lower === ".tatnhac") {
    if (!canManage(uid)) return sendMessage(chatId, "Bạn không có quyền.");

    chat.reminderEnabled = false;
    saveDB();

    return sendMessage(chatId, "Đã tắt nhắc slot.");
  }

  // Đăng ký: .Hoangvu 22h 2k hoặc @Hoangvu 22h 2k
  const match = text.trim().match(/^[.@]([^\s]+)\s+([^\s]+)\s+([^\s]+)$/);

  if (match) {
    const name = match[1].replace(/^@/, "");
    const time = match[2];
    const fee = match[3];

    const result = registerPlayer(chat, uid, name, time, fee);
    return sendMessage(chatId, result);
  }

  // Trả lời bảng khi người dùng hỏi slot
  if (
    lower.includes("còn slot") ||
    lower.includes("còn chỗ") ||
    lower.includes("bảng") ||
    lower.includes("đăng ký")
  ) {
    return sendMessage(chatId, renderTable(chat.template));
  }

  // Không tự động trả lời mọi tin nhắn để tránh spam nhóm.
}

// ================= REMINDER =================

setInterval(async () => {
  const now = Date.now();

  for (const [chatId, chat] of Object.entries(db.chats)) {
    if (!chat.reminderEnabled || !chat.template) continue;

    const interval = chat.reminderMinutes * 60 * 1000;

    if (now - (chat.lastReminder || 0) < interval) continue;

    const available = chat.template.rows.filter(row =>
      row.slots.some(slot => slot === null)
    );

    // Không còn slot trống thì không nhắc
    if (!available.length) continue;

    let message = "☀️ SUN BOT - SLOT CÒN TRỐNG\n━━━━━━━━━━━━━━\n";

    for (const row of available) {
      const count = row.slots.filter(x => x === null).length;

      message += `⏰ ${row.time} | ${row.fee}: còn ${count}/${row.capacity} slot\n`;
    }

    message += "\nAi đăng ký thì nhập: .Ten 22h 2k";

    await sendMessage(chatId, message);

    chat.lastReminder = now;
    saveDB();
  }
}, 15000);

// ================= WEBHOOK =================

async function handleEvent(event) {
  const m = event.message || event;

  const chatId = m.chat?.id || m.chat_id;
  const uid = m.from?.id || m.sender?.id || m.user_id;
  const text = m.text || m.caption || "";

  if (!chatId || !uid) {
    console.log("Khong tim thay chatId/uid:", JSON.stringify(event).slice(0, 1500));
    return;
  }

  await autoReply(String(chatId), String(uid), String(text), m);
}

app.post("/webhook", (req, res) => {
  const receivedSecret =
    req.headers["x-bot-api-secret-token"] ||
    req.headers["x-zalo-secret-token"];

  if (receivedSecret !== SECRET) {
    return res.status(401).send("Unauthorized");
  }

  res.status(200).send("OK");

  const event = req.body?.result || req.body;

  handleEvent(event).catch(err => {
    console.error("HANDLE EVENT ERROR:", err.response?.data || err.message);
  });
});

app.get("/", (req, res) => {
  res.send("SUN BOT CUSTOM FF RUNNING ☀️");
});

app.listen(PORT, () => {
  console.log("SUN BOT RUNNING PORT:", PORT);
  console.log("WEBHOOK:", `${WEBHOOK_URL.replace(/\/$/, "")}/webhook`);
});
