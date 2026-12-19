
const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json({ limit: "15mb" }));

// ================= CẤU HÌNH =================

const TOKEN = process.env.ZALO_BOT_TOKEN || process.env.BOT_TOKEN;
const SECRET = process.env.ZALO_SECRET || process.env.WEBHOOK_SECRET;
const WEBHOOK_URL = (process.env.WEBHOOK_URL || "").replace(/\/$/, "");
const PORT = process.env.PORT || 3000;

const GOLD = (process.env.GOLD_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const SILVER = (process.env.SILVER_UIDS || "")
  .split(",").map(x => x.trim()).filter(Boolean);

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_FILE = path.join(DATA_DIR, "database.json");
const QR_FILE = path.join(DATA_DIR, "qr-image");

if (!TOKEN || !SECRET || !WEBHOOK_URL) {
  console.error("THIEU ZALO_BOT_TOKEN, ZALO_SECRET HOAC WEBHOOK_URL");
  process.exit(1);
}

if (SECRET.length < 8 || SECRET.length > 256) {
  console.error("ZALO_SECRET phai dai tu 8 den 256 ky tu");
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(QR_FILE, { recursive: true });

app.use("/qr", express.static(QR_FILE));

const API = `https://bot-api.zaloplatforms.com/bot${TOKEN}`;

// ================= DATABASE =================

let db = { chats: {}, qr: null };

try {
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  }
} catch (e) {
  console.error("Loi doc database:", e.message);
}

if (!db.chats) db.chats = {};

function saveDB() {
  const temp = DB_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DB_FILE);
}

function getChat(chatId) {
  if (!db.chats[chatId]) {
    db.chats[chatId] = { boards: {}, waitingQR: [] };
  }
  return db.chats[chatId];
}

// ================= ZALO API =================

async function api(method, data) {
  const response = await axios.post(`${API}/${method}`, data, {
    timeout: 20000
  });

  if (!response.data || response.data.ok !== true) {
    throw new Error(
      response.data?.description ||
      JSON.stringify(response.data)
    );
  }

  return response.data.result;
}

async function say(chatId, text) {
  if (!chatId) return;
  try {
    await api("sendMessage", {
      chat_id: String(chatId),
      text: String(text).slice(0, 2000)
    });
  } catch (e) {
    console.error("SEND MESSAGE ERROR:", e.response?.data || e.message);
  }
}

async function sendQR(chatId) {
  if (!db.qr || !db.qr.file) {
    return say(chatId, "Chua co QR thanh toan. Vui long lien he quan ly.");
  }

  const photoUrl = `${WEBHOOK_URL}/qr/${encodeURIComponent(db.qr.file)}`;

  try {
    await api("sendPhoto", {
      chat_id: String(chatId),
      photo: photoUrl,
      caption: "QR THANH TOAN SUN"
    });
  } catch (e) {
    console.error("SEND QR ERROR:", e.response?.data || e.message);
    await say(chatId, "Gui QR that bai. Quan ly kiem tra lai bot.");
  }
}

// ================= QUYỀN =================

function getRole(uid) {
  uid = String(uid || "");

  if (GOLD.includes(uid)) return "GOLD";
  if (SILVER.includes(uid)) return "SILVER";
  return "MEMBER";
}

function canManage(role) {
  return role === "GOLD" || role === "SILVER";
}

// ================= BẢNG CUSTOM =================

function boardText(board) {
  const slots = board.slots.map((s, i) => {
    return `${String(i + 1).padStart(2, "0")}. ${s ? s.name : "Trống"}`;
  });

  const count = board.slots.filter(Boolean).length;
  const status = !board.open ? "ĐÃ ĐÓNG" :
    count >= 12 ? "ĐÃ ĐỦ 12/12" : "ĐANG NHẬN SLOT";

  return [
    `SUN CUSTOM FF`,
    `Bảng: ${board.id} - ${board.name}`,
    `Giờ: ${board.time}`,
    `Lệ phí: ${board.fee}`,
    `Map: ${board.map}`,
    `Top 1: ${board.prizes[0]}`,
    `Top 2: ${board.prizes[1]}`,
    `Top 3: ${board.prizes[2]}`,
    `Trạng thái: ${status}`,
    `Slot: ${count}/12`,
    `----------------`,
    ...slots,
    `----------------`,
    `Nhắc bảng: ${board.reminderEnabled ? board.reminderMinutes + " phút/lần" : "Đã tắt"}`
  ].join("\n");
}

function findBoard(chat, id) {
  return chat.boards[String(id || "").toUpperCase()];
}

function createBoard(chat, parts) {
  const [
    id, name, time, fee, map, p1, p2, p3
  ] = parts;

  if (!id || !name || !time || !fee || !map || !p1 || !p2 || !p3) {
    return "Sai cú pháp.\n.taobang ID|Tên|Giờ|Lệ phí|Map|Top1|Top2|Top3";
  }

  const key = id.trim().toUpperCase();

  if (chat.boards[key]) return "ID bảng đã tồn tại.";

  chat.boards[key] = {
    id: key,
    name: name.trim(),
    time: time.trim(),
    fee: fee.trim(),
    map: map.trim(),
    prizes: [p1.trim(), p2.trim(), p3.trim()],
    slots: Array(12).fill(null),
    open: true,
    reminderEnabled: true,
    reminderMinutes: 10,
    nextReminderAt: Date.now() + 10 * 60000,
    createdAt: Date.now()
  };

  saveDB();
  return `Đã tạo bảng ${key}.\nMặc định nhắc mỗi 10 phút.\nDùng .nhac ${key} 5 để đổi chu kỳ.\n\n${boardText(chat.boards[key])}`;
}

// ================= XOÁ SLOT =================

function parseSlots(input) {
  const result = new Set();

  for (const part of input.split(",")) {
    const p = part.trim();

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
  const slots = parseSlots(input);

  if (!slots) {
    return "Slot khong hop le.\nVi du: .xoa B01 1-12";
  }

  const removed = [];

  for (const n of slots) {
    const old = board.slots[n - 1];

    if (old) {
      removed.push(`${n}. ${old.name}`);
      board.slots[n - 1] = null;
    }
  }

  saveDB();

  return removed.length
    ? `Da xoa slot: ${slots.join(", ")}\n${removed.join("\n")}\n\n${boardText(board)}`
    : "Cac slot duoc chon dang trong.";
}

// ================= QR =================

function extractImageUrl(event) {
  const m = event?.message || {};
  const candidates = [
    m.photo,
    m.photo_url,
    m.image,
    m.image_url,
    m.url,
    m.attachments?.[0]?.url,
    m.attachments?.[0]?.payload?.url,
    m.attachments?.[0]?.photo?.url,
    m.attachments?.[0]?.image?.url
  ];

  for (const item of candidates) {
    if (typeof item === "string" && /^https:\/\//i.test(item)) {
      return item;
    }

    if (item && typeof item === "object") {
      const url = item.url || item.file_url;
      if (typeof url === "string" && /^https:\/\//i.test(url)) {
        return url;
      }
    }
  }

  return null;
}

async function saveQRFromUrl(url) {
  const response = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 30000,
    maxContentLength: 10 * 1024 * 1024
  });

  const contentType = String(response.headers["content-type"] || "");

  const extensions = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif"
  };

  const ext = extensions[contentType.split(";")[0]];

  if (!ext) throw new Error("Lien ket khong phai anh JPG, PNG, WEBP hoac GIF.");

  const file = `sun-qr${ext}`;

  for (const old of fs.readdirSync(QR_FILE)) {
    fs.unlinkSync(path.join(QR_FILE, old));
  }

  fs.writeFileSync(path.join(QR_FILE, file), response.data);

  db.qr = { file, updatedAt: Date.now() };
  saveDB();
}

// ================= XỬ LÝ TIN NHẮN =================

async function handleEvent(event) {
  const message = event?.message || {};
  const chatId = message.chat?.id;
  const uid = message.from?.id;
  const text = String(message.text || "").trim();
  const eventName = event?.event_name || "";

  if (!chatId || !uid) return;

  const role = getRole(uid);
  const chat = getChat(chatId);

  // Nhận ảnh sau lệnh .luuqr
  const imageUrl = extractImageUrl(event);

  if (imageUrl && chat.waitingQR.includes(String(uid))) {
    if (role !== "GOLD") {
      chat.waitingQR = chat.waitingQR.filter(x => x !== String(uid));
      saveDB();
      return say(chatId, "Chi Key Vang moi duoc luu QR.");
    }

    try {
      await saveQRFromUrl(imageUrl);
      chat.waitingQR = chat.waitingQR.filter(x => x !== String(uid));
      saveDB();
      return say(chatId, "Da luu QR thanh toan SUN thanh cong.");
    } catch (e) {
      console.error("QR SAVE ERROR:", e.message);
      return say(chatId, "Khong luu duoc anh QR. Hay thu gui lai anh.");
    }
  }

  if (!text) {
    if (eventName && !eventName.includes("verification")) {
      console.log("EVENT KHONG PHAI TEXT:", eventName);
    }
    return;
  }

  if (!text.startsWith(".")) return;

  const args = text.split(/\s+/);
  const command = args[0].toLowerCase();

  if (command === ".ping") {
    return say(chatId, "SUN BOT dang hoat dong!");
  }

  if (command === ".menu") {
    return say(chatId, [
      "SUN BOT - LENH",
      ".ping - Kiem tra bot",
      ".bang - Xem danh sach bang",
      ".bang B01 - Xem mot bang",
      ".taobang ID|Ten|Gio|Le phi|Map|Top1|Top2|Top3",
      ".them B01 Ten UID",
      ".them B01 3 UID Ten",
      ".xoa B01 1",
      ".xoa B01 1-12",
      ".dong B01",
      ".mo B01",
      ".nhac B01 5",
      ".tatnhac B01",
      ".qr - Nhan QR thanh toan",
      ".luuqr - Key Vang gui lenh roi gui anh QR",
      ".xoaqr - Xoa QR",
      ".quyen - Xem quyen cua ban"
    ].join("\n"));
  }

  if (command === ".quyen") {
    return say(chatId, `Quyen cua ban: ${role}`);
  }

  if (command === ".qr") {
    return sendQR(chatId);
  }

  if (command === ".luuqr") {
    if (role !== "GOLD") return say(chatId, "Chi Key Vang duoc luu QR.");
    if (!chat.waitingQR.includes(String(uid))) {
      chat.waitingQR.push(String(uid));
    }
    saveDB();
    return say(chatId, "Hay gui anh QR ngay sau tin nhan nay.");
  }

  if (command === ".xoaqr") {
    if (role !== "GOLD") return say(chatId, "Chi Key Vang duoc xoa QR.");

    if (db.qr?.file) {
      const filePath = path.join(QR_FILE, db.qr.file);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }

    db.qr = null;
    saveDB();
    return say(chatId, "Da xoa QR thanh toan.");
  }

  if (command === ".bang") {
    const id = args[1]?.toUpperCase();

    if (id) {
      const board = findBoard(chat, id);
      return board
        ? say(chatId, boardText(board))
        : say(chatId, "Khong tim thay bang " + id);
    }

    const ids = Object.keys(chat.boards);

    if (!ids.length) return say(chatId, "Chua co bang nao.");

    return say(chatId, "DANH SACH BANG:\n" +
      ids.map(id => {
        const b = chat.boards[id];
        const count = b.slots.filter(Boolean).length;
        return `${id} - ${b.name} (${count}/12) - ${b.open ? "Mo" : "Dong"}`;
      }).join("\n")
    );
  }

  if (!canManage(role)) {
    return say(chatId, "Ban khong co quyen quan ly bang.");
  }

  if (command === ".taobang") {
    const raw = text.slice(command.length).trim();
    const parts = raw.split("|").map(x => x.trim());
    return say(chatId, createBoard(chat, parts));
  }

  if (command === ".them") {
    const id = args[1]?.toUpperCase();
    const board = findBoard(chat, id);

    if (!board) return say(chatId, "Khong tim thay bang.");
    if (!board.open) return say(chatId, "Bang da dong.");

    let slotNumber = null;
    let playerUid = "";
    let playerName = "";

    if (/^\d+$/.test(args[2] || "")) {
      slotNumber = Number(args[2]);
      playerUid = args[3] || "";
      playerName = args.slice(4).join(" ") || playerUid;
    } else {
      playerName = args.slice(2, -1).join(" ");
      playerUid = args[args.length - 1] || "";
    }

    if (!playerUid) return say(chatId, "Thieu UID.\n.them B01 Ten UID\nHoac .them B01 3 UID Ten");

    let index;

    if (slotNumber !== null) {
      if (slotNumber < 1 || slotNumber > 12) return say(chatId, "Slot chi tu 1 den 12.");
      index = slotNumber - 1;
      if (board.slots[index]) return say(chatId, "Slot nay da co nguoi.");
    } else {
      index = board.slots.findIndex(s => !s);
      if (index < 0) return say(chatId, "Bang da du 12/12 slot.");
    }

    if (!playerName) playerName = playerUid;

    board.slots[index] = {
      uid: String(playerUid),
      name: String(playerName),
      addedBy: String(uid),
      addedAt: Date.now()
    };

    if (board.slots.every(Boolean)) {
      board.reminderEnabled = false;
    }

    saveDB();
    return say(chatId, `Da them ${playerName} vao slot ${index + 1}.\n\n${boardText(board)}`);
  }

  if (command === ".xoa") {
    const id = args[1]?.toUpperCase();
    const board = findBoard(chat, id);

    if (!board) return say(chatId, "Khong tim thay bang.");

    const selection = args[2];
    if (!selection) return say(chatId, "Vi du: .xoa B01 1-12");

    const result = deleteSlots(board, selection);

    if (board.open && board.slots.some(Boolean) && !board.reminderEnabled) {
      // Không tự bật lại nếu quản lý đã tắt nhắc.
    }

    return say(chatId, result);
  }

  if (command === ".dong" || command === ".mo") {
    const id = args[1]?.toUpperCase();
    const board = findBoard(chat, id);

    if (!board) return say(chatId, "Khong tim thay bang.");

    if (command === ".dong") {
      board.open = false;
      board.reminderEnabled = false;
      saveDB();
      return say(chatId, `Da dong bang ${id}.`);
    }

    board.open = true;
    if (board.slots.every(Boolean)) {
      return say(chatId, "Bang da du 12/12, khong the mo nhan slot.");
    }

    saveDB();
    return say(chatId, `Da mo lai bang ${id}. Hay dung .nhac ${id} 10 neu muon bat nhac.`);
  }

  if (command === ".nhac") {
    const id = args[1]?.toUpperCase();
    const board = findBoard(chat, id);

    if (!board) return say(chatId, "Khong tim thay bang.");

    if (args[2] === "xem") {
      return say(chatId,
        `Bang ${id}\nNhac: ${board.reminderEnabled ? "Bat" : "Tat"}\nChu ky: ${board.reminderMinutes} phut`
      );
    }

    const minutes = Number(args[2]);

    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return say(chatId, "So phut hop le tu 1 den 1440.\nVi du: .nhac B01 5");
    }

    if (!board.open || board.slots.every(Boolean)) {
      return say(chatId, "Bang dang dong hoac da du 12 slot.");
    }

    board.reminderMinutes = minutes;
    board.reminderEnabled = true;
    board.nextReminderAt = Date.now() + minutes * 60000;
    saveDB();

    return say(chatId, `Da bat nhac bang ${id}: moi ${minutes} phut.`);
  }

  if (command === ".tatnhac") {
    const id = args[1]?.toUpperCase();
    const board = findBoard(chat, id);

    if (!board) return say(chatId, "Khong tim thay bang.");

    board.reminderEnabled = false;
    saveDB();
    return say(chatId, `Da tat nhac bang ${id}.`);
  }

  return say(chatId, "Lenh khong hop le. Goi .menu de xem lenh.");
}

// ================= NHẮC BẢNG TỰ ĐỘNG =================

let reminderBusy = false;

setInterval(async () => {
  if (reminderBusy) return;
  reminderBusy = true;

  try {
    const now = Date.now();

    for (const [chatId, chat] of Object.entries(db.chats)) {
      for (const board of Object.values(chat.boards || {})) {
        if (!board.reminderEnabled || !board.open) continue;

        if (!Array.isArray(board.slots)) continue;

        if (board.slots.every(Boolean)) {
          board.reminderEnabled = false;
          continue;
        }

        if (!board.nextReminderAt) {
          board.nextReminderAt = now + (board.reminderMinutes || 10) * 60000;
          continue;
        }

        if (now >= board.nextReminderAt) {
          await say(chatId, "NHAC DANG KY CUSTOM FF\n\n" + boardText(board));

          board.nextReminderAt =
            Date.now() + (board.reminderMinutes || 10) * 60000;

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

app.get("/", (req, res) => {
  res.send("SUN BOT is running.");
});

app.get("/health", (req, res) => {
  res.json({ ok: true, bot: "SUN BOT" });
});

app.post("/webhook", async (req, res) => {
  const receivedSecret = req.get("X-Bot-Api-Secret-Token");

  if (receivedSecret !== SECRET) {
    return res.sendStatus(401);
  }

  // Trả lời Zalo ngay để tránh webhook timeout
  res.sendStatus(200);

  const event = req.body?.result || req.body;

  try {
    console.log(
      "WEBHOOK:",
      event?.event_name || "unknown",
      event?.message?.message_type || ""
    );

    await handleEvent(event);
  } catch (e) {
    console.error("HANDLE EVENT ERROR:", e.response?.data || e.stack || e.message);
  }
});

// ================= ĐĂNG KÝ WEBHOOK =================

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
  console.log(`SUN BOT dang chay tai cong ${PORT}`);
  await registerWebhook();
});
