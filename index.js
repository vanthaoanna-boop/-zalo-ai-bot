
import express from "express";
import fs from "node:fs";
import path from "node:path";

const app = express();
app.use(express.json({ limit: "3mb" }));

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.ZALO_BOT_TOKEN;
const SECRET = process.env.ZALO_SECRET;
const DB_PATH = process.env.DB_PATH || "./data/sunbot.json";

if (!TOKEN || !SECRET) {
  throw new Error("Thieu ZALO_BOT_TOKEN hoac ZALO_SECRET");
}

const db = {
  gold: (process.env.KEY_VANG_IDS || "")
    .split(",").map(x => x.trim()).filter(Boolean),
  silver: (process.env.KEY_BAC_IDS || "")
    .split(",").map(x => x.trim()).filter(Boolean),
  boards: {},
  qr: {},
  pendingQR: {},
  scoring: {},
  logs: [],
  seen: []
};

function loadDB() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const old = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
      Object.assign(db, old);
    }
  } catch (e) {
    console.error("Database error:", e.message);
  }
}

function saveDB() {
  fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), {
    recursive: true
  });
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

loadDB();

async function api(method, data = {}) {
  const response = await fetch(
    `https://bot-api.zaloplatforms.com/bot${TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Zalo API ${method} failed`);
  }

  return result;
}

async function send(chatId, text) {
  return api("sendMessage", {
    chat_id: String(chatId),
    text: String(text).slice(0, 2000)
  });
}

async function photo(chatId, url, caption = "") {
  return api("sendPhoto", {
    chat_id: String(chatId),
    photo: url,
    caption
  });
}

function role(uid) {
  uid = String(uid);
  if (db.gold.includes(uid)) return "VÀNG";
  if (db.silver.includes(uid)) return "BẠC";
  return "THÀNH VIÊN";
}

function admin(uid) {
  return role(uid) !== "THÀNH VIÊN";
}

function gold(uid) {
  return role(uid) === "VÀNG";
}

function log(uid, action) {
  db.logs.push({
    uid: String(uid),
    action,
    at: new Date().toISOString()
  });
  db.logs = db.logs.slice(-500);
  saveDB();
}

function menu() {
  return `☀️ SUN BOT - MENU

📋 CUSTOM
.tao MA_GIAI GIO PHI
.vi MA_GIAI
.them MA_GIAI TEN_TEAM
.xoaslot MA_GIAI SO_SLOT
.slot MA_GIAI
.dong MA_GIAI
.mo MA_GIAI

💳 THANH TOÁN
.luuqr
.qr

🏆 GAR​​ENA
.td UID
.tdgio NGAY_GIO_BAT_DAU | NGAY_GIO_KET_THUC
.tdinfo

🔑 QUYỀN
.quyen
.themkey UID bac
.themkey UID vang
.xoakey UID

Ví dụ giờ:
.tdgio 19/12/2026 19:55 | 19/12/2026 22:05`;
}

function boardText(b) {
  const lines = Array.from({ length: 12 }, (_, i) => {
    const p = b.slots[i];
    return `${i + 1}. ${p ? p.name : "Trống"}`;
  });

  return `☀️ SUN CUSTOM ${b.code}
⏰ Giờ: ${b.time}
💰 Phí: ${b.fee}
📌 Trạng thái: ${b.open ? "ĐANG MỞ" : "ĐÃ ĐÓNG"}
👥 ${b.slots.length}/12

${lines.join("\n")}`;
}

function validDate(s) {
  const m = s.match(
    /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/
  );
  if (!m) return false;

  const [, d, mo, y, h, mi] = m;
  const date = new Date(+y, +mo - 1, +d, +h, +mi);

  return date.getDate() === +d &&
    date.getMonth() === +mo - 1 &&
    date.getFullYear() === +y;
}

async function handleText(m) {
  const chatId = m.chat.id;
  const uid = String(m.from.id);
  const text = (m.text || "").trim();

  if (!text) return;

  const args = text.split(/\s+/);
  const cmd = args[0].toLowerCase();

  if (cmd === ".menu" || cmd === ".help") {
    return send(chatId, menu());
  }

  if (cmd === ".quyen") {
    return send(chatId, `🔑 Quyền: KEY ${role(uid)}`);
  }

  if (cmd === ".themkey") {
    if (!gold(uid)) return send(chatId, "Chỉ Key Vàng được cấp key.");

    const target = args[1];
    const level = args[2]?.toLowerCase();

    if (!target || !["vang", "bac"].includes(level)) {
      return send(chatId, "Dùng: .themkey UID vang hoặc .themkey UID bac");
    }

    db.gold = db.gold.filter(x => x !== target);
    db.silver = db.silver.filter(x => x !== target);

    if (level === "vang") db.gold.push(target);
    else db.silver.push(target);

    saveDB();
    log(uid, `Cấp Key ${level} cho ${target}`);
    return send(chatId, `Đã cấp Key ${level.toUpperCase()} cho ${target}`);
  }

  if (cmd === ".xoakey") {
    if (!gold(uid)) return send(chatId, "Chỉ Key Vàng được xóa key.");

    const target = args[1];
    if (!target) return send(chatId, "Dùng: .xoakey UID");

    db.gold = db.gold.filter(x => x !== target);
    db.silver = db.silver.filter(x => x !== target);
    saveDB();
    log(uid, `Xóa key ${target}`);

    return send(chatId, `Đã xóa quyền của ${target}`);
  }

  const adminCommands = [
    ".tao", ".them", ".xoaslot", ".dong", ".mo",
    ".luuqr", ".td", ".tdgio"
  ];

  if (adminCommands.includes(cmd) && !admin(uid)) {
    return send(chatId, "⛔ Bạn không có quyền quản lý.");
  }

  if (cmd === ".tao") {
    const [, code, time, fee] = args;

    if (!code || !time || !fee) {
      return send(chatId, "Dùng: .tao A 20h 3k");
    }

    if (db.boards[code]) {
      return send(chatId, "Mã giải đã tồn tại.");
    }

    db.boards[code] = {
      code,
      time,
      fee,
      open: true,
      slots: []
    };

    saveDB();
    log(uid, `Tạo bảng ${code}`);

    return send(chatId, `☀️ Đã tạo bảng ${code}`);
  }

  if (cmd === ".vi" || cmd === ".slot") {
    const b = db.boards[args[1]];
    if (!b) return send(chatId, "Không tìm thấy bảng.");
    return send(chatId, boardText(b));
  }

  if (cmd === ".them") {
    const b = db.boards[args[1]];
    const name = args.slice(2).join(" ");

    if (!b || !name) {
      return send(chatId, "Dùng: .them A TeamSun");
    }

    if (!b.open) return send(chatId, "Bảng đã đóng.");
    if (b.slots.length >= 12) return send(chatId, "Bảng đã đủ 12 slot.");

    b.slots.push({ name, addedBy: uid });
    saveDB();
    log(uid, `Thêm ${name} vào ${b.code}`);

    return send(chatId, boardText(b));
  }

  if (cmd === ".xoaslot") {
    const b = db.boards[args[1]];
    const n = Number(args[2]);

    if (!b || !Number.isInteger(n) || n < 1 || n > 12) {
      return send(chatId, "Dùng: .xoaslot A 2");
    }

    if (!b.slots[n - 1]) return send(chatId, "Slot đang trống.");

    const removed = b.slots.splice(n - 1, 1)[0];
    saveDB();
    log(uid, `Xóa ${removed.name} khỏi ${b.code}`);

    return send(chatId, boardText(b));
  }

  if (cmd === ".dong" || cmd === ".mo") {
    const b = db.boards[args[1]];
    if (!b) return send(chatId, "Không tìm thấy bảng.");

    b.open = cmd === ".mo";
    saveDB();
    log(uid, `${cmd} bảng ${b.code}`);

    return send(chatId, `Bảng ${b.code}: ${b.open ? "ĐÃ MỞ" : "ĐÃ ĐÓNG"}`);
  }

  if (cmd === ".luuqr") {
    if (!gold(uid)) return send(chatId, "Chỉ Key Vàng được đổi QR.");

    db.pendingQR[String(chatId)] = uid;
    saveDB();

    return send(chatId, "Hãy gửi ảnh QR ngay sau tin nhắn này.");
  }

  if (cmd === ".qr") {
    const url = db.qr[String(chatId)];
    if (!url) return send(chatId, "Chưa lưu QR cho nhóm này.");
    return photo(chatId, url, "☀️ QR THANH TOÁN SUN");
  }

  if (cmd === ".td") {
    const playerUid = args[1];

    if (!playerUid || !/^\d+$/.test(playerUid)) {
      return send(chatId, "Dùng: .td UID");
    }

    db.scoring[String(chatId)] = {
      uid: playerUid,
      start: null,
      end: null,
      matches: [],
      selected: []
    };

    saveDB();

    return send(chatId,
      `☀️ BẮT ĐẦU TÌM TRẬN GARENA\nUID: ${playerUid}\n\n` +
      "Nhập khung giờ:\n" +
      ".tdgio 19/12/2026 19:55 | 19/12/2026 22:05\n\n" +
      "Nên chọn sớm hơn và muộn hơn trận khoảng 5 phút."
    );
  }

  if (cmd === ".tdgio") {
    const s = db.scoring[String(chatId)];
    if (!s) return send(chatId, "Hãy dùng .td UID trước.");

    const parts = text.slice(cmd.length).trim().split("|").map(x => x.trim());

    if (parts.length !== 2 || !validDate(parts[0]) || !validDate(parts[1])) {
      return send(chatId,
        "Sai định dạng.\nVí dụ:\n.tdgio 19/12/2026 19:55 | 19/12/2026 22:05");
    }

    const start = new Date(
      parts[0].replace(
        /^(\d{2})\/(\d{2})\/(\d{4})/,
        "$3-$2-$1"
      )
    );
    const end = new Date(
      parts[1].replace(
        /^(\d{2})\/(\d{2})\/(\d{4})/,
        "$3-$2-$1"
      )
    );

    if (end <= start) return send(chatId, "Giờ kết thúc phải sau giờ bắt đầu.");

    s.start = parts[0];
    s.end = parts[1];
    saveDB();

    return send(chatId,
      `Đã lưu khung giờ.\nUID: ${s.uid}\nTừ: ${s.start}\nĐến: ${s.end}\n\n` +
      "⚠️ Chưa kết nối thao tác tìm trận trên Garena. Bot chưa tự tạo hoặc tự chấm điểm."
    );
  }

  if (cmd === ".tdinfo") {
    const s = db.scoring[String(chatId)];
    if (!s) return send(chatId, "Chưa có phiên tính điểm.");
    return send(chatId,
      `UID: ${s.uid}\nTừ: ${s.start || "Chưa chọn"}\nĐến: ${s.end || "Chưa chọn"}\n` +
      `Số trận đã ghi nhận: ${s.matches.length}`
    );
  }

  if (cmd === ".bxh") {
    return send(chatId,
      "BXH sẽ được xuất sau khi tích hợp và xác minh dữ liệu tổng điểm Garena chính thức."
    );
  }

  return;
}

async function handleUpdate(body) {
  const m = body.message;
  if (!m || !m.chat || !m.from || m.from.is_bot) return;

  const chatId = String(m.chat.id);
  const uid = String(m.from.id);

  if (body.event_name === "message.image.received") {
    if (db.pendingQR[chatId] && gold(db.pendingQR[chatId])) {
      if (!m.photo_url) return;

      db.qr[chatId] = m.photo_url;
      delete db.pendingQR[chatId];
      saveDB();
      log(uid, "Lưu QR mới");

      return send(chatId, "✅ Đã lưu đường dẫn ảnh QR. Dùng .qr để gửi lại.");
    }
    return;
  }

  if (body.event_name === "message.text.received") {
    return handleText(m);
  }
}

app.get("/", (req, res) => {
  res.send("SUN BOT is running ☀️");
});

app.get("/health", (req, res) => {
  res.json({ ok: true, bot: "SUN BOT" });
});

app.post("/webhook", async (req, res) => {
  if (req.headers["x-bot-api-secret-token"] !== SECRET) {
    return res.status(403).json({ ok: false });
  }

  const body = req.body;
  const messageId = body?.message?.message_id;

  if (messageId && db.seen.includes(messageId)) {
    return res.json({ ok: true, duplicate: true });
  }

  if (messageId) {
    db.seen.push(messageId);
    db.seen = db.seen.slice(-1000);
    saveDB();
  }

  res.status(200).json({ ok: true });

  try {
    await handleUpdate(body);
  } catch (e) {
    console.error("SUN BOT error:", e.message);
  }
});

app.listen(PORT, async () => {
  console.log(`SUN BOT running on ${PORT}`);

  try {
    const me = await api("getMe");
    console.log("Zalo bot connected:", me.ok);
  } catch (e) {
    console.error("Zalo connection failed:", e.message);
  }

  if (process.env.WEBHOOK_URL) {
    try {
      const result = await api("setWebhook", {
        url: process.env.WEBHOOK_URL,
        secret_token: SECRET
      });
      console.log("Webhook:", result.ok);
    } catch (e) {
      console.error("Webhook setup failed:", e.message);
    }
  }
});

ể
