
async function handleEvent(event) {
  const m = event?.message || event;

  const chatId = m.chat?.id || m.chat_id;
  const uid = m.from?.id || m.sender?.id || m.user_id;
  const text = String(m.text || m.caption || "").trim();

  if (!chatId || !uid) {
    console.log("EVENT THIEU CHAT ID HOAC UID:", JSON.stringify(event).slice(0, 1500));
    return;
  }

  if (m.from?.is_bot) return;

  const uidText = String(uid);
  const role = getRole(uidText);
  const chat = getChat(chatId);
  const lower = text.toLowerCase();

  console.log("INCOMING:", {
    chatId,
    uid: uidText,
    role,
    text,
    messageType: m.message_type
  });

  // 1. NHẬN ẢNH QR
  const imageUrl = getImageUrl(event);

  if (imageUrl && chat.waitingQR.includes(uidText)) {
    if (role !== "GOLD") {
      return say(chatId, "Chỉ Key Vàng được lưu QR.");
    }

    try {
      await saveQR(imageUrl);
      chat.waitingQR = chat.waitingQR.filter(x => x !== uidText);
      saveDB();

      return say(chatId, "☀️ Đã lưu QR thành công!");
    } catch (e) {
      console.error("QR SAVE ERROR:", e.message);
      return say(chatId, "Không lưu được QR.");
    }
  }

  // 2. NHẬN TỪ KHÓA QR - TẤT CẢ THÀNH VIÊN
  const qrWords = [
    "qr",
    "mã qr",
    "ma qr",
    "xin qr",
    "lấy qr",
    "lay qr",
    "gửi qr",
    "gui qr",
    "chuyển khoản",
    "chuyen khoan",
    "thanh toán",
    "thanh toan",
    "stk"
  ];

  const isQRRequest = qrWords.some(word =>
    lower.includes(word)
  );

  if (isQRRequest) {
    console.log("QR REQUEST:", text);
    return sendQR(chatId);
  }

  // 3. NHẬN MẪU TIN NHẮN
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

    return say(chatId, "☀️ ĐÃ LƯU MẪU!\n\n" + text);
  }

  // 4. TIN NHẮN THƯỜNG
  if (!text.startsWith(".")) {
    return autoReply(chatId, chat, uidText, text);
  }

  // 5. LỆNH BOT
  const args = text.split(/\s+/);
  const command = args[0].toLowerCase();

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

  // Các lệnh còn lại tiếp tục xử lý bằng phần code cũ
  // Không xóa các lệnh .menu, .bang, .taobang, .them...
  return handleExistingCommands(chatId, chat, uidText, role, text, args);
}
