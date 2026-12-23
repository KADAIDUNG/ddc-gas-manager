# Hướng dẫn chạy Bot Zalo Group chính thức (Webhook / n8n / zca-js)

Luồng chạy chính thức khi bấm **✓ Duyệt (Cấp) & Báo Group Zalo** trên **GitHub Pages** (`https://kadaidung.github.io/ddc-gas-control-v2/quan-ly/`):

```
App Quản lý (GitHub Pages)
   └──► Google Apps Script (Code.gs - action: zalo_notify)
           └──► Cầu nối Webhook (zalo-bridge / n8n)
                   └──► Group Zalo Kho Khí thật
```

## Bước 1: Cập nhật `Code.gs` trên Google Sheets
1. Mở Google Sheet → **Tiện ích mở rộng → Apps Script**.
2. Dán bản `google-apps-script/Code.gs` mới nhất (đã có hàm `handleZaloNotify`).
3. Bấm **Triển khai → Quản lý các mục triển khai → Sửa (✏️) → Chọn Phiên bản mới → Người có quyền truy cập: Bất kỳ ai (Anyone) → Triển khai**.

## Bước 2: Chạy cầu nối `zalo-bridge` (trên máy tính kho hoặc VPS có Node.js)
1. Cài **Node.js LTS** (https://nodejs.org/) nếu máy chưa cài.
2. Mở thư mục `zalo-bridge`:
   ```bash
   cd zalo-bridge
   copy .env.example .env
   npm install
   npm start
   ```
3. Mở file `zalo-qr.png` vừa tạo và **quét QR bằng 1 tài khoản Zalo phụ** (tài khoản này đã được thêm vào Group Zalo Kho Khí).
4. Mở trình duyệt vào `http://localhost:3030/groups` (hoặc gửi header `Authorization: Bearer ddc-gas-secret-2026`) để lấy `groupId` của Group Kho Khí → dán vào dòng `ZALO_GROUP_ID=...` trong `.env` → khởi động lại `npm start`.
5. Để Google Apps Script trên mạng gọi vào được máy chạy `zalo-bridge`, mở đường hầm HTTPS miễn phí bằng **Cloudflare Tunnel**:
   ```bash
   cloudflared tunnel --url http://localhost:3030
   ```
   Copy link `https://xxxx.trycloudflare.com` (hoặc domain VPS / n8n của bạn).

*(Nếu bạn đã có sẵn **n8n**, chỉ cần import file `zalo-bridge/n8n-workflow.json` và lấy Webhook URL từ node Webhook của n8n.)*

## Bước 3: Bật chế độ chính thức trong App Quản lý
1. Mở **App Quản lý** → tab **Báo cáo & Cấu hình** → mục **⚙️ Cấu hình Bot Zalo thông báo Group**.
2. Đổi **Chế độ kết nối Zalo** sang: **`Webhook / Cầu nối Bot Zalo (n8n, zca-js, server trung gian)`**.
3. Dán **Webhook URL**: `https://<domain-cua-ban>/webhook/zalo-group`
4. Nhập **Bearer Token**: `ddc-gas-secret-2026` (trùng với `WEBHOOK_TOKEN` trong `.env`).
5. Bấm **Lưu cấu hình Bot Zalo** → bấm **Gửi tin nhắn test lên Group** để kiểm tra tin nhắn nổ thẳng vào Group Zalo!
