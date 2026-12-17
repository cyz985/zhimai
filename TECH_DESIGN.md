# 知脉（ZhiMai）技术设计文档

| 项目 | 内容 |
| --- | --- |
| 对应 PRD | `PRD.md` v0.1 |
| 形态 | Tauri 桌面应用（Rust 进程 + WebView 前端），本地 SQLite |
| 文档目的 | 说明技术选型、项目结构、数据模型、AI 调用流程、异常处理与三轮迭代落地方式 |
| 读者 | 本人开发、AI 编程助手（配合 `AGENTS.md`） |

---

## 1. 技术栈与选型

### 1.1 栈清单

| 层 | 选型 | 版本基线 | 理由 |
| --- | --- | --- | --- |
| 桌面壳 | Tauri 2.x | 2.0+ | 安装包小（~10MB 级）、Rust 侧可安全持有 API Key、可直连 SQLite |
| 前端框架 | React 18 + TypeScript 5 | 18.3 / 5.5+ | 课程指定；TS 保证三张表与 AI 返回值类型可控 |
| 构建 | Vite 5 | 5.x | 与 Tauri 官方模板一致，热更新快 |
| 样式 | Tailwind CSS 3.4 | 3.4 | 快速落地统一视觉规范，避免散落 CSS |
| 路由 | react-router-dom 6 | 6.x | 多页面跳转（含抽屉内子路由不需要） |
| 图谱 | d3-force（仅算布局）+ 手写 SVG 渲染 | 3.x | 节点 ≤ 30，SVG 足够；不引入重型图库，避免卡顿 |
| 数据库 | SQLite（rusqlite，bundled） | rusqlite 0.32 | 编译期自带 SQLite，用户机器无需额外依赖；SQL 与类型集中在 Rust 层 |
| HTTP | reqwest（rustls） | 0.12 | 只在 Rust 侧发请求，天然绕过 WebView CORS 限制 |
| 序列化 | serde / serde_json | 1.x | 命令参数与 AI JSON 契约 |
| 错误 | thiserror | 2.x | 错误分类驱动前端提示文案 |
| 图标 | lucide-react | 最新 | 线性图标，契合克制风格 |

不引入：Redux / Zustand / TanStack Query / ORM（Prisma、Drizzle）/ 组件库（Ant Design、MUI）。理由：状态与页面数量有限，自建 `AsyncState` + 少量 hook 足够；组件库会与统一视觉规范冲突。

### 1.2 关键架构决策

| 编号 | 决策 | 理由与影响 |
| --- | --- | --- |
| D1 | **所有网络请求与 API Key 只存在于 Rust 侧** | 前端 bundle 里的任何字符串都可能被解包读取；`VITE_` 前缀变量会被打进产物，**本项目禁止使用** |
| D2 | **所有数据库读写只经 Rust 命令**，前端不直接执行 SQL | 保证掌握度只有一处计算逻辑；避免前端拼 SQL；表结构变更集中在迁移文件 |
| D3 | **AI 返回结果必须在 Rust 侧通过 serde 反序列化并做范围校验**后才返回前端 | 模型输出不可信；脏数据会在写库前被拦下，不产生「格式错但已入库」的半坏状态 |
| D4 | **置信度分档在 Rust 判定**，返回 `tier: high / medium / low` | 前端只负责渲染，避免阈值在多处漂移 |
| D5 | **掌握度回写只有 `mastery::apply_signal` 一个函数** | 满足「三模块共享同一字段」的核心验收点 |
| D6 | 图片保存到应用数据目录，数据库只存相对路径 | 避免数据库膨胀；备份/导出时路径可解析 |
| D7 | 复习排期由代码计算，模型只负责出题 | 排期需要确定性与可解释性，不该交给模型 |

### 1.3 运行环境与数据位置

- 数据库：`D:\zhimai-data\zhimai.db`（首次启动自动从旧版 `%APPDATA%\com.zhimai.desktop\zhimai.db` 复制迁移）
- 图片：`%APPDATA%\com.zhimai.desktop\images\<uuid>.jpg`
- 配置：仅环境变量，不落盘明文 key
- 环境变量（Rust 启动时读取，`dotenvy` 仅开发期从项目根 `.env` 加载）：

| 变量 | 必填 | 默认值 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 是 | — |
| `DEEPSEEK_BASE_URL` | 否 | `https://api.deepseek.com` |
| `DEEPSEEK_MODEL` | 否 | `deepseek-chat` |
| `SILICONFLOW_API_KEY` | 是（图片流程） | — |
| `SILICONFLOW_BASE_URL` | 否 | `https://api.siliconflow.cn/v1/` |
| `SILICONFLOW_VL_MODEL` | 否 | `Qwen/Qwen3-VL-8B-Instruct` |

缺失时应用**仍可启动**，但所有 AI 入口禁用并在设置页说明缺失项。

---

## 2. 项目结构

```
zhimai/
├─ PRD.md
├─ TECH_DESIGN.md
├─ AGENTS.md
├─ .env.example                 # 只写键名与说明，绝不写真实值
├─ .gitignore                   # .env / *.db / node_modules / target / dist
├─ package.json
├─ vite.config.ts
├─ tailwind.config.ts
├─ tsconfig.json
├─ src/
│  ├─ main.tsx
│  ├─ App.tsx                   # 路由表
│  ├─ pages/
│  │  ├─ GraphPage.tsx          # P1 主界面
│  │  ├─ NoteImportPage.tsx     # P2
│  │  ├─ NoteReviewPage.tsx     # P3
│  │  ├─ KnowledgeDetailPage.tsx# P4
│  │  ├─ MistakeNewPage.tsx     # P5
│  │  ├─ MistakeMatchPage.tsx   # P6 三档界面
│  │  ├─ DiagnosePage.tsx       # P7
│  │  ├─ ReviewPage.tsx         # P8
│  │  └─ SettingsPage.tsx       # P9
│  ├─ components/
│  │  ├─ graph/                 # GraphCanvas, GraphNode, GraphEdge, Legend
│  │  ├─ cards/                 # KnowledgeCardDraft, MistakeCard, MasteryBadge
│  │  ├─ feedback/              # EmptyState, ErrorState, InlineError, OfflineBanner, LoadingBlock
│  │  └─ layout/                # PageShell, Drawer, PageHeader
│  ├─ features/
│  │  ├─ notes/                 # useNoteImport, useCardDrafts
│  │  ├─ mistakes/              # useMistakeCapture, useMatchConfirm
│  │  ├─ diagnosis/             # useDiagnosisSession
│  │  └─ review/                # useReviewQueue, useReviewSubmit
│  ├─ lib/
│  │  ├─ ipc.ts                 # invoke 封装，统一错误归一化
│  │  ├─ types.ts               # 与 Rust DTO 一一对应的 TS 类型
│  │  ├─ constants.ts           # 颜色阈值、文案常量（仅展示用，不做分档判定）
│  │  ├─ errors.ts              # AppError 分类与用户可读文案映射
│  │  └─ draftStore.ts          # 输入草稿持久化（localStorage）
│  └─ styles/index.css
└─ src-tauri/
   ├─ Cargo.toml
   ├─ tauri.conf.json
   ├─ migrations/
   │  └─ 001_init.sql
   └─ src/
      ├─ main.rs
      ├─ lib.rs                 # Builder：注册命令、初始化 DB、读取 env
      ├─ error.rs               # AppError 枚举 + 序列化给前端
      ├─ db/
      │  ├─ mod.rs              # 连接池（单连接 + Mutex 足够）
      │  ├─ knowledge.rs        # 知识点 CRUD
      │  ├─ mistake.rs          # 错题 CRUD
      │  └─ diagnosis.rs        # 诊断 CRUD
      ├─ domain/
      │  ├─ mastery.rs          # 掌握度回写（唯一实现）
      │  ├─ schedule.rs         # 遗忘曲线排期
      │  ├─ matching.rs         # 置信度分档、候选排序、节点上限校验
      │  └─ duplication.rs      # 重名/重复判定
      ├─ ai/
      │  ├─ mod.rs              # 统一调用入口 + 超时 + 重试
      │  ├─ deepseek.rs         # 文本模型（OpenAI 兼容）
      │  ├─ siliconflow.rs      # 图生文（Qwen3 VL）
      │  ├─ prompts.rs          # 系统提示词集中管理
      │  └─ schema.rs           # AI 返回结构体 + 校验
      └─ commands/
         ├─ knowledge_cmds.rs
         ├─ mistake_cmds.rs
         ├─ diagnosis_cmds.rs
         ├─ review_cmds.rs
         └─ system_cmds.rs      # 健康检查、环境变量状态、导出、清空
```

命名约定：组件与页面 `PascalCase.tsx`；hook `useXxx.ts`；lib 与 Rust 模块 `kebab_case` / `snake_case`；Rust DTO 与 TS 类型同名（`KnowledgePoint` / `Mistake` / `Diagnosis`）。

---

## 3. 数据设计

### 3.1 三张表（`migrations/001_init.sql`）

```sql
-- 1. 知识点（图谱节点）
CREATE TABLE knowledge_points (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  summary           TEXT    NOT NULL DEFAULT '',   -- 要点
  memory_hint       TEXT    NOT NULL DEFAULT '',   -- 记忆提示
  quiz_json         TEXT    NOT NULL DEFAULT '[]', -- 自测题 [{"q","a"}]
  source_quote      TEXT    NOT NULL DEFAULT '',   -- 来源笔记原文片段（可溯源）
  prerequisite_id   INTEGER NULL REFERENCES knowledge_points(id) ON DELETE SET NULL,
  related_ids       TEXT    NOT NULL DEFAULT '[]', -- 相邻知识点建议 [id]
  mastery           INTEGER NOT NULL DEFAULT 50 CHECK (mastery BETWEEN 0 AND 100),
  mistakes_count    INTEGER NOT NULL DEFAULT 0,    -- 冗余计数，用于节点大小
  source            TEXT    NOT NULL CHECK (source IN ('note','mistake')),
  review_level      INTEGER NOT NULL DEFAULT 0,    -- 遗忘曲线档位 0..5
  last_reviewed_at  TEXT    NULL,                  -- ISO8601
  next_review_at    TEXT    NULL,                  -- ISO8601，排期结果
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL
);
CREATE INDEX idx_kp_mastery ON knowledge_points(mastery);
CREATE INDEX idx_kp_due ON knowledge_points(next_review_at);

-- 2. 错题
CREATE TABLE mistakes (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  content            TEXT    NOT NULL,             -- 题干（识别后可编辑）
  ocr_text           TEXT    NOT NULL DEFAULT '',  -- 原始识别文本，便于对照
  image_path         TEXT    NULL,                 -- 相对 images/ 的文件名
  knowledge_point_id INTEGER NULL REFERENCES knowledge_points(id) ON DELETE SET NULL,
  match_confidence   REAL    NULL,                 -- 0..1，用户确认时落库
  match_reason       TEXT    NOT NULL DEFAULT '',
  error_type         TEXT    NULL,                 -- 概念混淆/计算失误/审题偏差/记忆遗忘/方法缺失
  status             TEXT    NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','attached','diagnosed')),
  created_at         TEXT    NOT NULL
);
CREATE INDEX idx_mk_kp ON mistakes(knowledge_point_id);

-- 3. 诊断
CREATE TABLE diagnoses (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  mistake_id          INTEGER NOT NULL REFERENCES mistakes(id) ON DELETE CASCADE,
  turns_json          TEXT    NOT NULL DEFAULT '[]', -- [{"question","answer"}]
  understanding_score INTEGER NOT NULL CHECK (understanding_score BETWEEN 0 AND 5),
  gap_tags            TEXT    NOT NULL DEFAULT '[]',
  mastery_before      INTEGER NOT NULL,
  mastery_after       INTEGER NOT NULL,
  created_at          TEXT    NOT NULL
);
CREATE INDEX idx_dg_mk ON diagnoses(mistake_id);
```

### 3.2 关系

```
knowledge_points ──1:N──> mistakes ──1:N──> diagnoses
knowledge_points ──self──> knowledge_points (prerequisite_id)
knowledge_points <──N:M──> knowledge_points (related_ids，弱关系，JSON 存 id)
```

- `mistakes_count` 是 `mistakes` 的派生冗余。唯一维护入口：挂载/改挂/删除错题时在同一事务内 `+1/-1`。
- 删除知识点策略：v1–v3 只允许归档（`archived` 不做，改为直接禁止删除有错题的知识点，提示先改挂），避免级联误删用户数据。
- 三张表都不存「掌握度历史」，历史变化通过 `diagnoses.mastery_before/after` 与复习记录回看（复习记录复用诊断表，`turns_json` 存自测作答）。

### 3.3 掌握度回写（唯一实现）

```rust
/// 0..5 的信号 → 新掌握度；唯一允许写 mastery 的函数
pub fn apply_signal(old: i64, signal: i64) -> i64 {
    let signal = signal.clamp(0, 5);
    let old = old.clamp(0, 100);
    let target = signal * 20;                 // 0..100
    let next = (old as f64 * 0.6 + target as f64 * 0.4).round() as i64;
    next.clamp(0, 100)
}
```

- 权重解释：旧值占 60%，避免一次误判把节点从红直接刷成绿；新证据占 40%，保证 2–3 次一致信号可见明显位移。
- 新建节点：`source = note` → 50；`source = mistake` → 20。
- 诊断结束时的 `signal` 来自模型评分 0–5，**用户可手动改分**，改分后重新调用同一函数，页面显示 `mastery_before → mastery_after`。
- 前端**不得**自行计算新掌握度或颜色分档结果以外的派生值；颜色映射仅用于渲染。

### 3.4 排期（遗忘曲线）

```rust
const INTERVALS_DAYS: [i64; 6] = [1, 2, 4, 7, 15, 30];

pub fn next_schedule(old_level: i64, signal: i64, now: DateTime) -> (i64, String) {
    let level = match signal {
        4..=5 => (old_level + 1).min(5),
        3 => old_level,
        _ => 0,
    };
    (level, (now + Duration::days(INTERVALS_DAYS[level as usize])).to_rfc3339())
}
```

- 新建知识点的首次排期：创建时即写入 `next_review_at = now + 1 天`，保证「今日复习」第二天就有内容可做。
- 「今日待复习」= `next_review_at <= now`，按 `mastery ASC`（薄弱优先）+ `next_review_at ASC` 排序，单次最多 5 个。

### 3.5 类型映射

| SQLite | Rust | TS |
| --- | --- | --- |
| INTEGER | i64 | number |
| REAL | f64 | number |
| TEXT | String | string |
| TEXT(JSON) | String + 解析为 `Vec<T>` | `T[]` |
| NULL | Option<T> | `T \| null` |

`quiz_json`、`related_ids`、`turns_json`、`gap_tags` 在 Rust 侧解析后以数组返回，前端不接触 JSON 字符串。

---

## 4. AI 调用流程

### 4.1 总览

```
前端 invoke ──> Rust command ──> 组装上下文（读 DB） ──> 提示词 ──> HTTP
                                                                  │
前端渲染 <── DTO + tier <── 校验/分档/统计 <── 解析 JSON <────────┘
                                    │
                              写库（仅用户确认的动作）
```

- 模型**只负责生成内容与判断**，不直接决定数据库写入；写库由用户在界面上确认后触发的命令完成。
- 每次 AI 调用都包含：`timeout`、错误分类、空结果判定（模型返回空数组视为失败而非成功）。

### 4.2 流程一：笔记结构化（v1）

1. 输入：识别文本（或用户粘贴文本）+ 已有知识点名称列表（≤30 条）。
2. 期望输出（`ai/schema.rs::NoteStructure`）：

```json
{
  "cards": [
    {
      "name": "光反应与暗反应的区别",
      "summary": "光反应在类囊体膜上，把光能转为 ATP 与 NADPH；暗反应在基质中进行碳固定。",
      "memory_hint": "膜上取光，基质固碳",
      "quiz": [{ "q": "NADPH 在哪一阶段产生？", "a": "光反应" }],
      "prerequisite_name": "叶绿体结构",
      "source_quote": "笔记原文中对应的一到两句"
    }
  ]
}
```

3. 校验规则：`cards` 长度 1–3；`name` 长度 ≤ 20 字；`quiz` 2–3 题；`prerequisite_name` 必须为空或属于传入的已有名称集合（否则丢弃该字段并在 UI 提示「未找到可用的前置知识点」）。
4. 重名判定：与已有节点名归一化（去空格、全半角、大小写）后相等 → 前端标记「疑似重复」，允许合并到已有节点。
5. 上限判定：`现有节点数 + 本次新增 > 30` 时，命令返回 `NodeLimitReached`，前端展示合并/归档建议。

### 4.3 流程二：错题匹配（v2，三档核心）

1. 输入：错题文本 + 候选池（每条 `{id, name, summary}`，摘要截断到 60 字）。
2. 期望输出：

```json
{
  "candidates": [
    { "knowledge_point_id": 12, "confidence": 0.87, "reason": "题目考查中序遍历的输出序列，与该知识点的要点一致" }
  ],
  "new_node_draft": {
    "name": "线索二叉树",
    "summary": "利用空指针域存放前驱后继，遍历无需递归栈",
    "error_spot": "把前驱后继方向记反",
    "suggested_related_ids": [12],
    "suggested_prerequisite_id": 12,
    "reason": "已有知识点均未覆盖线索化，但与本节点相邻"
  }
}
```

3. 代码侧处理顺序：
   - 过滤 `knowledge_point_id` 不在候选池中的结果（防幻觉）；
   - `confidence` clamp 到 0–1，按降序排列，最多保留 3 条；
   - 取最高分判定档位：`≥ 0.80` → `high`；`0.50–0.799` → `medium`；`< 0.50` → `low`；
   - `low` 档：若 `new_node_draft` 为空 → 返回 `NoUsableResult` 错误（提示「未能识别出知识点，请手动新建」），**绝不使用最高分候选兜底**；
   - `low` 档草稿必须带至少一条关系建议；若 `suggested_related_ids` 与 `suggested_prerequisite_id` 全空，UI 强制用户手动指定一个已有节点作为相邻节点后才能入库（不允许孤儿节点）。
4. 落库时机：用户点击「确认挂载」或「确认新建并入库」后，才写 `mistakes.knowledge_point_id` 与 `knowledge_points` 新记录，并在同一事务内更新 `mistakes_count`。
5. 改挂：允许重复挂载动作，事务内先 `-1` 旧节点、再 `+1` 新节点。

### 4.4 流程三：错因讲解（v2）

1. 输入：题干、关联知识卡（名称/要点/记忆提示/来源原文）、用户笔记原文片段。
2. 期望输出：

```json
{
  "error_location": "把「中序」记成了根左右",
  "thinking_path": ["先看遍历顺序定义", "本题要求中序，应为左根右", "因此输出序列第二项是..."],
  "memory_hint": "中序 = 左根右，念一遍再动笔",
  "quote_used": "笔记中的对应原文"
}
```

3. 校验：三个文本字段非空且总长度在 50–800 字之间，否则视为失败。
4. 失败降级：不生成假讲解，展示错误态 +「重试」+「先看知识卡」。已保存的错题不受影响。

### 4.5 流程四：追问诊断（v3，模型驱动）

- 会话状态存于前端内存 + 草稿持久化（localStorage），每轮调用携带累计对话。
- 单轮期望输出：

```json
{ "question": "如果把遍历顺序换成后序，根节点会出现在哪？", "done": false }
```

- 结束条件（代码控制）：`done = true` 或轮次达到 3，或用户点「我懂了」。终止时发起一次汇总调用：

```json
{ "understanding_score": 3, "gap_tags": ["遍历顺序混淆"], "error_type": "概念混淆" }
```

- 校验：`understanding_score` 必须是 0–5 整数，`gap_tags` 最多 3 个；不合法则要求用户手动评分（不阻断流程）。
- 回写：`apply_signal` → 更新 `knowledge_points.mastery`、写 `diagnoses` 记录（含 before/after）、错题 `status = 'diagnosed'`，同一事务。

### 4.6 流程五：复习出题与复习回写（v3）

- 出题输入：知识点要点 + 已有自测题（避免重复）。
- 期望输出：`{ "items": [{ "q": "...", "a": "..." }] }`，2–3 题。
- 失败降级：直接使用 `quiz_json` 中已有题目，并在界面标注「本次使用原有自测题」。
- 回写：用户逐题自评（对/错）或提交答案后，代码计算 `score_5 = round(正确率 * 5)`，调用 `apply_signal`，同时 `schedule::next_schedule` 更新排期，写一条 `diagnoses` 记录（`turns_json` 存作答，`understanding_score = score_5`）。

### 4.7 提示词与参数策略

| 场景 | 温度 | max_tokens | 输出模式 | 备注 |
| --- | --- | --- | --- | --- |
| 笔记结构化 | 0.3 | 2000 | `response_format: json_object` | 强约束字段名 |
| 错题匹配 | 0.1 | 1200 | json_object | 候选池以 JSON 注入，禁止模型自造 id |
| 讲解生成 | 0.7 | 1200 | json_object | 要求引用 `source_quote` 原文 |
| 追问（单轮） | 0.8 | 400 | json_object | 只问一个问题，禁止一次多问 |
| 诊断汇总 | 0.2 | 500 | json_object | 评分必须给整数 |
| 复习出题 | 0.6 | 1000 | json_object | 禁止与已有题重复 |
| 图片识别 | 0.1 | 2000 | 纯文本 | 要求保留层级、公式用 LaTeX |

系统提示词统一放在 `ai/prompts.rs`，每条包含三部分：角色约束、字段契约、拒绝策略（信息不足时返回空对象而不是编造）。

### 4.8 超时、重试、容错

| 项 | 策略 |
| --- | --- |
| 连接超时 | 8s |
| 读超时 | 文本 25s，图生文 60s |
| 自动重试 | 仅网络错误、超时、5xx，最多 1 次，退避 800ms |
| 不重试 | 400（参数）、401/403（密钥）、402（余额）、429（限流，直接提示稍后） |
| 空结果 | 视为失败，返回 `EmptyResult`，不写库 |
| 格式非法 | 视为失败，返回 `InvalidFormat`，附一行「模型返回格式异常」 |
| 并发 | 同一页面同类请求加锁，避免重复点击产生两条脏数据 |

---

## 5. 前端数据流与状态规范

### 5.1 统一异步状态

```ts
type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: AppError };
```

- 空状态**不单独设一个 status**，统一由 `success && isEmpty(data)` 派生，避免「加载成功但列表为空」被写成 `error`。
- 每个 AI 功能必须显式渲染四态：idle（引导）、loading（骨架 + 不可重复提交）、empty（引导文案）、error（原因 + 重试）。

### 5.2 错误归一化

```ts
type AppErrorKind =
  | 'network' | 'timeout' | 'auth' | 'quota' | 'rate_limit'
  | 'invalid_format' | 'node_limit' | 'db' | 'unknown';

interface AppError { kind: AppErrorKind; message: string; retryable: boolean; detail?: string }
```

Rust 侧 `AppError` 枚举序列化为 `{kind, message, retryable, detail}`，前端只负责按 `kind` 取文案与行为，不再做字符串匹配。

### 5.3 草稿持久化

- 笔记文本、错题题干、追问对话按页面 key 存入 `localStorage`（如 `draft:note-import`、`draft:mistake-new`）。
- 进入页面时若存在草稿，顶部提示「已恢复上次未提交的内容」，提供「清空」。
- 提交成功后清除对应草稿。**不使用 sessionStorage**（应用重启即丢，与「不丢输入」冲突）。

### 5.4 图谱渲染

- `d3-force` 只计算 `{id, x, y}`，结果存入组件 state；SVG 由 React 渲染，便于做 hover/选中样式。
- 节点半径 `r = 18 + min(mistakes_count, 8) * 2`；颜色取 `masteryColor(mastery)`；节点内显示掌握度数值，保证色弱可辨。
- 边：`prerequisite_id` → 实线 + 箭头；`related_ids` → 虚线无箭头。
- 布局参数固定（`forceLink.distance(120)`、`forceManyBody(-300)`、`forceCollide`），首次进入用固定随机种子，避免每次打开图形乱跳。
- 拖动节点后位置在本次会话内保持（不落库，v1–v3 不做手工排版持久化）。

### 5.5 命令清单（IPC 契约概览）

| 命令 | 入参 | 出参 |
| --- | --- | --- |
| `list_knowledge_points` | — | `KnowledgePoint[]` |
| `create_knowledge_points` | `NewKnowledgePoint[]` | `KnowledgePoint[]` |
| `merge_knowledge_point` | `{fromId, toId}` | `KnowledgePoint` |
| `ocr_image` | `{path}` | `{text}` |
| `structure_note` | `{text}` | `NoteStructureDraft` |
| `create_mistake` | `{content, ocrText?, imagePath?}` | `Mistake` |
| `match_mistake` | `{mistakeId}` | `MatchResult { tier, candidates, draft? }` |
| `attach_mistake` | `{mistakeId, knowledgePointId, confidence, reason}` | `Mistake` |
| `create_knowledge_point_from_mistake` | `{mistakeId, draft}` | `KnowledgePoint` |
| `explain_mistake` | `{mistakeId}` | `Explanation` |
| `diagnose_turn` | `{mistakeId, turns}` | `{question, done}` |
| `finish_diagnosis` | `{mistakeId, turns, scoreOverride?}` | `DiagnosisResult` |
| `get_review_queue` | — | `KnowledgePoint[]` |
| `generate_review_quiz` | `{knowledgePointId}` | `{items, fallbackUsed}` |
| `submit_review` | `{knowledgePointId, answers}` | `{masteryBefore, masteryAfter, nextReviewAt}` |
| `system_health` | — | `{textModel, visionModel, db}` |
| `export_backup` / `reset_data` | — / `{confirmWord}` | — |

---

## 6. 异常处理清单

| 编号 | 场景 | 触发点 | 用户可见表现 | 数据安全 |
| --- | --- | --- | --- | --- |
| E1 | 未配置 API Key | 启动时读 env | 顶部横幅 + AI 按钮禁用 + 设置页指出缺哪个变量 | 本地功能全部可用 |
| E2 | 网络不可用 | reqwest connect error | 「网络不可用」行内提示 + 重试按钮 | 草稿保留，不写库 |
| E3 | 请求超时 | 超时分支 | 「响应超时」+ 重试；已输入内容留在表单 | 不产生半条记录 |
| E4 | 401 / 403 | 响应码 | 「密钥无效或无权限」+ 跳转设置页 | 不自动重试 |
| E5 | 402 / 余额不足 | 响应码 | 「账户额度不足」+ 引导检查账户 | 不自动重试 |
| E6 | 429 限流 | 响应码 | 「请求过于频繁，请稍后再试」 | 不自动重试 |
| E7 | 5xx | 响应码 | 「服务暂时不可用」+ 重试 | 最多自动重试 1 次 |
| E8 | 返回非 JSON / 字段缺失 | 反序列化 | 「模型返回格式异常」+ 重试 | 不写库 |
| E9 | 返回空数组 | 业务校验 | 按场景提示（如「未识别出知识点，可手动新建」） | 不写库 |
| E10 | 图片识别失败 | 视觉模型返回空/异常 | 「没识别清楚，请重拍或改为粘贴文字」 | 保留已选图片路径 |
| E11 | 图片过大 / 格式不支持 | 上传前校验 | 说明限制（JPG/PNG ≤ 10MB） | 拒绝而非静默压缩 |
| E12 | 达到 30 节点上限 | 入库前校验 | 拒绝新建 + 合并/归档建议 | 错题保留 |
| E13 | 匹配结果 id 不存在 | 候选过滤 | 自动剔除；若全被剔除则视为匹配失败 | 不挂载错误节点 |
| E14 | 新知识点缺关系建议 | 入库校验 | 强制用户选择相邻节点 | 不产生孤儿节点 |
| E15 | 数据库写入失败 | rusqlite error | 「保存失败」+ 重试；涉及多步时整体回滚 | 事务保证一致 |
| E16 | 重复点击提交 | 前端状态 | 按钮进入 loading 并禁用 | 命令侧做幂等校验 |
| E17 | 应用被中途关闭 | 启动恢复 | 草稿恢复提示 | 已确认的数据已落库 |
| E18 | 数据文件被移动/损坏 | 启动检查 | 「数据库无法打开」+ 数据位置 + 备份提示 | 不自动重建覆盖 |

统一原则：**错误分类明确、文案说人话、可重试、不丢输入、不写脏数据、不假装成功。**

---

## 7. 安全与合规

1. API Key 只从环境变量读取（Rust `std::env::var`），开发期允许 `dotenvy` 读本地 `.env`；`.env` 与 `*.db` 必须进 `.gitignore`。
2. 仓库只提交 `.env.example`，内容为键名 + 说明 + 占位符（如 `your-key-here`）。
3. 前端**禁止**出现任何 key、token、`VITE_` 前缀密钥变量；构建产物中不允许出现 `sk-` 开头的字符串。
4. 日志只记录 `kind`、状态码、耗时、请求体长度，**不记录笔记原文、题干、图片内容**。
5. 图片仅上传至硅基流动用于识别，不进入任何第三方存储；本地文件保存在应用数据目录。
6. 提交前执行一次全仓搜索 `sk-`、`api_key`、`.env`，确认无泄漏。

---

## 8. 测试与自检

| 层级 | 内容 | 工具 |
| --- | --- | --- |
| Rust 单元测试 | `apply_signal` 边界（0/100/中间值）、`next_schedule` 档位流转、置信度分档边界（0.499/0.50/0.799/0.80）、节点上限 | `cargo test` |
| Rust 集成测试 | 迁移建表、事务回滚（挂载失败不改变 `mistakes_count`）、JSON 反序列化异常输入 | `cargo test` |
| 前端单元测试 | 错误归一化、空状态判定、颜色映射、草稿存取 | `vitest` |
| 手工验收 | 六条核心路径 + 五个异常场景（断网、密钥错误、拍糊、节点上限、中途返回） | 清单逐条打勾 |

手工验收必须在**打包后的安装程序**上做一次，不只跑 dev server。

---

## 9. 三轮迭代计划

### v1：笔记做卡（主线打地基）

范围

- Tauri + React + TS + Tailwind 工程搭建，路由与页面骨架、视觉 token、全局反馈组件（Empty/Error/Loading）。
- SQLite 建表与迁移，知识点 CRUD。
- 图生文识别（Qwen3 VL）+ 笔记结构化（DeepSeek）+ 卡片审核入库。
- 图谱主界面（节点 + 前置边 + 详情抽屉）+ 空图谱引导。

交付判定

- 空应用 → 拍/贴一页笔记 → 3 张卡 → 入库 → 图谱出现黄色节点，重启后仍在。
- 识别失败、生成失败、密钥缺失三种异常均有提示且不丢输入。

风险：结构化结果质量不稳定 → 用 `source_quote` 强制溯源 + 用户可编辑审核环节兜底。

### v2：错题匹配与讲解（打通回流）

范围

- 错题录入（图片 + 文本）、错题表与图片本地留存。
- 三档置信度匹配（Rust 判定）+ 三套确认界面 + 改挂。
- 低置信度新知识点草稿确认（关系建议必填校验）。
- 错因讲解生成 + 诊断追问（≤3 轮）+ 掌握度回写 + 节点变色 + 诊断记录。

交付判定

- 高/中/低三档各演示一次，都能落到正确的知识点或新建节点。
- 诊断结束后节点颜色与掌握度数值同时变化，`diagnoses` 表有记录。
- 断网时匹配失败有提示，题干不丢。

风险：模型自造知识点 id → 候选池白名单过滤 + 分档兜底策略（低档不兜底）。

### v3：复习回写与闭环（收口）

范围

- 遗忘曲线排期、今日复习队列、复习自测（生成失败回退原题）。
- 复习结果回写掌握度与排期，红 → 黄 → 绿可见。
- 节点上限 30 的拦截与合并建议；重复知识点合并。
- 设置页：健康检查、导出备份、清空数据、版本与迭代记录。

交付判定

- 三天数据模拟下，复习队列按排期正确出现，掌握度随结果升降。
- 完成一次「红 → 绿」的完整链路演示（可连续多次复习推进）。
- 一个节点 ≤ 30 约束被真实触发并给出可操作建议。

风险：回写逻辑分散 → 全部收口到 `mastery::apply_signal` 与单一事务命令。

### 迭代纪律

- 每轮结束打一个 git tag（`v1` / `v2` / `v3`），提交信息写清「改了什么、为什么改」，用于作品说明文档的迭代记录。
- 不在 v2 中途回头重构 v1 的数据表；表结构变更走新增迁移文件，不修改已发布的迁移。
- 任何一轮都不得留下假按钮：未实现的功能直接不出现，或明确标注「v3 提供」并禁用。

---

## 10. 风险与备选方案

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 视觉模型识别中文手写笔记质量差 | 主线受阻 | 保留「粘贴文字」通道作为等价入口；提示重拍；演示用印刷体笔记 |
| DeepSeek 返回 JSON 偶发不合法 | 流程中断 | json_object 模式 + serde 校验 + 一次重试 + 明确错误态 |
| 图谱节点布局不稳定 | 观感差 | 固定力导向参数与随机种子，节点数上限 30 |
| Tauri 构建环境（WebView2 / Rust 工具链）在他人机器缺失 | 安装失败 | 安装包内置 WebView2 引导；提供 `.msi` 与 `.exe` 两种产物 |
| 时间不足导致 v3 未完成 | 闭环缺失 | v3 的排期与回写优先级高于设置页美化；宁可少做导出也不做假功能 |

---

## 11. 与 PRD 的对应关系

| PRD 条目 | 技术落点 |
| --- | --- |
| 三档置信度 | 4.3 + `domain/matching.rs` |
| 掌握度唯一真源 | 3.3 + `domain/mastery.rs` + D5 |
| 图谱 20–30 节点 | 4.2 上限校验 + 1.2 D2 |
| 空状态与错误提示 | 5.1 / 5.2 / 第 6 章 |
| 断网不崩溃、不丢输入 | 第 6 章 E2/E3/E17 + 5.3 草稿 |
| API Key 不硬编码 | 1.2 D1 + 第 7 章 |
| 三轮迭代 | 第 9 章 |
