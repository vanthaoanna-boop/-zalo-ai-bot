
import express from "express";
import fs from "node:fs";
import path from "node:path";

const app = express();
app.use(express.json({ limit: "10mb" }));

// =====================================
// SUN BOT - CONFIGURATION
// =====================================

const PORT = Number(process.env.PORT || 3000);

const BOT_TOKEN =
  process.env.ZALO_BOT_TOKEN ||
  process.env.BOT_TOKEN ||
  "";

const WEBHOOK_SECRET =
  process.env.ZALO_SECRET ||
  process.env.WEBHOOK_SECRET ||
  "";

const WEBHOOK_URL = (process.env.WEBHOOK_URL || "").replace(/\/$/, "");

const GOLD_UIDS = new Set(
  (process.env.GOLD_UIDS || "")
    .split(",")
    .map(x => x.trim())
    .filter(Boolean)
);

const SILVER_UIDS = new Set(
  (process.env.SILVER_UIDS || "")
    .split(",")
    .map(x => x.trim())
    .filter(Boolean)
);

// =====================================
// DATABASE
// =====================================

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_FILE = path.join(DATA_DIR, "sunbot.json");

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadDatabase() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      return { logs: [], boards: [], qr: null };
    }

    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

    return {
      logs: Array.isArray(data.logs) ? data.logs : [],
      boards: Array.isArray(data.boards) ? data.boards : [],
      qr: data.qr || null
    };
  } catch (error) {
    console.error("Database read error:", error.message);
    return { logs: [], boards: [], qr: null };
  }
}

let db = loadDatabase();

function saveDatabase() {
  const temporaryFile = DB_FILE + ".tmp";

  fs.writeFileSync(
    temporaryFile,
    JSON.stringify(db, null, 2),
    "utf8"
  );

  fs.renameSync(temporaryFile, DB_FILE);
}

// =====================================
// PERMISSIONS
// =====================================

function getRole(uid) {
  uid = String(uid);

  if (GOLD_UIDS.has(uid)) return "KEY VÀNG";
  if (SILVER_UIDS.has(uid)) return "KEY BẠC";

  return "THÀNH VIÊN";
}

function writeLog(uid, action) {
  db.logs.push({
    uid: String(uid),
    action,
    time: new Date().toISOString()
  });

  if (db.logs.length > 1000) {
    db.logs = db.logs.slice(-1000);
  }

  saveDatabase();
}

// =====================================
// ZALO API
// =====================================

async function zaloRequest(method, body = {}) {
  if (!BOT_TOKEN) {
    throw new Error("Thiếu ZALO_BOT_TOKEN hoặc BOT_TOKEN");
  }

  const response = await fetch(
    `https://bot-api.zaloplatforms.com/bot${BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    }
  );

  const result = await response.json();

  if (!response.ok || result.ok === false) {
    throw new Error(
      `Zalo API ${method}: ${JSON.stringify(result)}`
    );
  }

  return result;
}

async function sendMessage(chatId, message) {
  if (!chatId) {
    throw new Error("Không tìm thấy chat_id");
  }

  return zaloRequest("sendMessage", {
    chat_id: String(chatId),
    text: String(message).slice(0, 2000)
  });
}

// =====================================
// MENU
// =====================================

function createMenu(role) {
  return [
    "☀️ SUN BOT - CUSTOM FREE FIRE",
    "━━━━━━━━━━━━━━━━━━",
    "LỆNH CƠ BẢN",
    ".menu - Xem danh sách lệnh",
    ".ping - Kiểm tra bot",
    ".id - Xem UID Zalo",
    ".quyen - Xem quyền của bạn",
    "",
    "QUẢN LÝ CUSTOM",
    "Các chức năng phòng Custom sẽ được bổ sung ở phiên bản tiếp theo.",
    "",
    `QUYỀN: ${role}`,
    "━━━━━━━━━━━━━━━━━━",
    "SUN BOT ☀️"
  ].join("\n");
}

// =====================================
// HANDLE ZALO MESSAGE
// =====================================

async function handleUpdate(body) {
  // Hỗ trợ payload trực tiếp và payload nằm trong result.
  const update = body?.result || body;

  const eventName = update?.event_name;
  const message = update?.message;

  if (eventName !== "message.text.received") {
    console.log("Bỏ qua sự kiện:", eventName || "không xác định");
    return;
  }

  if (!message) {
    console.log("Sự kiện không có message.");
    return;
  }

  const uid = String(message.from?.id || "");
  const chatId = String(message.chat?.id || "");
  const text = String(message.text || "").trim();

  if (!uid || !chatId || !text) {
    console.log("Tin nhắn thiếu UID, chat ID hoặc nội dung.");
    return;
  }

  const role = getRole(uid);
  const command = text.toLowerCase().split(/\s+/)[0];

  console.log("Tin nhắn:", {
    uid,
    role,
    command
  });

  try {
    if (command === ".menu" || command === "menu") {
      await sendMessage(chatId, createMenu(role));
      return;
    }

    if (command === ".ping") {
      await sendMessage(chatId, "☀️ SUN BOT đang hoạt động!");
      return;
    }

    if (command === ".id") {
      await sendMessage(
        chatId,
        `UID ZALO CỦA BẠN:\n${uid}`
      );
      return;
    }

    if (command === ".quyen") {
      await sendMessage(
        chatId,
        `☀️ SUN BOT\nQuyền của bạn: ${role}`
      );
      return;
    }

    if (command === ".key") {
      if (role === "THÀNH VIÊN") {
        await sendMessage(chatId, "Bạn không có quyền sử dụng lệnh này.");
        return;
      }

      await sendMessage(
        chatId,
        `☀️ SUN BOT\nQuyền: ${role}\nUID: ${uid}`
      );

      writeLog(uid, "Kiểm tra quyền key");
      return;
    }

    if (text.startsWith(".")) {
      await sendMessage(
        chatId,
        "Lệnh không tồn tại. Gõ .menu để xem danh sách lệnh."
      );
    }
  } catch (error) {
    console.error("Message handling error:", error.message);
  }
}

// =====================================
// WEBHOOK SECURITY
// =====================================

app.post("/webhook", async (req, res) => {
  if (!WEBHOOK_SECRET) {
    return res.status(503).send("Missing webhook secret");
  }

  const receivedSecret = req.get("X-Bot-Api-Secret-Token");

  if (receivedSecret !== WEBHOOK_SECRET) {
    return res.status(401).send("Unauthorized");
  }

  // Trả lời Zalo trước, xử lý tin nhắn sau.
  res.status(200).send("OK");

  try {
    await handleUpdate(req.body);
  } catch (error) {
    console.error("Webhook processing error:", error.message);
  }
});

// =====================================
// REGISTER WEBHOOK
// =====================================

async function registerWebhook() {
  if (!BOT_TOKEN) {
    console.error("Thiếu ZALO_BOT_TOKEN hoặc BOT_TOKEN trên Render.");
    return;
  }

  if (!WEBHOOK_SECRET) {
    console.error("Thiếu ZALO_SECRET hoặc WEBHOOK_SECRET trên Render.");
    return;
  }

  if (!WEBHOOK_URL) {
    console.error("Thiếu WEBHOOK_URL trên Render.");
    return;
  }

  try {
    const result = await zaloRequest("setWebhook", {
      url: `${WEBHOOK_URL}/webhook`,
      secret_token: WEBHOOK_SECRET
    });

    console.log("Đăng ký webhook thành công:", result);
  } catch (error) {
    console.error("Đăng ký webhook thất bại:", error.message);
  }
}

// =====================================
// HEALTH CHECK
// =====================================

app.get("/", (req, res) => {
  res.send("☀️ SUN BOT is running!");
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    bot: "SUN BOT",
    tokenConfigured: Boolean(BOT_TOKEN),
    secretConfigured: Boolean(WEBHOOK_SECRET),
    webhookUrlConfigured: Boolean(WEBHOOK_URL),
    time: new Date().toISOString()
  });
});

// =====================================
// START SERVER
// =====================================

app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("☀️ SUN BOT STARTED");
  console.log("PORT:", PORT);
  console.log("BOT TOKEN:", BOT_TOKEN ? "ĐÃ CẤU HÌNH" : "CHƯA CẤU HÌNH");
  console.log("WEBHOOK SECRET:", WEBHOOK_SECRET ? "ĐÃ CẤU HÌNH" : "CHƯA CẤU HÌNH");
  console.log("WEBHOOK URL:", WEBHOOK_URL || "CHƯA CẤU HÌNH");
  console.log("================================");

  registerWebhook();
});
