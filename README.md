# LearnStep

LearnStep là trợ giảng AI tiếng Việt cho các môn **Giải tích**, **Đại số tuyến tính** và **Vật lý đại cương**. Bạn có thể hỏi khái niệm hoặc gợi ý bài tập từng bước theo phương pháp Socratic, gửi ảnh đề bài định dạng gốc, tra giáo trình bản đầy đủ, mở đồ thị trực quan và ôn luyện bằng bộ thẻ ghi nhớ lật mặt trên [LearnStep](https://learnstep-gamma.vercel.app).

![Minh họa pixel một người học cùng robot trợ giảng LearnStep](docs/images/learnstep-tutor.webp)

## Tính năng chính

- **Hỏi đáp trợ giảng (RAG & Web):** Trả lời dựa trên kho tài liệu chung, tài liệu cá nhân hoặc kết hợp tìm kiếm web có trích dẫn nguồn mở tới đúng trang gốc; hỗ trợ nhận dạng ảnh câu hỏi giữ nguyên định dạng gốc (PNG/JPEG/WebP tối đa 3 MB), minh họa hình tách từ giáo trình (`document_figures`), khối đồ thị/sơ đồ tương tác (`learnstep-visual`), dừng/mở lại phiên học và **Chat tạm thời**.
- **Kho tài liệu và bản gốc nguyên cuốn:** Phân tách giữa kho tài liệu chung và kho cá nhân (PDF/DOCX tối đa 20 MB, 20 tệp mỗi tài khoản, chọn tối đa 5 tài liệu cho mỗi câu hỏi). Các giáo trình nhiều phần được phục vụ qua một tệp PDF gốc duy nhất (`document_originals`) với số trang trích dẫn và mở PDF tuyệt đối; quyền đọc toàn văn OCR tách riêng cho quản trị viên.
- **Kế hoạch học tập & Tự học:** Hỗ trợ hai chế độ **Học theo tiến trình** (lộ trình từng chương kèm câu hỏi tự kiểm tra chấm trên server) và **Tự học** gồm 4 tab (*Tổng quan*, *Thẻ ghi nhớ*, *Luyện tập*, *Ghi chú*). Phần **Thẻ ghi nhớ** dùng một **board flashcard lật mặt 3D duy nhất** hỗ trợ KaTeX, điều hướng Câu trước / Câu tiếp theo, duyệt bản nháp AI trực tiếp trên board trước khi lưu, và chấm mức nhớ **Quên / Khó / Nhớ** theo lịch lặp lại ngắt quãng Leitner.
- **Cộng đồng, chuỗi học và phân quyền (RBAC):** Hỗ trợ nhóm học tập (tin nhắn, ảnh, sticker, cảm xúc), thông báo thời gian thực, chuỗi ngày học (`streak`), cùng 3 nhóm quyền: `learner` (học tập), `content_manager` (kiểm duyệt công bố/thu hồi tài liệu kho chung tại `/admin/knowledge`) và `admin` (quản trị hệ thống, phân quyền và quản lý hạn mức R2 tại `/admin`, soạn lộ trình học tại `/admin/course`).
- **Hướng dẫn trong ứng dụng:** Gồm 3 thẻ giới thiệu cho tài khoản mới và 7 chủ đề minh họa (mở nút **Hướng dẫn** cạnh chuông **Thông báo**).

![Minh họa pixel nhóm bạn học cùng nhau và trao đổi tài liệu](docs/images/learnstep-study-group.webp)

## Kiến trúc hệ thống

| Thành phần | Vai trò |
| --- | --- |
| [`apps/web`](apps/web) | Giao diện và API Routes Next.js 16 (React 19, KaTeX, Tailwind CSS) triển khai trên Vercel |
| [`supabase`](supabase) | Xác thực người dùng (Auth), PostgreSQL với RLS + RPC (35 migrations) và hàng đợi PGMQ |
| Cloudflare R2 | Lưu trữ tệp tài liệu, ảnh minh họa và bản PDF gốc với chốt chặn an toàn cứng 90% hạn mức miễn phí (9 GB, 900k Class A, 9M Class B; Supabase Storage dùng cho local/legacy) |
| [`services/worker`](services/worker) | Worker Python chạy trên máy cá nhân xử lý hàng đợi OCR/MinerU, tách hình minh họa PDF, sinh câu trả lời RAG và giữ heartbeat `autocommit` + keepalive |
| Qdrant | Lưu trữ và truy vấn vector BGE-M3 (chạy bằng Docker khi local hoặc Qdrant Cloud trên production) |
| Ollama local | Mô hình ngôn ngữ `Qwen 3.5 4B` sinh câu trả lời (tự động hạ ngữ cảnh/fallback khi thiếu VRAM) và `BGE-M3` tạo embedding |

Trình duyệt tải tệp trực tiếp lên Cloudflare R2 (hoặc Supabase Storage ở chế độ local) bằng URL ký tạm thời SigV4 (kiểm tra dung lượng và quota thao tác qua `service_role` ở server). Worker lấy tác vụ từ hàng đợi Supabase, xử lý và đẩy tiến độ streaming về cơ sở dữ liệu. Xem chi tiết tại [Kiến trúc và API](docs/architecture.md) · [Bộ sơ đồ hệ thống](docs/diagrams/README.md).

## Khởi động nhanh toàn hệ thống

Chạy từ thư mục gốc repository trong PowerShell:

| Nhu cầu | Lệnh | Địa chỉ truy cập |
| --- | --- | --- |
| Bật worker cục bộ kết nối Production (Vercel + Supabase/Qdrant Cloud + R2 + Ollama) | `.\scripts\start-learnstep.ps1 -Mode Production` | [LearnStep production](https://learnstep-gamma.vercel.app/study) |
| Bật toàn bộ hệ thống Local (Docker Supabase + Qdrant + Ollama + Worker + Web) | `.\scripts\start-learnstep.ps1 -Mode Local` | [LearnStep local](http://127.0.0.1:3000/study) |

Nếu tiến trình worker cũ bị treo khiến web báo **AI tạm dừng**, tắt worker cũ rồi khởi động lại:

```powershell
Get-CimInstance Win32_Process |
  Where-Object { $_.Name -in @('uv.exe','learnstep-worker.exe','python.exe') -and $_.CommandLine -match 'study_worker|learnstep-worker' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

.\scripts\start-learnstep.ps1 -Mode Production
```

## 1. Chạy toàn bộ trên máy cá nhân (Local)

Cài Docker Desktop, Ollama, Node.js 22 trở lên và `uv`. Từ gốc repo, chạy lệnh trong PowerShell:

```powershell
.\scripts\start-learnstep.ps1
```

Script tự khởi động Docker Desktop khi cần, chạy Supabase local và áp dụng đầy đủ migrations, chạy Qdrant, bật Ollama, tải model còn thiếu, rồi khởi động web và worker. Thông số kết nối local được lấy từ Supabase CLI; có thể chỉnh model hoặc tokenizer trong `.env` gốc.

Khi lệnh báo sẵn sàng, mở [LearnStep local](http://127.0.0.1:3000/study). Dùng `-Port 3001` nếu cần đổi cổng web; dùng `-RestartLocalDatabase` nếu cụm Supabase Docker cũ không mở cổng PostgreSQL. Log lưu trong `tmp/start-learnstep/local/`. Supabase Studio ở [cổng 54323](http://127.0.0.1:54323) và hộp thư xác nhận tài khoản local ở [cổng 54324](http://127.0.0.1:54324).

## 2. Bật worker trên máy cá nhân cho Production

Vercel, Supabase Cloud, Cloudflare R2 và Qdrant Cloud là các dịch vụ chạy trên cloud; máy cá nhân chạy Ollama và worker Python kết nối tới hàng đợi và kho vector bằng cấu hình `services/worker/.env` (hỗ trợ `-EnvFile` nếu đặt tệp khác).

```powershell
.\scripts\start-learnstep.ps1 -Mode Production
```

Chuẩn bị cấu hình cloud từ [mẫu worker](services/worker/.env.example) nếu chạy lần đầu: điền Supabase Project URL, khóa máy chủ, chuỗi **Session pooler cổng 5432**, URL/khóa Qdrant và thông tin Cloudflare R2 (`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`). Với MinerU, đặt `MINERU_PYTHON` và `MINERU_MODEL_PATH` theo bản cài trên máy. Log lưu tại `tmp/start-learnstep/production/`.

Các tiện ích đồng bộ dữ liệu worker chạy khi cần (từ `services/worker`):
- Đăng ký PDF gốc cho kho tài liệu nhiều phần: `uv run --env-file .env python -m study_worker.register_originals "<thu-muc-goc>" [--apply]`
- Trích xuất bổ sung hình minh họa cho tài liệu đã index: `uv run --env-file .env python -m study_worker.backfill_figures`

Xem thêm hướng dẫn tại [Triển khai Vercel, Supabase Cloud, Cloudflare R2 và migration](docs/deployment.md#vercel).

### Xử lý sự cố AI tạm dừng

- **Local online, production offline.** Kiểm tra `services/worker/.env` đã trỏ đúng cấu hình cloud thay vì `.env` local ở gốc repo.
- **Chạy worker lần hai gặp `RuntimeError`.** Queue lock chỉ cho phép một phiên worker hoạt động tại một thời điểm; kiểm tra log mới nhất xem đã ghi `worker_ready` chưa, hoặc dừng tiến trình cũ trước khi bật lại.

## Kiểm thử

```powershell
npm test
npm run typecheck
npm run build

Set-Location services/worker
uv sync --frozen --python 3.12
uv run pytest
uv run ruff check src tests
```

`npm test` chạy toàn bộ unit test Vitest cho `apps/web` và các bài kiểm thử RLS/RPC PostgreSQL nhúng bằng PGlite trong `tests/`. Quy trình đo chất lượng RAG và benchmark chi tiết xem tại [Đánh giá RAG](docs/evaluation.md).

## Tài liệu

- [Kiến trúc hệ thống và API](docs/architecture.md) · [Quan hệ kỹ thuật trong pipeline RAG](docs/technique-relationships.md)
- [Bộ sơ đồ hệ thống (`docs/diagrams/`)](docs/diagrams/README.md): 14 sơ đồ PlantUML/SVG (triển khai, thành phần, ERD 30 bảng, luồng upload/RAG/công bố, phân rã chức năng và chưng cất DeepSeek/QLoRA)
- [Báo cáo LaTeX học phần dự án (`docs/report/`)](docs/report/README.md): mã nguồn LaTeX sẵn sàng biên dịch bằng XeLaTeX (`docs/report/build.ps1`) hoặc Overleaf, biểu đồ thực nghiệm và bản PDF [main.pdf](docs/report/main.pdf)
- [Triển khai Vercel và vận hành worker](docs/deployment.md)
- [Kho tài liệu, bản gốc, trích dẫn và phân quyền quản lý](docs/document-repository.md)
- [Góc học tập](docs/workspace.md) · [Kế hoạch học tập](docs/learning-plans.md) · [Nhóm học và thông báo](docs/community.md) · [Chuỗi ngày học](docs/streaks.md)
- [OpenRouter dự phòng cho câu trả lời](docs/chat-fallback.md) · [OpenRouter cho cả pipeline](docs/openrouter.md)
- [Kiểm tra bảo mật, RLS và dependency](docs/security-checks.md) · [Rà soát bảo mật](docs/security-review.md)

[Giấy phép GNU GPL v3](LICENSE)
