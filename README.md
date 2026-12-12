# StudyAI - Hướng dẫn chạy trực tiếp trên Windows (Self-Host Local)

Ứng dụng **StudyAI** chạy toàn bộ Express backend và React frontend trên một máy chủ Node.js duy nhất ở địa chỉ `http://localhost:3000`. Không cần triển khai Google Cloud Run hay môi trường cloud bên ngoài để chạy website.

---

## 1. Yêu cầu cài đặt trên Windows

- **Node.js v22 LTS trở lên** (bắt buộc để chạy trực tiếp `node server.ts`): [https://nodejs.org/](https://nodejs.org/)
- *(Tùy chọn)* **LibreOffice** nếu giáo viên cần AI nhập đề từ file Word cũ định dạng `.doc`.
- *(Tùy chọn)* **Cloudflared** nếu muốn mở đường dẫn HTTPS công khai cho học sinh làm bài qua Internet mà không cần mở port router.

---

## 2. Cài đặt thư viện (chỉ làm 1 lần hoặc khi cập nhật code)

Mở Command Prompt (CMD) hoặc PowerShell tại thư mục chứa mã nguồn StudyAI và chạy:

```bat
npm install
```

---

## 3. Hướng dẫn cấu hình file `.env` trên Windows

Backend đọc cấu hình cục bộ từ file `.env` thông qua thư viện `dotenv`.

### Bước 1: Tạo file `.env` từ file mẫu `.env.example`

Trong CMD tại thư mục dự án, chạy lệnh:

```bat
copy .env.example .env
```

Hoặc trong PowerShell:

```powershell
Copy-Item .env.example .env
```

> **Lưu ý trên Windows:** Nếu tạo file thủ công bằng Notepad, hãy chọn *Save as type: All Files (`*.*`)* và đặt tên chính xác là `.env` (tránh bị Windows lưu nhầm thành `.env.txt`).

### Bước 2: Mở file `.env` và điền giá trị

```env
NODE_ENV=production
PORT=3000
GEMINI_API_KEY=dien_api_key_gemini_cua_ban_tai_day
```

Ý nghĩa các biến:
- `NODE_ENV=production`: Chạy server phục vụ bản giao diện đã build trong thư mục `dist/`.
- `PORT=3000`: Cổng chạy web và API tại `http://localhost:3000`.
- `GEMINI_API_KEY`: **Chỉ được sử dụng tại backend** (`/api/ai/import-exam`) cho chức năng AI đọc và chuẩn hóa tài liệu đề thi. Frontend không bao giờ tiếp xúc hoặc lưu khóa này.

> **Lưu ý về Firebase:** Cấu hình Firebase Auth & Firestore tiếp tục sử dụng trực tiếp file `firebase-applet-config.json` có sẵn trong dự án, không cần khai báo biến môi trường cloud.

---

## 4. Khởi động website bằng `start-server.bat`

Nhấp đúp chuột vào file **`start-server.bat`** (hoặc chạy trong CMD):

- Tự động kiểm tra Node.js và cài `node_modules` nếu thiếu.
- Tự động chạy `npm run build` nếu chưa có thư mục `dist\`.
- Khởi động Express production server tại `http://localhost:3000`.

Khi cần rebuild lại giao diện sau khi chỉnh sửa mã nguồn React, chạy:

```bat
start-server.bat --rebuild
```

Để tắt server an toàn, nhấn `Ctrl + C` trong cửa sổ server hoặc chạy **`stop-server.bat`**.

---

## 5. (Tùy chọn) Mở link Internet bằng Cloudflare Quick Tunnel

1. Cài `cloudflared`:
   ```bat
   winget install Cloudflare.cloudflared
   ```
2. Đảm bảo **`start-server.bat`** đang chạy.
3. Nhấp đúp **`start-tunnel.bat`** để lấy đường dẫn HTTPS tạm thời (`https://*.trycloudflare.com`) chia sẻ cho học sinh.
4. Khi kết thúc buổi thi, chạy **`stop-tunnel.bat`** để ngắt kết nối Internet (không làm tắt local server).

---

## 6. Sao lưu và Khôi phục dữ liệu (`backup.bat` & `restore.bat`)

Dữ liệu cục bộ quan trọng của StudyAI được lưu trong hai thư mục:
- `data/`: chứa khóa đáp án máy chủ (`exam-vault.json`), kết quả chấm bài (`exam-results.json`), và phiên làm bài (`exam-sessions.json`).
- `uploads\exam-images\`: chứa hình ảnh trích xuất từ đề thi.

### Tạo bản sao lưu thủ công
Nhấp đúp chuột vào **`backup.bat`** (hoặc chạy `backup.bat` trong CMD):
- Tạo một thư mục mới theo thời gian: `backups\StudyAI_Backup_YYYY-MM-DD_HH-mm-ss\`.
- Tự động bỏ qua nếu file dữ liệu chưa tồn tại (không tạo dữ liệu giả) và kiểm tra tính toàn vẹn của các tệp đã sao chép.
- Ghi nhật ký sao lưu tại `backup-info.txt` trong thư mục backup.
- Khuyến nghị định kỳ chép thư mục `backups\` ra **USB hoặc ổ cứng rời** để phòng hỏng ổ cứng máy chủ.

### Khôi phục dữ liệu từ bản sao lưu
1. Chạy **`stop-server.bat`** trước khi khôi phục để tránh xung đột ghi tệp.
2. Nhấp đúp **`restore.bat`**, chọn số thứ tự bản backup muốn khôi phục và gõ **`DONG Y`** để xác nhận.
3. Trước khi ghi đè, `restore.bat` luôn tạo sẵn một bản dự phòng an toàn tại `backups\PreRestore_Safety_YYYY-MM-DD_HH-mm-ss\`.
4. Sau khi khôi phục xong, chạy lại **`start-server.bat`**.

### Cảnh báo bảo mật các tệp tuyệt đối KHÔNG chia sẻ công khai
Không gửi hoặc đẩy lên GitHub / dịch vụ công cộng các tệp sau:
- `.env` (chứa `GEMINI_API_KEY`)
- `data\exam-vault.json` (chứa toàn bộ khóa đáp án các đề thi)
- `backups\` (chứa bản sao khóa đáp án và kết quả thi của học sinh)
- Bất kỳ tệp `*service-account*.json` nào nếu có.

