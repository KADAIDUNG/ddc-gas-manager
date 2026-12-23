/**
 * DDC GAS CONTROL v2 — Cầu nối Webhook -> Group Zalo chính thức (zca-js)
 * Nhận POST /webhook/zalo-group từ Google Apps Script (hoặc n8n) và nhắn thẳng vào Group Zalo.
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import express from 'express';
import { Zalo, ThreadType } from 'zca-js';

const PORT = Number(process.env.PORT || 3030);
const WEBHOOK_TOKEN = (process.env.WEBHOOK_TOKEN || '').trim();
const DEFAULT_GROUP_ID = (process.env.ZALO_GROUP_ID || '').trim();
const SESSION_PATH = path.resolve('./session.json');

const app = express();
app.use(express.json({ limit: '1mb' }));

let zaloApi = null;
let loginState = 'initializing';
let latestQrDataUrl = '';
const sendQueue = [];
let isProcessingQueue = false;

async function initZalo() {
  const zalo = new Zalo({ selfListen: false, checkUpdate: false, logging: false });
  if (fs.existsSync(SESSION_PATH)) {
    try {
      const saved = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
      console.log('🔐 Đang đăng nhập Zalo từ session.json đã lưu...');
      zaloApi = await zalo.login(saved);
      loginState = 'ready';
      console.log('✅ Bot Zalo đã sẵn sàng!');
      return;
    } catch (err) {
      console.warn('⚠️ Session cũ hết hạn, chuyển sang quét QR mới:', err.message);
    }
  }

  loginState = 'waiting_qr';
  console.log('📱 Quét mã QR tại http://localhost:' + PORT + '/qr bằng tài khoản Zalo phụ (đã thêm vào Group Kho Khí):');
  zaloApi = await zalo.loginQR({ qrPath: './zalo-qr.png' }, async (event) => {
    try {
      if (event?.data?.image) {
        const b64 = String(event.data.image).replace(/^data:image\/\w+;base64,/, '');
        latestQrDataUrl = 'data:image/png;base64,' + b64;
        fs.writeFileSync('./zalo-qr.png', Buffer.from(b64, 'base64'));
        console.log('🖼️ Đã xuất mã QR tại ./zalo-qr.png và http://localhost:' + PORT + '/qr');
      } else if (event?.actions?.saveToFile) {
        await event.actions.saveToFile('./zalo-qr.png');
        const b64 = fs.readFileSync('./zalo-qr.png').toString('base64');
        latestQrDataUrl = 'data:image/png;base64,' + b64;
        console.log('🖼️ Đã xuất mã QR tại ./zalo-qr.png và http://localhost:' + PORT + '/qr');
      }
    } catch (e) {
      console.warn('Lưu QR lỗi:', e.message);
    }
  });

  // Lưu cookie/session để lần sau tự đăng nhập không cần quét QR lại
  try {
    const ctx = zaloApi.getContext();
    fs.writeFileSync(
      SESSION_PATH,
      JSON.stringify({ cookie: ctx.cookie, imei: ctx.imei, userAgent: ctx.userAgent }, null, 2),
      'utf8'
    );
    console.log('💾 Đã lưu phiên đăng nhập vào session.json');
  } catch (e) {
    console.warn('Không lưu được session.json:', e.message);
  }

  loginState = 'ready';
  console.log('✅ Đăng nhập Zalo thành công! Mở http://localhost:' + PORT + '/groups để lấy ZALO_GROUP_ID.');
}

async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;
  while (sendQueue.length > 0) {
    const job = sendQueue.shift();
    try {
      const res = await zaloApi.sendMessage(job.message, job.groupId, ThreadType.Group);
      job.resolve(res);
    } catch (err) {
      job.reject(err);
    }
    // Giãn cách 1.2 giây giữa các tin nhắn để an toàn cho tài khoản Zalo
    await new Promise((r) => setTimeout(r, 1200));
  }
  isProcessingQueue = false;
}

function enqueueGroupMessage(groupId, message) {
  return new Promise((resolve, reject) => {
    sendQueue.push({ groupId, message, resolve, reject });
    processQueue();
  });
}

function checkAuth(req, res, next) {
  if (!WEBHOOK_TOKEN) return next();
  const auth = req.headers.authorization || '';
  if (auth !== `Bearer ${WEBHOOK_TOKEN}`) {
    return res.status(401).json({ ok: false, error: 'Sai hoặc thiếu Authorization Bearer Token.' });
  }
  next();
}

app.get('/health', (_req, res) => {
  res.json({ ok: loginState === 'ready', status: loginState, hasGroupId: Boolean(DEFAULT_GROUP_ID) });
});

app.get('/qr', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (loginState === 'ready') {
    return res.send('<!doctype html><html lang="vi"><body style="font-family:Segoe UI,sans-serif;text-align:center;padding:40px;"><h2 style="color:#0f766e;">✅ Bot Zalo đã đăng nhập thành công!</h2><p>Bạn có thể đóng trang này hoặc xem danh sách Group tại <a href="/groups">/groups</a>.</p></body></html>');
  }
  if (!latestQrDataUrl) {
    return res.send('<!doctype html><html lang="vi"><head><meta http-equiv="refresh" content="2"></head><body style="font-family:Segoe UI,sans-serif;text-align:center;padding:40px;"><h3>⏳ Đang tạo mã QR Zalo...</h3></body></html>');
  }
  res.send(`<!doctype html><html lang="vi"><head><meta http-equiv="refresh" content="5"><title>Quét QR Đăng nhập Bot Zalo</title></head><body style="font-family:Segoe UI,sans-serif;text-align:center;padding:30px;background:#f4f6f9;"><div style="max-width:380px;margin:0 auto;background:#fff;padding:24px;border-radius:16px;box-shadow:0 6px 20px rgba(0,0,0,0.08);"><h2 style="margin:0 0 8px;color:#0068ff;">Quét QR đăng nhập Bot Zalo</h2><p style="margin:0 0 16px;color:#475569;font-size:14px;">Mở Zalo trên điện thoại (nick phụ đã vào Group Kho Khí) → Quét mã QR bên dưới:</p><img src="${latestQrDataUrl}" alt="Zalo QR" style="width:260px;height:260px;border:1px solid #e2e8f0;border-radius:12px;" /><p style="margin:14px 0 0;color:#64748b;font-size:12.5px;">Trang tự làm mới mỗi 5 giây sau khi bạn bấm xác nhận trên điện thoại.</p></div></body></html>`);
});

// Tra cứu nhanh danh sách Group Zalo và ID để cấu hình ZALO_GROUP_ID
app.get('/groups', checkAuth, async (_req, res) => {
  if (!zaloApi) return res.status(503).json({ ok: false, error: 'Bot Zalo chưa đăng nhập xong.' });
  try {
    const allGroups = await zaloApi.getAllGroups();
    const ids = Object.keys(allGroups?.gridVerMap || {});
    const info = ids.length ? await zaloApi.getGroupInfo(ids) : { gridInfoMap: {} };
    const groups = ids.map((id) => ({
      groupId: id,
      name: info?.gridInfoMap?.[id]?.name || '(Không rõ tên)'
    }));
    res.json({ ok: true, count: groups.length, groups });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Endpoint chính nhận thông báo duyệt cấp khí từ Google Apps Script / App Quản lý / n8n
app.post('/webhook/zalo-group', checkAuth, async (req, res) => {
  if (!zaloApi || loginState !== 'ready') {
    return res.status(503).json({ ok: false, error: `Bot Zalo chưa sẵn sàng (${loginState}).` });
  }

  const body = req.body || {};
  const message = String(body.message || body.text || '').trim();
  const groupId = String(body.groupId || body.data?.groupId || DEFAULT_GROUP_ID).trim();

  if (!message) {
    return res.status(400).json({ ok: false, error: 'Thiếu nội dung tin nhắn (message).' });
  }
  if (!groupId) {
    return res.status(400).json({ ok: false, error: 'Chưa cấu hình ZALO_GROUP_ID trong file .env.' });
  }

  try {
    const result = await enqueueGroupMessage(groupId, message);
    res.json({
      ok: true,
      detail: `Đã gửi thành công vào Group Zalo (${groupId}).`,
      msgId: result?.message?.msgId || null
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: `Gửi Zalo thất bại: ${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 DDC Zalo Bridge đang chạy tại http://localhost:${PORT}`);
  initZalo().catch((err) => {
    loginState = 'error';
    console.error('❌ Lỗi khởi động Bot Zalo:', err);
  });
});
