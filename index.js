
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

const GOLD = (process.env.GOLD_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const SILVER = (process.env.SILVER_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_FILE = path.join(DATA_DIR, "database.json");
const QR_DIR = path.join(DATA_DIR, "qr");

if (!TOKEN || !SECRET || !WEBHOOK_URL) {
  console.error("THIEU TOKEN / SECRET / WEBHOOK_URL");
  process.exit(1);
}

if (SECRET.length < 8 || SECRET.length > 256) {
  console.error("SECRET PHAI DAI TU 8 DEN 256 KY TU");
  process.exit(1);
}

fs.mkdirSync(QR_DIR, { recursive: true });

app.use("/qr", express.static(QR_DIR));

const API = `https://bot-api.zaloplatforms.com/bot${TOKEN}`;

// ================= DATABASE =================

let db = { chats: {}, qr: null };

try {
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  }
} catch (e) {
  console.error("DATABASE ERROR:", e.message);
}

db.chats ||= {};

function saveDB() {
  const temp = DB_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DB_FILE);
}

function getChat(id) {
  db.chats[id] ||= {
    boards: {},
    waitingQR: [],
    waitingTemplate: [],
    template: null,
    autoReplyAt: {}
  };

  const c = db.chats[id];

  c.boards ||= {};
  c.waitingQR ||= [];
  c.waitingTemplate ||= [];
  c.autoReplyAt ||= {};

  return c;
}

// ================= API =================

async function api(method, data) {
  const r = await axios.post(`${API}/${method}`, data, {
    timeout: 25000
  });

  if (!r.data || r.data.ok !== true) {
    throw new Error(r.data?.description || JSON.stringify(r.data));
  }

  return r.data.result;
}

async function say(chatId, text) {
  try {
    await api("sendMessage", {
      chat_id: String(chatId),
      text: String(text).slice(0, 2000)
    });
  } catch (e) {
    console.error("SEND ERROR:", e.response?.data || e.message);
  }
}

// ================= ROLE =================

function getRole(uid) {
  uid = String(uid || "");

  if (GOLD.includes(uid)) return "GOLD";
  if (SILVER.includes(uid)) return "SILVER";

  return "MEMBER";
}

function canManage(role) {
  return role === "GOLD" || role === "SILVER";
}

// ================= BOARD =================

function boardText(b) {
  const count = b.slots.filter(Boolean).length;

  const slots = b.slots.map((s, i) =>
    `${i + 1}. ${s ? s.name + " | " + s.uid : "Trống"}`
  );

  return [
    "☀️ SUN CUSTOM FF",
    `Bảng: ${b.id} - ${b.name}`,
    `Giờ: ${b.time}`,
    `Lệ phí: ${b.fee}`,
    `Map: ${b.map}`,
    `🏆 Top 1: ${b.prizes[0]}`,
    `🥈 Top 2: ${b.prizes[1]}`,
    `🥉 Top 3: ${b.prizes[2]}`,
    `Trạng thái: ${b.open ? "ĐANG MỞ" : "ĐÃ ĐÓNG"}`,
    `Slot: ${count}/12`,
    "━━━━━━━━━━━━━━",
    ...slots,
    "━━━━━━━━━━━━━━",
    `Nhắc bảng: ${b.reminderEnabled ? b.reminderMinutes + " phút/lần" : "Tắt"}`
  ].join("\n");
}

function findBoard(chat, id) {
  return chat.boards[String(id || "").toUpperCase()];
}

function createBoard(chat, parts) {
  const [id, name, time, fee, map, p1, p2, p3] = parts;

  if (!id || !name || !time || !fee || !map || !p1 || !p2 || !p3) {
    return "Sai cú pháp:\n.taobang B01|Tên|Giờ|Lệ phí|Map|Top1|Top2|Top3";
  }

  const key = id.toUpperCase();

  if (chat.boards[key]) return "ID bảng đã tồn tại.";

  chat.boards[key] = {
    id: key,
    name,
    time,
    fee,
    map,
    prizes: [p1, p2, p3],
    slots: Array(12).fill(null),
    open: true,
    reminderEnabled: true,
    reminderMinutes: 10,
    nextReminderAt: Date.now() + 600000
  };

  saveDB();

  return "☀️ ĐÃ TẠO BẢNG!\n\n" + boardText(chat.boards[key]);
}

// ================= DELETE SLOT =================

function parseSlots(input) {
  const result = new Set();

  for (const p of input.split(",")) {
    if (/^\d+-\d+$/.test(p)) {
      const [a, b] = p.split("-").map(Number);

      if (a < 1 || b > 12 || a > b) return null;

      for (let i = a; i <= b; i++) result.add(i);
    } else if (/^\d+$/.test(p)) {
      const n = Number(p);

      if (n < 1 || n > 12) return null;

      result.add(n);
    } else {
      return null;
    }
  }

  return [...result].sort((a, b) => a - b);
}

function deleteSlots(board, input) {
  const selected = parseSlots(input);

  if (!selected) {
    return "Slot không hợp lệ.\nVí dụ: .xoa B01 1-12";
  }

  const removed = [];

  for (const n of selected) {
    const old = board.slots[n - 1];

    if (old) {
      removed.push(`${n}. ${old.name}`);
      board.slots[n - 1] = null;
    }
  }

  saveDB();

  return removed.length
    ? `Đã xoá:\n${removed.join("\n")}\n\n${boardText(board)}`
    : "Các slot đã chọn đang trống.";
}

// ================= QR =================

// Không tải ảnh QR từ máy chủ Zalo về Render.
// Chỉ lưu URL ảnh nhận được từ webhook.

function getImageUrl(event) {
  const m = event?.message || {};

  const candidates = [
    m.photo_url,
    m.photo,
    m.image_url,
    m.image,
    m.attachments?.[0]?.url,
    m.attachments?.[0]?.payload?.url
  ];

  for (const x of candidates) {
    if (typeof x === "string" && /^https:\/\//i.test(x)) {
      return x;
    }

    if (x && typeof x === "object") {
      const url = x.url || x.file_url || x.photo_url;

      if (typeof url === "string" && /^https:\/\//i.test(url)) {
        return url;
      }
    }
  }

  return null;
}

async function saveQR(url) {
  if (!url || !/^https:\/\//i.test(url)) {
    throw new Error("Khong co photo_url HTTPS hop le.");
  }

  db.qr = {
    url,
    savedAt: Date.now()
  };

  saveDB();

  console.log("QR URL SAVED SUCCESSFULLY");
}

async function sendQR(chatId) {
  if (!db.qr?.url && !db.qr?.file) {
    return say(chatId, "Chưa có QR thanh toán.");
  }

  try {
    let photo;

    if (db.qr.url) {
      photo = db.qr.url;
    } else {
      photo = `${WEBHOOK_URL}/qr/${encodeURIComponent(db.qr.file)}`;
    }

    await api("sendPhoto", {
      chat_id: String(chatId),
      photo,
      caption: "☀️ Custom HV chuyển khoản + bill để có slot nhá "
    });
  } catch (e) {
    console.error("QR SEND ERROR:", e.response?.data || e.message);
    await say(chatId, "Gửi QR thất bại. Có thể link ảnh đã hết hạn.");
  }
}

// ================= TEMPLATE MESSAGE =================

function setTemplate(chat, text) {
  chat.template = {
    text,
    enabled: false,
    minutes: 5,
    nextAt: null
  };

  saveDB();
}

function parseMinutes(input) {
  const match = String(input || "").match(/^(\d+)\s*(p|ph|phút|m|min)?$/i);

  if (!match) return null;

  const n = Number(match[1]);

  if (!Number.isInteger(n) || n < 1 || n > 1440) {
    return null;
  }

  return n;
}

// ================= AUTO REPLY MEMBER =================

function getBoardSummary(chat) {
  const boards = Object.values(chat.boards || {})
    .filter(b => b.open);

  if (!boards.length) {
    return "Hiện chưa có bảng Custom FF đang mở.";
  }

  return boards.map(b => {
    const used = b.slots.filter(Boolean).length;
    const empty = 12 - used;

    return [
      `Bảng ${b.id}: ${b.name}`,
      `Còn ${empty}/12 slot trống.`,
      `Giờ: ${b.time}`,
      `Lệ phí: ${b.fee}`
    ].join("\n");
  }).join("\n\n");
}

async function autoReply(chatId, chat, uid, text) {
  const lower = text.toLowerCase();

  if (/\b(qr|mã qr|mã thanh toán|chuyển khoản|stk)\b/i.test(lower)) {
    return sendQR(chatId);
  }

  const boards = Object.values(chat.boards || {})
    .filter(b => b.open);

  const hasBoard = boards.length > 0;

  if (
    /(còn slot|còn chỗ|còn team|bao nhiêu slot|hết slot|đăng ký|dang ky)/i.test(lower)
  ) {
    if (!hasBoard) {
      return say(chatId, "Hiện chưa có bảng Custom FF đang mở. Bạn chờ thông báo trận tiếp theo nhé!");
    }

    return say(chatId,
      "☀️ SUN BOT\n\n" +
      getBoardSummary(chat) +
      "\n\nBạn có muốn đăng ký tham gia không?"
    );
  }

  if (
    /(có|co|muốn|muon|đăng ký|dang ky|tham gia)/i.test(lower) &&
    hasBoard
  ) {
    return say(chatId,
      "🔥 Tuyệt vời!\n" +
      "Bạn gửi UID và tên trong game để quản lý hỗ trợ đăng ký nhé.\n\n" +
      getBoardSummary(chat)
    );
  }

  if (/(hello|hi|xin chào|xin chao|chào|alo|ê bot|bot ơi|sun)/i.test(lower)) {
    return say(chatId,
      "☀️ SUN BOT xin chào!\n\n" +
      (hasBoard
        ? getBoardSummary(chat) + "\n\nBạn có muốn đăng ký không?"
        : "Hiện chưa có bảng đang mở. Bạn chờ thông báo nhé!")
    );
  }

  // Tránh bot spam một người liên tục.
  const last = Number(chat.autoReplyAt[uid] || 0);

  if (Date.now() - last < 30000) return;

  chat.autoReplyAt[uid] = Date.now();
  saveDB();

  if (hasBoard) {
    return say(chatId,
      "🗿 SUN BOT đây!\n\n" +
      getBoardSummary(chat) +
      "\n\nBạn có muốn đăng ký Custom FF không?"
    );
  }

  return say(chatId,
    "☀️ SUN BOT đây! Bạn cần xem QR hay tham gia Custom FF không?"
  );
}

// ================= COMMAND =================

async function handleEvent(event) {
  const m = event?.message || {};

  const chatId = m.chat?.id;
  const uid = m.from?.id;
  const text = String(m.text || "").trim();

  if (!chatId || !uid) {
    console.log("EVENT KHONG CO CHAT ID HOAC UID:", JSON.stringify(event));
    return;
  }

  if (m.from?.is_bot) return;

  const uidText = String(uid);
  const role = getRole(uidText);
  const chat = getChat(chatId);

  console.log("TIN NHAN:", {
    event: event?.event_name,
    chatId,
    uid: uidText,
    role,
    messageType: m.message_type,
    hasPhotoUrl: !!m.photo_url,
    hasText: !!text
  });

  const imageUrl = getImageUrl(event);

  // Nhận QR
  if (imageUrl && chat.waitingQR.includes(uidText)) {
    if (role !== "GOLD") {
      return say(chatId, "Chỉ Key Vàng được lưu QR.");
    }

    try {
      await saveQR(imageUrl);

      chat.waitingQR = chat.waitingQR.filter(x => x !== uidText);
      saveDB();

      return say(chatId, "☀️ Đã lưu URL QR thành công!");
    } catch (e) {
      console.error("QR SAVE ERROR:", e.message);
      return say(chatId, "Không lưu được QR. Kiểm tra ảnh gửi lên.");
    }
  }

  // Nhận mẫu tin nhắn
  if (
    text &&
    !text.startsWith(".") &&
    chat.waitingTemplate.includes(uidText)
  ) {
    if (!canManage(role)) {
      return say(chatId, "Bạn không có quyền lưu mẫu.");
    }

    setTemplate(chat, text);

    chat.waitingTemplate =
      chat.waitingTemplate.filter(x => x !== uidText);

    saveDB();

    return say(chatId,
      "☀️ ĐÃ LƯU MẪU TIN NHẮN!\n\n" +
      text +
      "\n\nDùng .chaybang 5p để chạy tự động."
    );
  }

  // Thành viên không cần lệnh
  if (!text.startsWith(".")) {
    return autoReply(chatId, chat, uidText, text);
  }

  const args = text.split(/\s+/);
  const command = args[0].toLowerCase();

  // UID
  if (command === ".myid" || command === ".id") {
    return say(chatId, [
      "THÔNG TIN ZALO",
      `Tên: ${m.from?.display_name || "Không rõ"}`,
      `UID: ${uidText}`,
      `Quyền: ${role}`
    ].join("\n"));
  }

  if (command === ".ping") {
    return say(chatId, "☀️ SUN BOT ĐANG HOẠT ĐỘNG!");
  }

  if (command === ".quyen") {
    return say(chatId, `UID: ${uidText}\nQuyền: ${role}`);
  }

  // Menu
  if (command === ".menu") {
    return say(chatId, [
      "☀️ SUN BOT - MENU",
      "",
      "THÀNH VIÊN:",
      "Nhắn qr để nhận QR",
      "Nhắn bất kỳ để trò chuyện",
      "",
      "QUẢN LÝ KEY VÀNG / BẠC:",
      ".bang - Danh sách bảng",
      ".bang B01 - Xem bảng",
      ".taobang ID|Tên|Giờ|Lệ phí|Map|Top1|Top2|Top3",
      ".them B01 Tên UID",
      ".them B01 3 UID Tên",
      ".xoa B01 1-12",
      ".dong B01",
      ".mo B01",
      ".nhac B01 5",
      ".nhac B01 xem",
      ".tatnhac B01",
      "",
      "MẪU TIN NHẮN:",
      ".luumau",
      ".mau",
      ".chaybang 5p",
      ".chaybang xem",
      ".tatchaybang",
      ".xoamau",
      "",
      "KEY VÀNG:",
      ".luuqr",
      ".xoaqr",
      ".qr"
    ].join("\n"));
  }

  // QR - tất cả đều xem được
  if (command === ".qr") return sendQR(chatId);

  // Bảng - tất cả đều xem được
  if (command === ".bang") {
    if (args[1]) {
      const b = findBoard(chat, args[1]);
      return say(chatId, b ? boardText(b) : "Không tìm thấy bảng.");
    }

    const ids = Object.keys(chat.boards);

    if (!ids.length) return say(chatId, "Chưa có bảng.");

    return say(chatId, ids.map(id => {
      const b = chat.boards[id];
      const used = b.slots.filter(Boolean).length;

      return `${id} - ${b.name} (${12 - used}/12 slot trống)`;
    }).join("\n"));
  }

  // Các lệnh còn lại cần quyền quản lý
  if (!canManage(role)) {
    return say(chatId, "🗿 Bạn cứ nhắn tin để SUN BOT hỗ trợ nhé.");
  }

  // Chờ lưu QR - chỉ vàng
  if (command === ".luuqr") {
    if (role !== "GOLD") {
      return say(chatId, "Chỉ Key Vàng được lưu QR.");
    }

    if (!chat.waitingQR.includes(uidText)) {
      chat.waitingQR.push(uidText);
    }

    saveDB();

    return say(chatId, "Hãy gửi ảnh QR ngay sau tin nhắn này.");
  }

  if (command === ".xoaqr") {
    if (role !== "GOLD") {
      return say(chatId, "Chỉ Key Vàng được xoá QR.");
    }

    if (db.qr?.file) {
      const file = path.join(QR_DIR, db.qr.file);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }

    db.qr = null;
    saveDB();

    return say(chatId, "Đã xoá QR.");
  }

  // LƯU MẪU TIN NHẮN
  if (command === ".luumau") {
    chat.waitingTemplate.push(uidText);
    saveDB();

    return say(chatId,
      "Hãy gửi nội dung tin nhắn mẫu ngay sau tin nhắn này."
    );
  }

  if (command === ".mau") {
    if (!chat.template?.text) {
      return say(chatId, "Chưa có mẫu tin nhắn.");
    }

    return say(chatId, "☀️ MẪU ĐANG LƯU:\n\n" + chat.template.text);
  }

  if (command === ".xoamau") {
    chat.template = null;
    chat.waitingTemplate = [];
    saveDB();

    return say(chatId, "Đã xoá mẫu tin nhắn.");
  }

  if (command === ".chaybang") {
    if (!chat.template?.text) {
      return say(chatId, "Chưa có mẫu. Dùng .luumau trước.");
    }

    if (args[1] === "xem") {
      const t = chat.template;

      return say(chatId,
        `Chạy bảng: ${t.enabled ? "ĐANG BẬT" : "ĐANG TẮT"}\n` +
        `Chu kỳ: ${t.minutes} phút`
      );
    }

    const minutes = parseMinutes(args[1]);

    if (!minutes) {
      return say(chatId, "Ví dụ: .chaybang 5p");
    }

    chat.template.minutes = minutes;
    chat.template.enabled = true;
    chat.template.nextAt = Date.now() + minutes * 60000;

    saveDB();

    return say(chatId, `☀️ Đã bật chạy mẫu mỗi ${minutes} phút.`);
  }

  if (command === ".tatchaybang") {
    if (!chat.template) {
      return say(chatId, "Chưa có mẫu tin nhắn.");
    }

    chat.template.enabled = false;
    chat.template.nextAt = null;
    saveDB();

    return say(chatId, "Đã tắt chạy bảng tự động.");
  }

  // TẠO BẢNG
  if (command === ".taobang") {
    const parts = text.slice(args[0].length).trim()
      .split("|").map(x => x.trim());

    return say(chatId, createBoard(chat, parts));
  }

  // THÊM SLOT
  if (command === ".them") {
    const b = findBoard(chat, args[1]);

    if (!b) return say(chatId, "Không tìm thấy bảng.");
    if (!b.open) return say(chatId, "Bảng đã đóng.");

    let slot = null;
    let playerUid;
    let name;

    if (/^\d+$/.test(args[2] || "")) {
      slot = Number(args[2]);
      playerUid = args[3];
      name = args.slice(4).join(" ") || playerUid;
    } else {
      playerUid = args[args.length - 1];
      name = args.slice(2, -1).join(" ");
    }

    if (!playerUid) {
      return say(chatId, "Thiếu UID.\n.them B01 Tên UID");
    }

    let index;

    if (slot !== null) {
      if (slot < 1 || slot > 12) return say(chatId, "Slot từ 1 đến 12.");
      index = slot - 1;

      if (b.slots[index]) return say(chatId, "Slot đã có người.");
    } else {
      index = b.slots.findIndex(x => !x);

      if (index === -1) return say(chatId, "Bảng đã đủ 12/12.");
    }

    b.slots[index] = {
      uid: String(playerUid),
      name: name || String(playerUid)
    };

    saveDB();

    return say(chatId,
      `Đã thêm ${name} vào slot ${index + 1}.\n\n${boardText(b)}`
    );
  }

  // XOÁ SLOT
  if (command === ".xoa") {
    const b = findBoard(chat, args[1]);

    if (!b) return say(chatId, "Không tìm thấy bảng.");
    if (!args[2]) return say(chatId, "Ví dụ: .xoa B01 1-12");

    return say(chatId, deleteSlots(b, args[2]));
  }

  // ĐÓNG / MỞ
  if (command === ".dong" || command === ".mo") {
    const b = findBoard(chat, args[1]);

    if (!b) return say(chatId, "Không tìm thấy bảng.");

    if (command === ".dong") {
      b.open = false;
      saveDB();

      return say(chatId, `Đã đóng bảng ${b.id}.`);
    }

    if (b.slots.every(Boolean)) {
      return say(chatId, "Bảng đã đủ 12/12.");
    }

    b.open = true;
    saveDB();

    return say(chatId, `Đã mở bảng ${b.id}.`);
  }

  // NHẮC BẢNG
  if (command === ".nhac") {
    const b = findBoard(chat, args[1]);

    if (!b) return say(chatId, "Không tìm thấy bảng.");

    if (args[2] === "xem") {
      return say(chatId,
        `Nhắc: ${b.reminderEnabled ? "Bật" : "Tắt"}\n` +
        `Chu kỳ: ${b.reminderMinutes} phút`
      );
    }

    const n = Number(args[2]);

    if (!Number.isInteger(n) || n < 1 || n > 1440) {
      return say(chatId, "Nhập số phút từ 1 đến 1440.");
    }

    if (!b.open || b.slots.every(Boolean)) {
      return say(chatId, "Bảng đang đóng hoặc đã đủ slot.");
    }

    b.reminderMinutes = n;
    b.reminderEnabled = true;
    b.nextReminderAt = Date.now() + n * 60000;

    saveDB();

    return say(chatId, `Đã đặt nhắc mỗi ${n} phút.`);
  }

  if (command === ".tatnhac") {
    const b = findBoard(chat, args[1]);

    if (!b) return say(chatId, "Không tìm thấy bảng.");

    b.reminderEnabled = false;
    saveDB();

    return say(chatId, "Đã tắt nhắc.");
  }

  return say(chatId, "Lệnh không hợp lệ. Gõ .menu");
}

// ================= SCHEDULER =================

let schedulerBusy = false;

setInterval(async () => {
  if (schedulerBusy) return;

  schedulerBusy = true;

  try {
    const now = Date.now();

    for (const [chatId, chat] of Object.entries(db.chats)) {

      // Nhắc bảng đăng ký
      for (const b of Object.values(chat.boards || {})) {
        if (!b.open || !b.reminderEnabled) continue;
        if (!Array.isArray(b.slots) || b.slots.every(Boolean)) continue;

        if (!b.nextReminderAt) {
          b.nextReminderAt = now + (b.reminderMinutes || 10) * 60000;
          saveDB();
          continue;
        }

        if (now >= b.nextReminderAt) {
          await say(chatId,
            "☀️ NHẮC ĐĂNG KÝ CUSTOM FF\n\n" +
            boardText(b) +
            "\n\nBạn có muốn đăng ký không?"
          );

          b.nextReminderAt =
            Date.now() + (b.reminderMinutes || 10) * 60000;

          saveDB();
        }
      }

      // Chạy mẫu tin nhắn
      const t = chat.template;

      if (t?.enabled && t.text) {
        if (!t.nextAt) {
          t.nextAt = now + (t.minutes || 5) * 60000;
          saveDB();
          continue;
        }

        if (now >= t.nextAt) {
          await say(chatId, t.text);

          t.nextAt = Date.now() + (t.minutes || 5) * 60000;
          saveDB();
        }
      }
    }
  } catch (e) {
    console.error("SCHEDULER ERROR:", e.message);
  } finally {
    schedulerBusy = false;
  }
}, 15000);

// ================= WEBHOOK =================

app.get("/", (req, res) => {
  res.send("SUN BOT RUNNING");
});

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

app.post("/webhook", (req, res) => {
  if (req.get("X-Bot-Api-Secret-Token") !== SECRET) {
    return res.sendStatus(401);
  }

  const event = req.body?.result || req.body;

  // Debug ảnh: không in toàn bộ URL có thể chứa token.
  if (event?.event_name?.includes("image") || event?.message?.photo_url) {
    console.log("===== SUN BOT IMAGE DEBUG =====");
    console.log("EVENT:", event?.event_name);
    console.log("MESSAGE TYPE:", event?.message?.message_type);
    console.log("MESSAGE KEYS:", Object.keys(event?.message || {}));
    console.log("PHOTO URL EXISTS:", !!event?.message?.photo_url);
    console.log("================================");
  }

  res.sendStatus(200);

  Promise.resolve(handleEvent(event)).catch(e => {
    console.error("HANDLE ERROR:", e.stack || e.message);
  });
});

// ================= REGISTER WEBHOOK =================

async function registerWebhook() {
  try {
    const result = await api("setWebhook", {
      url: `${WEBHOOK_URL}/webhook`,
      secret_token: SECRET
    });

    console.log("WEBHOOK RESULT:", JSON.stringify(result));
  } catch (e) {
    console.error("SET WEBHOOK ERROR:", e.response?.data || e.message);
  }
}

// ================= START =================

app.listen(PORT, async () => {
  console.log("SUN BOT RUNNING PORT", PORT);
  console.log("GOLD UID COUNT:", GOLD.length);
  console.log("SILVER UID COUNT:", SILVER.length);
  console.log("DATA DIR:", DATA_DIR);

  await registerWebhook();
});
