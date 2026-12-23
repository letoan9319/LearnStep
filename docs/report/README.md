# Bộ nguồn LaTeX Báo cáo Học phần Dự án — Mô hình SLM chuyên miền (Demo LearnStep)

Thư mục `docs/report/` chứa toàn bộ mã nguồn LaTeX, sơ đồ hệ thống và biểu đồ thực nghiệm sẵn sàng tải lên **Overleaf** (hoặc biên dịch cục bộ bằng TeX Live / MiKTeX) theo chuẩn mẫu báo cáo của Trường Đại học Công nghệ -- ĐHQGHN.

## Cấu trúc thư mục

- `main.tex`: Tệp gốc cấu hình trang, font tiếng Việt, bảng biểu, macro khung ảnh chụp màn hình và ghép toàn bộ các chương.
- `chapters/00-frontmatter.tex`: Trang bìa khung viền đen, trang Ý kiến đánh giá, Lời cảm ơn và Tổng quan.
- `chapters/01-gioi-thieu.tex`: Chương 1 -- Đặt vấn đề, mục tiêu nghiên cứu SLM chuyên miền, câu hỏi nghiên cứu và tiến trình phát triển.
- `chapters/02-co-so-ly-thuyet.tex`: Chương 2 -- Cơ sở lý thuyết (SLM/GGUF, Reasoning Distillation & QLoRA, RAG lai, VLM/OCR/MinerU và kiến trúc demo).
- `chapters/03-thiet-ke-va-trien-khai.tex`: Chương 3 -- Phần chính về chưng cất DeepSeek, QLoRA Qwen3.5-4B, điều khiển suy luận SLM (RAG lai, Socratic, Vision OCR, Search Engine) và phần demo mở rộng LearnStep (kèm 6 ảnh chụp giao diện thực tế).
- `chapters/04-thuc-nghiem-va-danh-gia.tex`: Chương 4 -- Thực nghiệm mô hình SLM SFT v2 (smoke test, held-out, 30-case), tối ưu P0/P1, độ trễ/VRAM 6 GB và kiểm thử tích hợp demo (410 test).
- `chapters/05-ket-luan.tex`: Chương 5 -- Kết luận, hạn chế và hướng phát triển.
- `chapters/99-tai-lieu-tham-khao.tex`: 15 tài liệu tham khảo định dạng IEEE.
- `figures/`: 14 sơ đồ hệ thống từ `docs/diagrams/` và 3 biểu đồ thống kê thực nghiệm (`chart-*.png`).
- `figures/screenshots/`: Thư mục chứa logo UET và 6 ảnh chụp giao diện thực tế (`ui-01-overview.png` đến `ui-06-admin-knowledge.png`).
- `generate_charts.py`: Script Python tạo lại 3 biểu đồ từ dữ liệu thực trong `.evaluation/`.
- `build.ps1`: Script PowerShell biên dịch trực tiếp `main.tex` ra `main.pdf` trên máy cá nhân qua `xelatex`.

## Biên dịch trực tiếp trên máy cá nhân (TinyTeX / XeLaTeX)

Máy đã cài đặt sẵn **TinyTeX** tại `%APPDATA%\TinyTeX` (và thêm vào `PATH` của người dùng). Từ thư mục gốc repository, chạy một lệnh trong PowerShell để tạo lại `docs/report/main.pdf`:

```powershell
.\docs\report\build.ps1
```

Script tự động tìm `xelatex`, chạy 3 lượt biên dịch để ổn định Mục lục, Danh sách hình/bảng, tham chiếu chéo và tự dọn tệp tạm sau khi hoàn tất (thêm `-KeepAux` nếu muốn giữ lại `main.log` và các tệp phụ).

## Hướng dẫn biên dịch trên Overleaf

1. Nén toàn bộ thư mục `docs/report/` thành một tệp `.zip` (bên trong gồm `main.tex`, `chapters/`, `figures/`).
2. Đăng nhập Overleaf, chọn **New Project -> Upload Project** và tải tệp `.zip` lên.
3. Trong mục **Menu -> Compiler**, chọn **XeLaTeX** (khuyến nghị để hiển thị tiếng Việt sắc nét với font `TeX Gyre Termes`; `pdfLaTeX` mặc định cũng tương thích nhờ cấu hình `iftex` + `T5`).
4. Mở phần đầu tệp `main.tex` để điền thông tin giảng viên và nhóm 2 sinh viên vào các macro:
   - `\TenDeTai`, `\GiangVienHuongDan`, `\HoTenSVMot`, `\MaSVMot`, `\LopSVMot`, `\HoTenSVHai`, `\MaSVHai`, `\LopSVHai`, `\DiaDiemNam`.
5. Ảnh logo Trường ĐH Công nghệ đã được đặt tại `figures/screenshots/logo-uet.jpg` và chèn trực tiếp ở `chapters/00-frontmatter.tex`.

## Ảnh chụp giao diện thực tế

Trong `chapters/03-thiet-ke-va-trien-khai.tex`, 6 ảnh chụp giao diện thực tế trong `figures/screenshots/` đã được chèn trực tiếp vào các hình từ `fig:ui-overview` đến `fig:ui-admin-knowledge`:
- `ui-01-overview.png`
- `ui-02-study-chat.png`
- `ui-03-document-repo.png`
- `ui-04-learning-plan.png`
- `ui-05-study-groups.png`
- `ui-06-admin-knowledge.png`

Macro `\screenshotplaceholder` vẫn được giữ trong `main.tex` để phục vụ khi cần tạo khung chờ cho các hình bổ sung sau này.

## Tạo lại biểu đồ thống kê

Từ thư mục gốc repository:

```powershell
python docs/report/generate_charts.py
```
