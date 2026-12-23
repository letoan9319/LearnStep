# Giao diện API và dữ liệu

## Quyền truy cập

API xác thực cookie Supabase SSR bằng `getUser()`. RLS và các hàm PostgreSQL
kiểm tra quyền bằng `auth.uid()`. Trình duyệt không được ghi trực tiếp
`messages`, `jobs`, chunks hoặc nhận việc từ hàng đợi.

Trang `/admin/knowledge` đọc vai trò `content_manager` của người đăng nhập.
Server Action gọi RPC bằng phiên của người dùng. Hàm nội bộ kiểm tra lại vai trò
trong transaction, kiểm tra tài liệu thuộc người công bố và đã sẵn sàng, rồi
cập nhật kho chung và ghi nhật ký. [Cấp quyền quản lý kho](document-repository.md#quản-lý-kho-chung)

Storage private. API dùng service-role key để cấp upload token sau RPC kiểm tra quota. Upload không cho ghi đè; complete kiểm tra dung lượng/MIME trong Storage, worker kiểm tra chữ ký và nội dung thực tế. Biết tên file hoặc UUID không đủ để lấy nguồn của người khác.

Worker dùng kết nối PostgreSQL đặc quyền để nhận queue; mọi truy vấn tài liệu và Qdrant đều ràng buộc chủ sở hữu. Payload Qdrant là locator, không phải nguồn tin cậy: worker đọc lại chunk và quyền từ PostgreSQL trước khi dùng. Không có Qdrant key ở trình duyệt.

## API

Tất cả các endpoint dưới đây yêu cầu đăng nhập. Body JSON, tối đa 16.000 byte được đọc ở API; file đi trực tiếp lên Storage.

| Method và đường dẫn | Body / kết quả |
|---|---|
| POST `/api/profile` | `{username}` -> username duy nhất của chủ phiên đăng nhập; HTTP 409 nếu trùng |
| GET `/api/status` | `{online, activeChat: {id, conversation_id} \| null}` |
| GET `/api/streak` | Chuỗi hiện tại, kỷ lục, tổng ngày học và lịch 7 ngày của chủ phiên đăng nhập |
| POST `/api/documents/upload-intent` | `{name, size, subject, key}` -> `{document, upload: {path,token,signedUrl} \| null}` |
| POST `/api/documents/:id/complete` | `{key}` -> job, HTTP 202 |
| POST `/api/documents/:id/retry` | `{key}` -> job, HTTP 202 |
| DELETE `/api/documents/:id` | `{key}` -> cleanup job, HTTP 202 |
| GET `/api/documents` | Danh sách tài liệu chưa deleted của người dùng |
| GET `/api/documents/:id`, GET `/api/documents/:id/file` | Chi tiết và liên kết đọc tài liệu được phép |
| GET `/api/knowledge` | Danh mục tài liệu đã công bố |
| POST `/api/conversations` | `{key}` -> `{id}`; key đồng thời là conversation UUID |
| GET `/api/conversations` | 100 hội thoại mới nhất |
| GET `/api/conversations/:id/messages` | Messages theo sequence, kèm `message_sources` đã hoàn tất |
| POST `/api/conversations/:id/messages` | `{question, documentIds, key}` -> job, HTTP 202 |
| GET `/api/jobs/:id` | Status, attempts, timestamps, error an toàn để hiển thị |
| GET `/api/sources/:id` | `{available,content,url,...metadata}`; PDF URL có hiệu lực 120 giây |
| GET, POST `/api/learning-plans` | Đọc, tạo hoặc cập nhật kế hoạch của tài khoản, có kiểm tra revision |
| DELETE `/api/learning-plans/:id` | Xóa kế hoạch thuộc tài khoản hiện tại |
| GET `/api/cards?plan=`, `/api/cards/due`, `/api/cards/summary` | Thẻ của một kế hoạch, thẻ đến hạn hôm nay và số liệu theo kế hoạch |
| POST `/api/cards`, POST/DELETE `/api/cards/:id`, POST `/api/cards/:id/review` | Thêm thẻ theo lô, sửa hoặc xóa thẻ, ghi kết quả ôn theo lịch Leitner |
| GET `/api/practice?plan=`, POST `/api/practice`, DELETE `/api/practice/:id` | Lịch sử luyện tập của kế hoạch, ghi một lần làm đề (máy chủ tự chấm), xóa một lần làm |
| GET `/api/course?subject=` | Danh sách bài đã công bố và tiến độ của người học trong môn |
| GET `/api/course/lessons/:lessonId` | Bài giảng đã công bố, câu hỏi không kèm đáp án |
| POST `/api/course/lessons/:lessonId/submit`, `/complete` | Chấm bài kiểm tra ở máy chủ hoặc hoàn thành bài chưa có câu hỏi |
| GET, POST `/api/course/manage` | Người quản lý nội dung đọc toàn bộ bài (gồm nháp) và lưu hoặc công bố bài giảng |
| `/api/groups`, `/api/notifications` | [API nhóm học và thông báo](community.md#api) |
| GET `/api/flags` | Trả kết quả feature flags và lý do đánh giá của chính người đăng nhập (không lộ allow/deny list) |
| GET `/api/admin/flags`, PATCH `/api/admin/flags/:key` | Quản trị viên xem thống kê 24h, bật/tắt, chỉnh rollout/targeting/auto kill-switch hoặc khôi phục cờ |
| GET `/api/admin/observability?hours=` | Quản trị viên xem sức khỏe worker, hàng đợi PGMQ, API/provider latency và sự kiện gần đây |
| GET `/api/admin/traces/:traceId` | Quản trị viên tra cứu chuỗi sự kiện xuyên tầng theo W3C `trace_id` |

`key` là UUID idempotency: giữ nguyên khi thử lại cùng yêu cầu, đổi khi nội dung thay đổi. API trả `{error: string}` và mã HTTP 400/401/403/404/409/413/429/503 phù hợp. Các lỗi dịch vụ nội bộ trả thông báo chung.

Môn học: `calculus`, `linear-algebra`, `physics`. Hỏi tối đa 2.000 ký tự, chọn 1–5 document UUID riêng biệt. API không nhận user ID từ client.

## Trạng thái và tính nhất quán

[Streak](streaks.md) được ghi trong transaction hoàn tất job chat có nguồn bằng
trigger PostgreSQL; ngày theo `Asia/Ho_Chi_Minh`, khóa duy nhất theo user/ngày.
Client chỉ đọc qua RLS/RPC, không được tự cộng ngày hoặc gửi đồng hồ để tính chuỗi.

- Tài liệu: `uploading -> queued -> processing -> ready`, lỗi sang `failed`; retry tăng `index_version`. Xóa chuyển ngay sang `deleting`, sau cleanup mới `deleted`.
- Job: `queued -> running -> completed/failed`; lỗi tạm thời quay về `queued`, tối đa 3 lượt xử lý. Queue và bản ghi job được tạo trong một transaction.
- Message assistant: `queued -> generating -> completed`; lỗi tạm thời `interrupted`, lỗi kết thúc `failed`. Lượt retry làm trống nội dung cũ, không nối hai câu trả lời.
- Session advisory lock cho phép một consumer AI trên toàn database; token lease ngăn lượt cũ ghi sau khi job được nhận lại. Heartbeat gia hạn lease mỗi 15 giây.
- Vector ID là UUID ổn định theo document/version/ordinal. Upsert và cleanup có thể chạy lại. Partial vectors không được dùng nếu tài liệu chưa ready hoặc không còn đúng index version.
- Khi publish chunk/câu trả lời, worker khóa job và tài liệu trong transaction, kiểm tra lại phiên bản/trạng thái. Xóa không thể bị một job cũ ghi đè thành ready.
- Xóa vật lý file/chunk/vector là eventual consistency; document `deleting` đã bị loại khỏi quyền đọc nguồn và retrieval. URL đọc đã cấp trước đó vẫn có thể dùng đến khi hết hạn hoặc file bị xóa.
- Giữ tombstone tài liệu và metadata trích dẫn để lịch sử báo nguồn đã mất; không giữ nội dung chunk sau cleanup.
- Signed upload URL của Storage có thể sống lâu hơn yêu cầu xóa. API chỉ cấp lại trong giờ đầu; worker quét lại file của tombstone đến hết thời hạn token và thực hiện một lượt dọn cuối sau đó, kể cả khi worker từng offline.

Không coi PGMQ là exactly-once cho toàn bộ side effect. Worker xử lý theo hướng có thể nhận lại, kết hợp idempotency, visibility timeout và kiểm tra trước khi publish.

## RAG

Chia tối đa khoảng 500 token Qwen/tokenizer với overlap 80; giữ biên trang PDF và vị trí đoạn DOCX. Dense embedding BGE-M3 1024 chiều, cosine. Query lấy top 8 với bộ lọc user/document/version; loại trùng, chọn tối đa 5 đoạn trong ngân sách đầu vào 2.900 token, dành chỗ cho chat template và tối đa 768 token đầu ra.

Lịch sử dùng tối đa 6 message hoàn tất, giới hạn 450 token; một phần câu hỏi trước được thêm vào truy vấn embedding cho câu hỏi tiếp nối. Chưa có query rewriting hoặc hybrid search trong MVP.

Backend tùy chọn `AI_PROVIDER=openrouter` gọi NVIDIA free cho cả embedding và chat,
thêm rerank khi có `RERANK_MODEL`. Worker chỉ cần CPU để parse/chia đoạn/điều phối;
vẫn dùng hàng đợi và session lock. Kích thước embedding được phát hiện từ API,
collection tách theo model/chiều và tài liệu lưu embedding profile cùng collection.
Chat từ chối profile cũ; cleanup dùng namespace đã lưu với bộ lọc owner/document.
Rerank diễn ra sau khi xác thực candidate từ PostgreSQL, chỉ sắp xếp canonical rows.
Nguồn trả về bởi provider không được tin cậy. Xem [cấu hình, giới hạn và dữ liệu gửi đi](openrouter.md).

`AI_PROVIDER=ollama` kết hợp `CHAT_FALLBACK_PROVIDER=openrouter` giữ nguyên BGE,
collection và profile embedding. Worker thử local cho từng câu hỏi, chỉ khởi tạo
client OpenRouter khi sinh câu trả lời thất bại; không probe embedding API/rerank.
Nếu luồng local đã có token, callback kiểm tra lại lease/tài liệu và xóa partial
trước khi gọi API. Lưu `messages.generation_provider` khi hoàn tất; reset ở retry.
Mất worker hoặc BGE không thuộc phạm vi chat fallback. Xem [cấu hình fallback](chat-fallback.md).

Các nguồn được đặt nhãn S1–S5. Nguồn bịa hoặc không có trích dẫn hợp lệ sẽ chuyển câu trả lời về thông báo thiếu bằng chứng. Việc nhãn tồn tại không chứng minh suy luận đúng; đánh giá thủ công kiểm tra nội dung và sự hỗ trợ của nguồn.

## Feature Flags, Giám sát và Truy vết (Observability)

### Cấu trúc module theo tính năng

- **Web API Gateway:** `apps/web/src/app/api/[[...path]]/route.ts` chỉ đảm nhiệm trích xuất/khởi tạo W3C `traceparent`, xác thực SSR, kiểm tra giới hạn body, định tuyến sang 9 feature modules trong `apps/web/src/features/` (`admin`, `account`, `study-tools`, `course`, `classroom`, `community`, `documents`, `tutor-chat`, `studio`), đo độ trễ, ghi lỗi `5xx` và gắn header `X-Trace-Id` + `traceparent`. Logic dùng chung nằm tại `apps/web/src/features/shared/api-context.ts`.
- **Web Client:** `apps/web/src/components/feature-flag-provider.tsx` nạp snapshot SSR từ `/study`, làm mới nền qua `GET /api/flags` và cung cấp `useFeatureFlag`, `<FeatureGate>`, `<FeatureUnavailableNotice>`. `apps/web/src/core/workspace-api.ts` chỉ tự động retry 1 lần cho `GET` hoặc mutation có khóa idempotency `key`, đồng thời giữ `traceId` trên `WorkspaceApiError`.
- **Python Worker:** Tách `services/worker/src/study_worker/observability/` (`tracing.py`, `flags.py`, `telemetry.py`) và `services/worker/src/study_worker/runtime/` (`lanes.py`, `flusher.py`), vẫn giữ nguyên các export tương thích trong `main.py`.

### Control Plane Feature Flags

- Toàn bộ bảng điều khiển nằm trong `app_private.feature_flags` (bật RLS, thu hồi toàn bộ quyền truy cập trực tiếp từ `public`, `anon`, `authenticated`), khởi tạo sẵn 13 cờ thuộc 3 nhóm: `ops_kill_switch` (`ops.direct_deploy_chat`, `ops.chat_web_search`, `ops.question_image_ocr`, `ops.studio_video`, `ops.r2_uploads`, `ops.course_ai_exam`), `release` (`feature.study_studio`, `feature.document_annotations`, `feature.course_diagnostic`, `feature.learning_insights`, `feature.study_groups`, `feature.direct_messages`), và `permission` (`feature.course_sections`).
- **Thứ tự ưu tiên đánh giá:** `ENV_OVERRIDE` (`FEATURE_FLAGS_OVERRIDE` hoặc `FEATURE_FLAG_<KEY>`) -> `FALLBACK_DEFAULT` -> `AUTO_KILL_SWITCH` -> `DISABLED` -> `DENY_LIST` -> `ALLOW_LIST` -> `ROLE_MISMATCH` -> rollout `%`.
- **Băm xác định liên ngôn ngữ:** `app_private.flag_rollout_bucket` (PostgreSQL `pg_catalog.sha256`), `computeRolloutBucket` (TypeScript) và `compute_rollout_bucket` (Python) cùng lấy 4 byte đầu big-endian SHA-256 của `<flag_key>:<user_id>` rồi chia lấy dư `100`, bảo đảm cùng một người dùng luôn rơi vào cùng nhánh rollout trên cả 3 tầng.
- **Bộ đệm & an toàn:** Cả Web (`singleflight` + `stale-while-revalidate`) và Worker giữ cache L1 TTL `15s` và fail-open về mặc định khi DB không khả dụng. Khi `ops.direct_deploy_chat` bị tắt, chat văn bản/cấu trúc tự chuyển về hàng đợi PGMQ thay vì lỗi cứng.

### Telemetry Rollup, Auto Kill-Switch và Truy vết xuyên tầng

- **Lưu trữ & tự dọn TTL:** `app_private.telemetry_rollups` (gom lô theo phút, lưu `total_count`, `error_count`, `client_error_count`, `duration_sum_ms`, `duration_max_ms`, `duration_p95_ms`) và `app_private.telemetry_events` chỉ ghi qua RPC `service_role` `app_ingest_telemetry_batch()`. Chu kỳ bảo trì của worker tự dọn `telemetry_events` quá 7 ngày và `telemetry_rollups` quá 14 ngày.
- **Auto Kill-Switch chống thao túng:** Chỉ tính lỗi tầng máy chủ/provider (`error_count`); lỗi `4xx` (`client_error_count`) được loại khỏi cả tử số lẫn mẫu số (`greatest(0, total_count - client_error_count)`). Cờ chỉ tự ngắt khi đạt `auto_kill_min_samples` và vượt `auto_kill_threshold` trong cửa sổ trượt `auto_kill_window_minutes`, đồng thời ghi `trip_feature_flag` vào `app_private.admin_audit_log` và sự kiện `critical`.
- **W3C Trace Context:** Next.js API sinh/kế thừa `traceparent`, trả `X-Trace-Id` cho trình duyệt và gọi `app_attach_job_trace()` gắn `traceparent` vào `public.jobs.payload`. Worker gọi `extract_job_trace()` để kế thừa `trace_id` + `parent_span_id` trong log JSON và sự kiện lỗi. Quản trị viên tra cứu toàn tuyến tại `/admin` qua `GET /api/admin/traces/:traceId`.
- **Xuất dữ liệu chuẩn ngoài (tùy chọn, không cài thêm SDK):** Cả Web và Worker gửi bất đồng bộ **OTLP/HTTP JSON** (`/v1/logs`, `/v1/traces` theo OpenTelemetry Feature Flag Semantic Conventions: `feature_flag.key`, `feature_flag.variant`, `feature_flag.provider.name`); Web hỗ trợ thêm `SENTRY_DSN` (chỉ gửi `error`/`critical`) và `POSTHOG_API_KEY` khi được cấu hình.

### Quy ước thống nhất `.env` gốc

- Một tệp `.env` duy nhất ở gốc repository (mẫu tại `.env.example`) có thể dùng chung cho Web, Worker, Video Pipeline, Feature Flag override và Observability.
- `scripts/start-learnstep.ps1` mặc định đọc `.env` gốc cho `-Mode Local` (tự ghi đè endpoint DB/Qdrant về Docker local và đặt `PYTHON_DOTENV_DISABLED=1`) và ưu tiên `.env` gốc cho `-Mode Production` nếu có đủ cấu hình cloud (giữ fallback `services/worker/.env`).
- `apps/web/next.config.ts` nạp fallback `.env` gốc khi chạy local (bỏ qua trên Vercel hoặc khi `LEARNSTEP_SKIP_ROOT_ENV=1`) và không ghi đè biến đã đặt trong `apps/web/.env.local` hay môi trường shell. Lưu ý: nếu `.env` gốc chứa thông tin Production Cloud, luôn khởi động môi trường local bằng `.\scripts\start-learnstep.ps1 -Mode Local` để tránh kết nối nhầm vào Production.
