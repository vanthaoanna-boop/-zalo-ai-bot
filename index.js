
const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json({ limit: "15mb" }));

// =============== CONFIG ===============

const TOKEN = process.env.ZALO_BOT_TOKEN || process.env.BOT_TOKEN;
const SECRET = process.env.ZALO_SECRET || process.env.WEBHOOK_SECRET;
const WEBHOOK_URL = (process.env.WEBHOOK_URL || "").replace(/\/+$/, "");

const GOLD_UIDS = (process.env.GOLD_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const SILVER_UIDS = (process.env.SILVER_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_FILE = path.join(DATA_DIR, "database.json");

if (!TOKEN || !SECRET || !WEBHOOK_URL) {
  console.error("THIEU TOKEN, SECRET HOAC WEBHOOK_URL");
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });

const API = `https://bot-api.zaloplatforms.com/bot${TOKEN}`;

let db = { chats: {}, qr: null };

try {
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  }
} catch (e) {
  console.error("LOI DATABASE:", e.message);
}

db.chats ||= {};

function saveDB() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getRole(uid) {
  if (GOLD_UIDS.includes(String(uid))) return "GOLD";
  if (SILVER_UIDS.includes(String(uid))) return "SILVER";
  return "MEMBER";
}

function canManage(role) {
  return role === "GOLD" || role === "SILVER";
}

function getChat(id) {
  const key = String(id);

  db.chats[key] ||= {
    template: null,
    waitingTemplate: [],
    waitingQR: [],
    reminderMinutes: 0,
    nextReminder: 0
  };

  return db.chats[key];
}

// =============== ZALO API ===============

async function api(method, data) {
  const r = await axios.post(`${API}/${method}`, data, {
    timeout: 20000
  });

  if (r.data?.ok === false) {
    throw new Error(JSON.stringify(r.data));
  }

  return r.data;
}

async function say(chatId, text) {
  try {
    await api("sendMessage", {
      chat_id: String(chatId),
      text: String(text)
    });
  } catch (e) {
    console.error("SEND ERROR:", e.response?.data || e.message);
  }
}

async function sendPhoto(chatId, url, caption = "") {
  try {
    await api("sendPhoto", {
      chat_id: String(chatId),
      photo: url,
      caption
    });
  } catch (e) {
    console.error("PHOTO ERROR:", e.response?.data || e.message);
    await say(chatId, "Không gửi được QR. Hãy báo quản lý kiểm tra ảnh.");
  }
}

// =============== HELPERS ===============

function norm(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, "");
}

function cleanName(s) {
  return String(s || "")
    .replace(/\[@[^\]]+\]/g, "")
    .replace(/@\S+/g, x => x.replace(/^@/, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function getImageUrl(event) {
  const m = event.message || event;

  if (m.photo_url) return m.photo_url;
  if (m.image_url) return m.image_url;
  if (typeof m.photo === "string") return m.photo;
  if (typeof m.image === "string") return m.image;

  for (const a of (m.attachments || [])) {
    const url = a.url || a.payload?.url || a.photo_url;
    if (url) return url;
  }

  return null;
}

function isQRRequest(text) {
  const s = String(text || "").toLowerCase().trim();

  return s === "qr" ||
    s.includes("xin qr") ||
    s.includes("gửi qr") ||
    s.includes("mã thanh toán") ||
    s.includes("chuyển khoản") ||
    s.includes("thanh toán") ||
    s.includes("stk");
}

// Lấy thông tin người được tag.
// Hỗ trợ một số dạng mention thường gặp trong webhook.
function getMention(event) {
  const m = event.message || event;
  const lists = [
    m.mentions,
    m.mention,
    m.entities,
    m.metadata?.mentions,
    event.mentions
  ];

  const found = [];

  for (const list of lists) {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === "string") {
          found.push({ uid: item, name: "" });
        } else if (item) {
          const uid = item.uid || item.user_id ||
            item.id || item.target_id;

          if (uid) {
            found.push({
              uid: String(uid),
              name: item.name || item.display_name || ""
            });
          }
        }
      }
    } else if (list && typeof list === "object") {
      const uid = list.uid || list.user_id || list.id;
      if (uid) {
        found.push({
          uid: String(uid),
          name: list.name || list.display_name || ""
        });
      }
    }
  }

  // Dạng nội dung [@UID]
  const text = String(m.text || "");
  for (const match of text.matchAll(/\[@([^\]]+)\]/g)) {
    found.push({ uid: match[1], name: "" });
  }

  const unique = [...new Map(
    found.map(x => [x.uid, x])
  ).values()];

  return unique.length === 1 ? unique[0] : null;
}

// =============== TEMPLATE ===============

// Mỗi dòng: GIỜ | GIÁ | SỐ SLOT
// Ví dụ:
// 22h | 3k | 12
// 23h | 2k | 12

function parseTemplate(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map(x => x.trim())
    .filter(Boolean);

  if (!lines.length) throw new Error("Mẫu đang trống.");

  const rows = [];
  const used = new Set();

  for (const line of lines) {
    const p = line.split("|").map(x => x.trim());

    if (p.length !== 3) {
      throw new Error("Dùng mẫu: 22h | 3k | 12");
    }

    const [time, fee, capText] = p;
    const capacity = Number(capText);

    if (!time || !fee ||
        !Number.isInteger(capacity) ||
        capacity < 1 || capacity > 50) {
      throw new Error("Dòng không hợp lệ: " + line);
    }

    const key = norm(time) + "|" + norm(fee);

    if (used.has(key)) {
      throw new Error("Trùng giờ và giá: " + time + " " + fee);
    }

    used.add(key);

    rows.push({
      time,
      fee,
      capacity,
      slots: Array(capacity).fill(null)
    });
  }

  return { rows, createdAt: Date.now() };
}

function occupied(row) {
  return row.slots.filter(Boolean).length;
}

function freeSlots(row) {
  return row.capacity - occupied(row);
}

function findRow(template, time, fee) {
  if (!template) return null;

  return template.rows.find(row =>
    norm(row.time) === norm(time) &&
    norm(row.fee) === norm(fee)
  ) || null;
}

function renderTable(template) {
  if (!template || !template.rows?.length) {
    return "Chưa có bảng đăng ký.";
  }

  let out = "☀️ SUN BOT - BẢNG SLOT\n\n";

  for (const row of template.rows) {
    out += `⏰ ${row.time} | 💰 ${row.fee}\n`;
    out += `Còn ${freeSlots(row)}/${row.capacity} slot\n`;

    row.slots.forEach((player, i) => {
      out += player
        ? `${i + 1}. ${player.displayName}\n`
        : `${i + 1}. (Trống)\n`;
    });

    out += "\n";
  }

  return out.trim();
}

// =============== REGISTER ===============

function registerPlayer(chat, uid, name, time, fee) {
  if (!chat.template) {
    return { ok: false, message: "Chưa có bảng đăng ký." };
  }

  const row = findRow(chat.template, time, fee);

  if (!row) {
    return {
      ok: false,
      message: `Không tìm thấy bảng ${time} - ${fee}.`
    };
  }

  const index = row.slots.findIndex(x => !x);

  if (index < 0) {
    return {
      ok: false,
      message: `Bảng ${time} - ${fee} đã hết slot.`
    };
  }

  // Cho phép cùng UID đăng ký nhiều lần.
  const count = row.slots.filter(
    x => x && x.uid === String(uid)
  ).length;

  const displayName = count > 0
    ? `${name} ${count + 1}`
    : name;

  row.slots[index] = {
    uid: String(uid),
    name,
    displayName,
    registeredAt: Date.now()
  };

  saveDB();

  return {
    ok: true,
    slot: index + 1,
    displayName,
    time: row.time,
    fee: row.fee,
    free: freeSlots(row)
  };
}

// =============== DELETE ===============

function deleteSlot(chat, number, time, fee) {
  const row = findRow(chat.template, time, fee);

  if (!row) {
    return { ok: false, message: `Không tìm thấy bảng ${time} ${fee}.` };
  }

  const index = Number(number) - 1;

  if (!Number.isInteger(index) || index < 0 || index >= row.capacity) {
    return { ok: false, message: "Số slot không hợp lệ." };
  }

  const player = row.slots[index];

  if (!player) {
    return { ok: false, message: `Slot ${number} đang trống.` };
  }

  row.slots[index] = null;
  saveDB();

  return {
    ok: true,
    player,
    slot: number,
    time: row.time,
    fee: row.fee
  };
}

// =============== REGISTRATION MESSAGE ===============

// Cách 1: @Minh tien 22h 3k
// Cách 2: .Minh tien 22h 3k
//
// Cách 1 dùng UID người được tag.
// Cách 2 dùng UID người gửi tin.

function parseRegistration(text, event) {
  const value = String(text || "").trim();

  // Chỉ nhận giờ và giá ở 2 từ cuối.
  const match = value.match(/^(.+?)\s+(\S+)\s+(\S+)$/);

  if (!match) return null;

  const time = match[2];
  const fee = match[3];

  let name = cleanName(match[1]);
  let uid = null;

  const mention = getMention(event);

  if (mention) {
    uid = mention.uid;
    if (mention.name) name = cleanName(mention.name);
  }

  return { uid, name, time, fee, hasMention: !!mention };
}

async function processRegistration(chatId, uid, chat, text, event, tagged) {
  const value = tagged
    ? text.replace(/^@/, "")
    : text.replace(/^\./, "");

  const parsed = parseRegistration(value, event);

  if (!parsed || !parsed.name) {
    return say(chatId, "❌ Sai cú pháp đăng ký.");
  }

  const playerUID = tagged ? parsed.uid : String(uid);

  if (!playerUID) {
    return say(chatId,
      "❌ Không đọc được UID người được tag. Hãy chọn thành viên từ danh sách tag Zalo."
    );
  }

  const result = registerPlayer(
    chat,
    playerUID,
    parsed.name,
    parsed.time,
    parsed.fee
  );

  if (!result.ok) {
    return say(chatId, "❌ " + result.message);
  }

  return say(chatId,
    `✅ ĐĂNG KÝ THÀNH CÔNG\n\n` +
    `Slot: ${result.slot}\n` +
    `Tên: ${result.displayName}\n` +
    `Giờ: ${result.time}\n` +
    `Giá: ${result.fee}\n` +
    `Còn trống: ${result.free}`
  );
}

// =============== AUTO REPLY ===============

const funnyReplies = [
  "SUN BOT nghe đây 🗿",
  "Gọi gì đấy, đang canh slot nè :)))",
  "Alo alo, có chuyện gì?",
  "Bot vẫn đang trực chiến ☀️",
  "Nói nhanh nào, bot còn phải giữ slot.",
  "Ủa, cần SUN BOT giúp gì đây 🤣"
];

async function autoReply(chatId, chat, text) {
  const s = text.toLowerCase();

  if (s.includes("xin slot") ||
      s.includes("đăng ký") ||
      s.includes("đăng kí") ||
      s.includes("còn slot")) {
    if (!chat.template) {
      return say(chatId, "Chưa mở bảng đăng ký nha.");
    }

    return say(chatId,
      "Muốn đăng ký có 2 cách:\n\n" +
      "1. Tag: @Minh tien 22h 3k\n" +
      "2. Không tag: .Minh tien 22h 3k\n\n" +
      renderTable(chat.template)
    );
  }

  if (s === "hi" || s === "hello" ||
      s === "alo" || s === "ê bot") {
    return say(chatId, "SUN BOT đây ☀️ Có gì cần hỗ trợ?");
  }

  const reply = funnyReplies[
    Math.floor(Math.random() * funnyReplies.length)
  ];

  return say(chatId, reply);
}

// =============== COMMANDS ===============

async function handleCommand(event, chatId, uid, text) {
  const chat = getChat(chatId);
  const role = getRole(uid);
  const parts = text.trim().split(/\s+/);
  const cmd = parts[0].toLowerCase();

  if (cmd === ".myid" || cmd === ".id") {
    return say(chatId,
      `🆔 UID: ${uid}\n🔑 Quyền: ${role}`
    );
  }

  // Member không được dùng lệnh quản lý.
  if (role === "MEMBER") {
    return say(chatId, "Bạn chỉ được dùng .myid và đăng ký slot nha :))");
  }

  if (cmd === ".ping") {
    return say(chatId, "SUN BOT đang hoạt động ☀️");
  }

  if (cmd === ".menu") {
    return say(chatId,
      "☀️ SUN BOT MENU\n\n" +
      ".bang - Xem bảng\n" +
      ".luumau - Lưu mẫu\n" +
      ".xoamau - Xóa mẫu\n" +
      ".xoa 1 22h 3k - Xóa slot\n" +
      ".nhac 5 - Nhắc mỗi 5 phút\n" +
      ".tatnhac - Tắt nhắc\n" +
      ".luuqr - Lưu QR (Key Vàng)\n" +
      ".xoaqr - Xóa QR (Key Vàng)\n" +
      ".myid - Xem UID"
    );
  }

  if (cmd === ".bang" || cmd === ".slot") {
    return say(chatId, renderTable(chat.template));
  }

  if (cmd === ".luumau") {
    chat.waitingTemplate = [String(uid)];
    saveDB();

    return say(chatId,
      "📋 GỬI MẪU BẢNG TIẾP THEO:\n\n" +
      "22h | 3k | 12\n" +
      "23h | 2k | 12\n\n" +
      "Số cuối là số slot."
    );
  }

  if (cmd === ".xoamau") {
    chat.template = null;
    chat.waitingTemplate = [];
    chat.reminderMinutes = 0;
    chat.nextReminder = 0;
    saveDB();

    return say(chatId, "✅ Đã xóa mẫu bảng.");
  }

  if (cmd === ".xoa") {
    if (parts.length !== 4) {
      return say(chatId, "Dùng: .xoa 1 22h 3k");
    }

    const result = deleteSlot(
      chat,
      parts[1],
      parts[2],
      parts[3]
    );

    if (!result.ok) {
      return say(chatId, "❌ " + result.message);
    }

    return say(chatId,
      `✅ ĐÃ XÓA SLOT\n\n` +
      `Slot: ${result.slot}\n` +
      `Tên: ${result.player.displayName}\n` +
      `Giờ: ${result.time}\n` +
      `Giá: ${result.fee}`
    );
  }

  if (cmd === ".nhac") {
    const minutes = Number(parts[1]);

    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return say(chatId, "Dùng .nhac 5 (từ 1 đến 1440 phút).");
    }

    chat.reminderMinutes = minutes;
    chat.nextReminder = Date.now() + minutes * 60000;
    saveDB();

    return say(chatId, `✅ Đã bật nhắc mỗi ${minutes} phút.`);
  }

  if (cmd === ".tatnhac") {
    chat.reminderMinutes = 0;
    chat.nextReminder = 0;
    saveDB();

    return say(chatId, "✅ Đã tắt nhắc.");
  }

  if (cmd === ".luuqr") {
    if (role !== "GOLD") {
      return say(chatId, "❌ Chỉ Key Vàng được lưu QR.");
    }

    chat.waitingQR = [String(uid)];
    saveDB();

    return say(chatId, "📷 Gửi ảnh QR tiếp theo.");
  }

  if (cmd === ".xoaqr") {
    if (role !== "GOLD") {
      return say(chatId, "❌ Chỉ Key Vàng được xóa QR.");
    }

    db.qr = null;
    saveDB();

    return say(chatId, "✅ Đã xóa QR.");
  }

  return say(chatId, "Không tìm thấy lệnh. Gõ .menu");
}

// =============== MAIN EVENT ===============

async function handleEvent(raw) {
  const event = raw.result || raw;
  const m = event.message || event;

  const chatId = m.chat?.id || m.chat_id;
  const uid = m.from?.id || m.sender?.id ||
    event.sender?.id || m.user_id;

  const text = String(m.text || m.caption || "").trim();

  if (!chatId || !uid) {
    console.log("EVENT KHONG DU THONG TIN:", JSON.stringify(event));
    return;
  }

  const chat = getChat(chatId);
  const role = getRole(uid);
  const imageUrl = getImageUrl(event);

  console.log("INCOMING:", {
    chatId,
    uid,
    role,
    text,
    event: JSON.stringify(event).slice(0, 3000)
  });

  // Nhận ảnh QR.
  if (imageUrl && chat.waitingQR?.includes(String(uid))) {
    if (role !== "GOLD") return;

    db.qr = {
      url: imageUrl,
      savedAt: Date.now(),
      savedBy: String(uid)
    };

    chat.waitingQR = [];
    saveDB();

    return say(chatId, "✅ Đã lưu QR.");
  }

  if (!text) return;

  // Lưu mẫu bảng.
  if (chat.waitingTemplate?.includes(String(uid)) &&
      !text.startsWith(".")) {
    if (!canManage(role)) return;

    try {
      chat.template = parseTemplate(text);
      chat.waitingTemplate = [];
      saveDB();

      return say(chatId,
        "✅ ĐÃ LƯU MẪU BẢNG\n\n" +
        renderTable(chat.template)
      );
    } catch (e) {
      return say(chatId, "❌ " + e.message);
    }
  }

  // QR cho tất cả thành viên.
  if (isQRRequest(text)) {
    if (!db.qr) {
      return say(chatId, "Chưa có QR. Liên hệ quản lý nha.");
    }

    const url = typeof db.qr === "string" ? db.qr : db.qr.url;

    if (url) {
      return sendPhoto(chatId, url, "☀️ SUN BOT - QR THANH TOÁN");
    }
  }

  // Đăng ký bằng tag.
  if (chat.template && text.startsWith("@")) {
    const mention = getMention(event);

    if (mention) {
      return processRegistration(
        chatId, uid, chat, text, event, true
      );
    }
  }

  // Đăng ký không tag: .Minh tien 22h 3k
  const customRegistration = text.match(
    /^\.(.+?)\s+(\S+)\s+(\S+)$/
  );

  const reservedCommands = [
    ".myid", ".id", ".ping", ".menu",
    ".bang", ".slot", ".luumau", ".xoamau",
    ".xoa", ".nhac", ".tatnhac", ".luuqr", ".xoaqr"
  ];

  if (customRegistration &&
      !reservedCommands.includes(text.split(/\s+/)[0].toLowerCase())) {
    if (!chat.template) {
      return say(chatId, "Chưa có bảng đăng ký nha.");
    }

    return processRegistration(
      chatId, uid, chat, text, event, false
    );
  }

  // Lệnh quản lý và .myid.
  if (text.startsWith(".")) {
    return handleCommand(event, chatId, uid, text);
  }

  // Tin nhắn thường.
  return autoReply(chatId, chat, text);
}

// =============== REMINDER ===============

setInterval(async () => {
  const now = Date.now();

  for (const [chatId, chat] of Object.entries(db.chats)) {
    if (!chat.reminderMinutes || !chat.template) continue;
    if (now < Number(chat.nextReminder || 0)) continue;

    const available = chat.template.rows.some(
      row => freeSlots(row) > 0
    );

    if (!available) {
      chat.reminderMinutes = 0;
      chat.nextReminder = 0;
      saveDB();

      await say(chatId, "🔒 Tất cả slot đã đầy. Bot tự tắt nhắc.");
      continue;
    }

    await say(chatId,
      "⏰ NHẮC ĐĂNG KÝ SLOT\n\n" +
      renderTable(chat.template)
    );

    chat.nextReminder =
      now + chat.reminderMinutes * 60000;

    saveDB();
  }
}, 15000);

// =============== WEBHOOK ===============

app.get("/", (req, res) => {
  res.send("SUN BOT RUNNING ☀️");
});

app.post("/webhook", (req, res) => {
  const incomingSecret =
    req.headers["x-bot-api-secret-token"];

  if (incomingSecret !== SECRET) {
    return res.status(401).send("Unauthorized");
  }

  res.status(200).send("OK");

  handleEvent(req.body).catch(err => {
    console.error(
      "EVENT ERROR:",
      err.response?.data || err.stack || err.message
    );
  });
});

// =============== START ===============

async function registerWebhook() {
  try {
    const result = await api("setWebhook", {
      url: `${WEBHOOK_URL}/webhook`,
      secret_token: SECRET
    });

    console.log("WEBHOOK RESULT:", JSON.stringify(result));
  } catch (e) {
    console.error("WEBHOOK ERROR:", e.response?.data || e.message);
  }
}

const PORT = process.env.PORT || 3000;

app.listen(PORT, async () => {
  console.log("SUN BOT RUNNING:", PORT);
  await registerWebhook();
});
