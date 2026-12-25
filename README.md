# LearnStep

LearnStep is a Vietnamese-first, multi-discipline AI Socratic tutoring and self-study platform designed for university and high-school learners across Mathematics, Physics, Computer Science, AI, Engineering, Economics, Languages, and custom uploaded course materials.

Instead of handing out direct homework answers, LearnStep guides learners step by step through structured Socratic scaffolding, grounded in curriculum textbooks and personal documents with exact page citations, interactive Manim-style math/physics visualizations, GPU-accelerated explainer videos, spaced-repetition flashcards, and collaborative course sections.

Live deployment: [LearnStep Production](https://learnstep-gamma.vercel.app)

![Pixel illustration of a learner studying with the LearnStep AI tutor](docs/images/learnstep-tutor.webp)

---

## Key Features

### 1. Socratic AI Tutor, Hybrid Routing & Prompt Hardening
- **Multi-stage Socratic Scaffolding (L1–L4):** Explains concepts concisely while enforcing step-by-step hints for exercises, homework, proofs, and multiple-choice questions — stopping before the decisive final computation and offering analogous worked examples with different numbers when a learner is stuck.
- **Direct Serverless Chat + Local Worker Fallback:** Text and direct image questions (PNG/JPEG/WebP up to 3 MB, sent natively alongside the prompt) run serverless via the Deploy.com API (`deepseek-ai/deepseek-v4.1-flash-1214`, configurable reasoning effort) without requiring a local worker online. When the local worker is active, it handles full hybrid RAG (Qdrant + PostgreSQL + SearXNG/Wikipedia), document ingestion, and video rendering with automatic circuit-breaker fallback to local Ollama (`qwen3.5:4b-q4_K_M`).
- **Hybrid Cascade Chat Router:** Zero-latency deterministic Tier-0 rules handle greetings, out-of-scope rejections, direct prompt-exfiltration/jailbreak blocks, and RAG skipping with 0 LLM calls and no quota charge; ambiguous queries escalate to a low-cost Tier-1 System-1 JSON classifier.
- **Anti-Answer-Leakage & Anti-Prompt-Injection Defense:** Implements Instruction Hierarchy, XML Spotlighting (`<student_input>`, `<reference_documents trust="untrusted_data">`, `<image_ocr>`), reserved-tag sanitization, bare-guess anti-oracle enforcement (requiring reasoning steps before confirming a naked option/number guess), strict structured-template boundary gating, and a two-tier Anti-Spoiler Gate v2 detecting `\boxed{...}`, option elimination, and same-number analogous spoofing.
- **Chat Quotas & Session Controls:** Multi-window chat rate limits (1 req/5s burst, 50 req/5h, 100 req/day; exempt for structured study tools and Tier-0 instant replies) with a compact 5h/daily quota bar, live server status indicator, stop/resume streaming, pinned/renamed conversations, and expiring Temporary Chat.

### 2. Study Studio, Interactive Visuals & Explainer Video Pipeline
- **Resizable Studio Panel:** Docked beside chat with collapsible left/right sidebars to generate:
  - **Explainer Videos (MP4):** Automated script-to-video pipeline ([`services/video_pipeline`](services/video_pipeline)) using LLM scene generation, Manim animations, VieNeu-TTS on CUDA (with Edge-TTS and gTTS fallbacks), FFmpeg NVENC hardware encoding, Light/Dark video themes, synchronized seek/fullscreen player, and closing outro.
  - **Flashcards:** Single-batch generation up to 50 cards with Easy/Medium/Hard difficulty effort scaling, KaTeX math normalization, Cloze deletions, 3D flip board, and Leitner/FSRS review with confidence tracking.
  - **Quizzes & Tree Mind Maps:** Difficulty-calibrated multiple-choice tests (revealing answers after submission) and hierarchical tree-layout mind maps available both in Chat and directly inside the Document Library.
- **Manim-Style Interactive Visual Stage:** Renders validated `learnstep-visual` and `study-card` blocks inline for 1D function plots (`plot` with interactive parameter sliders), 2D/3D contour & gradient fields (`contour`), 2x2 linear transformations (`transform2d`), parametric trajectories (`parametric`), force/coordinate vectors (`vector`), and concept diagrams (`concept`).

### 3. Document Repository & Page-Anchored Reading
- **Three-Tier Material Scope:** Separates Shared University Library, Course Section Materials (uploaded by lecturers, organized by study week and tags), and Personal Uploads (PDF/DOCX up to 20 MB, 20 files/account, up to 5 documents per query).
- **Whole-Book Originals & Citations:** Multi-part textbooks are served as unified original PDFs (`document_originals`) with absolute page citations (`[S1]`–`[S5]`), extracted textbook figures (`document_figures`), page-anchored collaborative annotations (`document_annotations`), and pending-ingest queuing when the local worker is offline.

### 4. Guided Courses, Self-Study & Metacognitive Tools
- **Guided Course Paths:** Structured chapter/lesson progression featuring entrance diagnostic placement exams, AI-generated 20-question mastery exams (weighted Easy/Medium/Hard, 70% passing threshold, server-graded), and lecturer-uploaded MP4 lecture videos streamed via Cloudflare R2.
- **Self-Study Workspace:** Modular modal-driven tools including AI-assisted Notes (extract, polish, summarize), Interleaved Practice across chapters, Feynman Technique explanation grading, Focus (Pomodoro) sessions, Exam Target planning, Streak Freeze/Recover, mistake analytics, and exports to Anki CSV, Markdown, and printable A4 KaTeX cheat-sheets.

### 5. Course Sections, Study Groups, Direct Messages & RBAC
- **Four-Role RBAC:** `learner`, `lecturer` (course section management, lesson videos, weekly materials, assignments & grading), `content_manager` (shared library curation at `/admin/knowledge`), and `admin` (user/role administration, R2 storage governance at `/admin`, course management at `/admin/course`).
- **Classroom & Community Collaboration:** Course Sections with join codes, class roles (monitor, vice monitor), announcements, assignments/submissions/grading, and anonymized class insights; Study Groups and 1-on-1 Direct Messages supporting replies, edits, soft-deletes, any-member pinning, reactions, image sharing, custom **Steppy** mascot & sticker packs, shared learning plans/flashcard decks, and message-only grouped notifications showing exact source provenance.

![Pixel illustration of learners collaborating in a LearnStep study group](docs/images/learnstep-study-group.webp)

---

## System Architecture

```mermaid
flowchart LR
  Browser["Browser Client (Next.js App Router, KaTeX, Visual Stage)"]
  WebAPI["Vercel / Next.js 16 API (apps/web/src/features/*)"]
  DeployAPI["Deploy.com LLM API (DeepSeek v4.1 Flash)"]
  Supabase["Supabase (Auth, PostgreSQL + RLS/RPC, PGMQ)"]
  R2["Cloudflare R2 (PDFs, Figures, Videos — 90% Free-Tier Cap)"]
  Worker["Local Python Worker (services/worker — Multi-Lane)"]
  Qdrant["Qdrant Vector Store (BGE-M3 1024-dim)"]
  LocalAI["Local Models (Ollama Qwen 3.5 4B / BGE-M3 + MinerU OCR)"]
  VideoPipe["GPU Video Pipeline (Manim + VieNeu-TTS CUDA + FFmpeg NVENC)"]

  Browser -->|"HTTPS + SSR Cookies"| WebAPI
  Browser -->|"Presigned SigV4 Upload/Stream"| R2
  WebAPI -->|"Tier-0/1 Router + Direct Chat + Anti-Spoiler"| DeployAPI
  WebAPI -->|"Authenticated RPC + RLS"| Supabase
  WebAPI -->|"SigV4 Signing + Quota Check"| R2
  Worker -->|"PGMQ Lease + Heartbeat"| Supabase
  Worker -->|"Hybrid Vector Search"| Qdrant
  Worker -->|"Primary Chat"| DeployAPI
  Worker -->|"Circuit-Breaker Fallback + Embeddings + OCR"| LocalAI
  Worker -->|"Download/Upload Assets"| R2
  Worker -->|"Video Jobs"| VideoPipe
```

### Component Breakdown

| Component | Path | Responsibility |
| --- | --- | --- |
| **Web & API** | [`apps/web`](apps/web) | Next.js 16.5 (React 19.3, TypeScript 7.1, Tailwind CSS 4.3, KaTeX 0.19) with modular domain handlers under `src/features/` (`account`, `admin`, `classroom`, `community`, `course`, `documents`, `studio`, `study-tools`, `tutor-chat`), deployed on Vercel |
| **Database & Queue** | [`supabase`](supabase) | Supabase Auth, PostgreSQL schema with **55 migrations**, strict Row-Level Security (RLS), `SECURITY DEFINER` RPCs with ownership checks, and PGMQ durable job queue |
| **Object Storage** | Cloudflare R2 / Supabase Storage | Presigned SigV4 uploads/downloads for PDFs, figures, and MP4 videos with server-enforced 90% free-tier caps (9 GB storage, 900k Class A, 9M Class B ops) |
| **RAG & Job Worker** | [`services/worker`](services/worker) | Python 3.12 (`uv`) multi-lane consumer (`fast`, `ingest`, `video` with GPU slot semaphore), PyMuPDF 2.3 + MinerU OCR, Qdrant hybrid retrieval, Deploy.com primary + Ollama local fallback, feature flags, and OTLP telemetry |
| **Video Pipeline** | [`services/video_pipeline`](services/video_pipeline) | Standalone and worker-integrated GPU explainer video engine using Manim, PyTorch 2.14 (`cu130`), VieNeu-TTS 3.9, Transformers 5.27, Edge-TTS/gTTS fallbacks, and FFmpeg (`h264_nvenc`) |

For deep dives, see [Architecture & API](docs/architecture.md) and [System Diagrams (`docs/diagrams/`)](docs/diagrams/README.md).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend & API** | Next.js 16.5, React 19.3, TypeScript 7.1, Tailwind CSS 4.3, KaTeX 0.19, `react-markdown`, `pdf-lib`, Zod 4.6 |
| **Data & Storage** | Supabase (Auth, PostgreSQL, PGMQ), Qdrant (BGE-M3 vectors), Cloudflare R2 (S3-compatible SigV4) |
| **AI & Media** | Deploy.com (`deepseek-ai/deepseek-v4.1-flash-1214`), Ollama (`qwen3.5:4b-q4_K_M`, `bge-m3`), OpenRouter (optional), MinerU OCR, PyMuPDF 2.3, Manim, PyTorch 2.14 (CUDA 13.0), VieNeu-TTS 3.9, FFmpeg NVENC |
| **Testing & Quality** | Vitest 5.1, PGlite 0.6 (embedded PostgreSQL migration/RLS tests), Pytest 9, Ruff, GitHub Actions, CodeQL, Gitleaks, Bandit, pip-audit, npm audit, zizmor |

---

## Repository Structure

```text
LearnStep/
├── apps/web/                     # Next.js 16 web app, UI components, core engines & modular API features
│   └── src/
│       ├── app/                  # App Router pages (/study, /auth, /admin, /api/[[...path]])
│       ├── components/           # Chat, Studio, MindMap, Visual Stage, Study Groups, Course Sections
│       ├── core/                 # Router, Socratic stage, Deploy client, FSRS/Leitner, exports, flags
│       └── features/             # Domain API handlers (tutor-chat, studio, classroom, community, ...)
├── services/
│   ├── worker/                   # Python multi-lane RAG, OCR, figure extraction & job worker
│   └── video_pipeline/           # Manim + VieNeu-TTS CUDA + FFmpeg explainer video generator
├── supabase/migrations/          # 55 PostgreSQL migrations (schema, RLS, RPCs, PGMQ, quotas)
├── tests/                        # Embedded PGlite database, community, security & feature-flag test suites
├── scripts/                      # PowerShell local/production launcher & model registration utilities
├── docs/                         # Architecture specs, 14 PlantUML/SVG diagrams, LaTeX report & runbooks
└── .github/                      # CI, CodeQL, Gitleaks/Bandit/audit security checks & issue sync bot
```

---

## Quick Start

### Prerequisites
- **Node.js >= 22** (npm workspaces)
- **Python 3.12+** and **[`uv`](https://docs.astral.sh/uv/)** (for worker and video pipeline)
- **Docker Desktop** and **Ollama** (required for full local mode or local worker embeddings/fallback)
- Optional for GPU video rendering: NVIDIA GPU with CUDA driver, FFmpeg (`h264_nvenc`), and LaTeX/TinyTeX (`latex`, `dvisvgm`)

### Environment Configuration
Copy [`.env.example`](.env.example) to `.env` at the repository root (unified root `.env` is automatically read by `apps/web`, `services/worker`, and `services/video_pipeline` when service-specific `.env` overrides are absent). Never commit real `.env` files or credentials.

- Web template: [`apps/web/.env.example`](apps/web/.env.example)
- Worker template: [`services/worker/.env.example`](services/worker/.env.example)
- Video pipeline guide: [`services/video_pipeline/README.md`](services/video_pipeline/README.md)

### Launch Modes (Windows PowerShell)

Run from the repository root:

| Goal | Command | URL |
| --- | --- | --- |
| Start full Local stack (Docker Supabase + Qdrant + Ollama + Worker + Web) | `.\scripts\start-learnstep.ps1 -Mode Local` | [http://127.0.0.1:3000/study](http://127.0.0.1:3000/study) |
| Connect local Worker + GPU Video Pipeline to Production Cloud | `.\scripts\start-learnstep.ps1 -Mode Production` | [https://learnstep-gamma.vercel.app/study](https://learnstep-gamma.vercel.app/study) |

- Local mode boots Docker Supabase (applying all 55 migrations), Qdrant, Ollama, the Python worker, and the Next.js dev server (`-Port 3001` to change web port; `-RestartLocalDatabase` to reset local DB ports). Supabase Studio runs on `http://127.0.0.1:54323` and Mailpit inbox on `http://127.0.0.1:54324`.
- Production mode connects your local worker to Supabase Cloud (Session pooler port `5432`), Qdrant Cloud, and Cloudflare R2 for PDF/DOCX indexing, MinerU OCR, and GPU video rendering. Note that text and image chat continue working directly on Vercel via Deploy.com even when the local worker is offline.

#### Troubleshooting a Stale Local Worker
If an old worker process holds the PostgreSQL session advisory lock, stop it and relaunch:

```powershell
Get-CimInstance Win32_Process |
  Where-Object { $_.Name -in @('uv.exe','learnstep-worker.exe','python.exe') -and $_.CommandLine -match 'study_worker|learnstep-worker' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

.\scripts\start-learnstep.ps1 -Mode Production
```

### Worker & Video Pipeline Utilities

```powershell
# Register unified original PDFs for multi-part textbooks (from services/worker)
uv run --env-file .env python -m study_worker.register_originals "<originals-dir>" [--apply]

# Backfill extracted figures for indexed PDFs (from services/worker)
uv run --env-file .env python -m study_worker.backfill_figures

# Verify FFmpeg, LaTeX, Manim, VieNeu CUDA and LLM configuration (from services/video_pipeline)
uv run learnstep-video doctor
```

---

## Testing & Verification

```powershell
# Install workspace dependencies
npm ci

# Web unit tests (Vitest) + embedded PostgreSQL RLS/RPC tests (PGlite)
npm test
npm run typecheck
npm run build

# Python RAG worker tests and linting
Set-Location services/worker
uv sync --frozen --python 3.12
uv run pytest
uv run ruff check src tests

# Explainer video pipeline tests
Set-Location ..\video_pipeline
uv sync --frozen
uv run pytest
```

Current verified test coverage across suites: **332** web Vitest tests, **66** embedded PostgreSQL RLS/RPC tests, **214** worker Pytest tests, **54** video pipeline Pytest tests, and **6** CI security-bot script tests.

---

## Security & CI/CD

Every push and pull request runs automated verification in `.github/workflows/`:
- **Verify MVP (`ci.yml`):** Web unit/DB tests, TypeScript typecheck, production webpack build, worker Pytest, and Ruff lint.
- **Security Checks (`security.yml`):** Gitleaks secret history scanning, `npm audit --audit-level=high`, `pip-audit --strict --require-hashes` on frozen worker locks, Bandit Python static security analysis, and `zizmor` GitHub Actions hardening checks.
- **CodeQL (`codeql.yml`):** Static security analysis for JavaScript/TypeScript and Python.
- **Automated Scan Issue Bot (`auto-issue-scanner.yml`):** Synchronizes scanner findings into deduplicated GitHub Issues and auto-closes them once resolved.
- **Data Isolation:** All user tables enforce PostgreSQL RLS (`auth.uid()`), server-side RPC ownership checks, private storage buckets with SigV4 short-lived URLs, and server-side feature flags with optional OTLP/Sentry/PostHog observability hooks.

---

## Documentation

- [System Architecture & API Reference](docs/architecture.md) · [RAG Pipeline Technique Relationships](docs/technique-relationships.md)
- [System Diagrams (`docs/diagrams/`)](docs/diagrams/README.md): 14 PlantUML/SVG diagrams covering deployment, components, ERD, upload/RAG/publication flows, and model distillation
- [Academic Project Report (`docs/report/`)](docs/report/README.md): XeLaTeX source (`docs/report/build.ps1`) and compiled report [`main.pdf`](docs/report/main.pdf)
- [Vercel, Supabase Cloud, Cloudflare R2 & Worker Deployment](docs/deployment.md)
- [Document Repository, Originals, Citations & RBAC](docs/document-repository.md)
- [Study Workspace](docs/workspace.md) · [Learning Plans](docs/learning-plans.md) · [Community & Notifications](docs/community.md) · [Study Streaks](docs/streaks.md)
- [RAG Evaluation & Benchmarks](docs/evaluation.md)
- [Chat Fallback](docs/chat-fallback.md) · [OpenRouter Pipeline](docs/openrouter.md)
- [Security Checks](docs/security-checks.md) · [Security Review](docs/security-review.md)

---

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
