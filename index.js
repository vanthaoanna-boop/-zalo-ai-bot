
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
  console.error("SECRET phai dai tu 8 den 256 ky tu");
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
  db.chats[id] ||= { boards: {}, waitingQR: [] };
  return db.chats[id];
}

// ================= API =================

async function api(method, data) {
  const r = await axios.post(`${API}/${method}`, data, {
    timeout: 20000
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
    `${i + 1}. ${s ? s.name : "Trống"}`
  );

  return [
    "SUN CUSTOM FF",
    `Bảng: ${b.id} - ${b.name}`,
    `Giờ: ${b.time}`,
    `Lệ phí: ${b.fee}`,
    `Map: ${b.map}`,
    `Top 1: ${b.prizes[0]}`,
    `Top 2: ${b.prizes[1]}`,
    `Top 3: ${b.prizes[2]}`,
    `Trạng thái: ${b.open ? "ĐANG MỞ" : "ĐÃ ĐÓNG"}`,
    `Slot: ${count}/12`,
    "----------------",
    ...slots,
    "----------------",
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

  return "ĐÃ TẠO BẢNG!\nMặc định nhắc mỗi 10 phút.\n\n" +
    boardText(chat.boards[key]);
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

function getImageUrl(event) {
  const m = event.message || {};

  const candidates = [
    m.photo,
    m.photo_url,
    m.image,
    m.image_url,
    m.attachments?.[0]?.url,
    m.attachments?.[0]?.payload?.url
  ];

  for (const x of candidates) {
    if (typeof x === "string" && x.startsWith("https://")) return x;

    if (x && typeof x === "object") {
      const url = x.url || x.file_url;
      if (typeof url === "string" && url.startsWith("https://")) return url;
    }
  }

  return null;
}

async function saveQR(url) {
  const r = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 30000,
    maxContentLength: 10 * 1024 * 1024
  });

  const types = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
  };

  const type = String(r.headers["content-type"] || "").split(";")[0];
  const ext = types[type];

  if (!ext) throw new Error("Ảnh không đúng định dạng.");

  for (const f of fs.readdirSync(QR_DIR)) {
    fs.unlinkSync(path.join(QR_DIR, f));
  }

  const file = `sun-qr${ext}`;

  fs.writeFileSync(path.join(QR_DIR, file), r.data);

  db.qr = { file };
  saveDB();
}

async function sendQR(chatId) {
  if (!db.qr?.file) {
    return say(chatId, "Chưa có QR thanh toán.");
  }

  try {
    await api("sendPhoto", {
      chat_id: String(chatId),
      photo: `${WEBHOOK_URL}/qr/${encodeURIComponent(db.qr.file)}`,
      caption: "QR THANH TOÁN SUN"
    });
  } catch (e) {
    console.error("QR SEND ERROR:", e.response?.data || e.message);
    await say(chatId, "Gửi QR thất bại.");
  }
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

  const uidText = String(uid);
  const role = getRole(uidText);
  const chat = getChat(chatId);

  console.log("TIN NHAN:", {
    chatId,
    uid: uidText,
    role,
    text: text || "[KHONG PHAI TEXT]"
  });

  const imageUrl = getImageUrl(event);

  if (imageUrl && chat.waitingQR.includes(uidText)) {
    if (role !== "GOLD") return say(chatId, "Chỉ Key Vàng được lưu QR.");

    try {
      await saveQR(imageUrl);
      chat.waitingQR = chat.waitingQR.filter(x => x !== uidText);
      saveDB();
      return say(chatId, "Đã lưu QR thành công.");
    } catch (e) {
      console.error("QR SAVE ERROR:", e.message);
      return say(chatId, "Không lưu được QR. Kiểm tra ảnh gửi lên.");
    }
  }

  if (!text.startsWith(".")) return;

  const args = text.split(/\s+/);
  const command = args[0].toLowerCase();

  // LẤY UID - AI CŨNG DÙNG ĐƯỢC
  if (command === ".myid" || command === ".id") {
    return say(chatId, [
      "THÔNG TIN ZALO",
      `Tên: ${m.from?.display_name || "Không rõ"}`,
      `UID: ${uidText}`,
      `Quyền: ${role}`
    ].join("\n"));
  }

  if (command === ".ping") {
    return say(chatId, "SUN BOT ĐANG HOẠT ĐỘNG!");
  }

  if (command === ".quyen") {
    return say(chatId, `UID: ${uidText}\nQuyền: ${role}`);
  }

  if (command === ".menu") {
    return say(chatId, [
      "SUN BOT - MENU",
      ".myid - Lấy UID",
      ".quyen - Xem quyền",
      ".ping - Kiểm tra bot",
      ".bang - Danh sách bảng",
      ".bang B01 - Xem bảng",
      ".taobang ID|Tên|Giờ|Lệ phí|Map|Top1|Top2|Top3",
      ".them B01 Tên UID",
      ".them B01 3 UID Tên",
      ".xoa B01 1",
      ".xoa B01 1-12",
      ".xoa B01 2,5,8",
      ".dong B01",
      ".mo B01",
      ".nhac B01 5",
      ".nhac B01 30",
      ".nhac B01 xem",
      ".tatnhac B01",
      ".qr",
      ".luuqr",
      ".xoaqr"
    ].join("\n"));
  }

  if (command === ".qr") return sendQR(chatId);

  if (command === ".luuqr") {
    if (role !== "GOLD") return say(chatId, "Chỉ Key Vàng được lưu QR.");

    if (!chat.waitingQR.includes(uidText)) {
      chat.waitingQR.push(uidText);
    }

    saveDB();
    return say(chatId, "Hãy gửi ảnh QR ngay sau tin nhắn này.");
  }

  if (command === ".xoaqr") {
    if (role !== "GOLD") return say(chatId, "Chỉ Key Vàng được xoá QR.");

    if (db.qr?.file) {
      const file = path.join(QR_DIR, db.qr.file);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }

    db.qr = null;
    saveDB();
    return say(chatId, "Đã xoá QR.");
  }

  if (command === ".bang") {
    if (args[1]) {
      const b = findBoard(chat, args[1]);
      return say(chatId, b ? boardText(b) : "Không tìm thấy bảng.");
    }

    const ids = Object.keys(chat.boards);

    if (!ids.length) return say(chatId, "Chưa có bảng.");

    return say(chatId, ids.map(id => {
      const b = chat.boards[id];
      return `${id} - ${b.name} (${b.slots.filter(Boolean).length}/12)`;
    }).join("\n"));
  }

  if (!canManage(role)) {
    return say(chatId, "Bạn không có quyền quản lý bảng.");
  }

  if (command === ".taobang") {
    const parts = text.slice(args[0].length).trim()
      .split("|").map(x => x.trim());

    return say(chatId, createBoard(chat, parts));
  }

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

    return say(chatId, `Đã thêm ${name} vào slot ${index + 1}.\n\n${boardText(b)}`);
  }

  if (command === ".xoa") {
    const b = findBoard(chat, args[1]);
    if (!b) return say(chatId, "Không tìm thấy bảng.");
    if (!args[2]) return say(chatId, "Ví dụ: .xoa B01 1-12");

    return say(chatId, deleteSlots(b, args[2]));
  }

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

// ================= REMINDER =================

let reminderBusy = false;

setInterval(async () => {
  if (reminderBusy) return;
  reminderBusy = true;

  try {
    const now = Date.now();

    for (const [chatId, chat] of Object.entries(db.chats)) {
      for (const b of Object.values(chat.boards || {})) {
        if (!b.open || !b.reminderEnabled) continue;

        if (!Array.isArray(b.slots) || b.slots.every(Boolean)) continue;

        if (!b.nextReminderAt) {
          b.nextReminderAt = now + (b.reminderMinutes || 10) * 60000;
          saveDB();
          continue;
        }

        if (now >= b.nextReminderAt) {
          await say(chatId, "NHẮC ĐĂNG KÝ CUSTOM FF\n\n" + boardText(b));
          b.nextReminderAt = Date.now() + (b.reminderMinutes || 10) * 60000;
          saveDB();
        }
      }
    }
  } catch (e) {
    console.error("REMINDER ERROR:", e.message);
  } finally {
    reminderBusy = false;
  }
}, 15000);

// ================= WEBHOOK =================

app.get("/", (req, res) => res.send("SUN BOT RUNNING"));

app.get("/health", (req, res) => res.json({ ok: true }));

app.post("/webhook", (req, res) => {
  if (req.get("X-Bot-Api-Secret-Token") !== SECRET) {
    return res.sendStatus(401);
  }

  const event = req.body?.result || req.body;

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

app.listen(PORT, async () => {
  console.log("SUN BOT RUNNING PORT", PORT);
  console.log("GOLD UID COUNT:", GOLD.length);
  console.log("SILVER UID COUNT:", SILVER.length);
  await registerWebhook();
});
