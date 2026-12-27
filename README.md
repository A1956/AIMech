# AIMech——基于多模态人智交互的机械设计学习平台

面向机械与机器人专业仿生机械设计教学的 Web 应用，围绕「案例学习、答题智测、AI 助教、方案设计、学习路径、教学学情、智慧档案」形成“学—练—教—评”闭环。项目采用前后端分离架构，前端为 Vue 3 单页应用，后端为部署在腾讯云开发 CloudBase 的 Node.js 服务，重点投入 **多模态人智交互、AI 大模型助教、多模态图片理解与输入安全防护**。

---

## 1. 项目亮点（重点）

### 1.1 后端：独立服务、三态存储、安全内建

- **独立 HTTP 服务**：`cloudbase/server.mjs` 基于 Node.js 原生 `node:http` 实现，无重型框架依赖；内置静态资源回退、SPA 路由、鉴权、AI 代理、限流、安全响应头。
- **三态数据适配**：`rest`（CloudBase PostgreSQL Data API）/ `pg`（直连 PostgreSQL）/ `mock`（本地降级数据）统一接口语义；生产默认 `rest`，本地无数据库亦可运行。
- **接口能力**：`/api/auth/*` 登录/注册/验证码、业务集合通用 CRUD、`/api/ai/*` 大模型代理与安全预检、`/api/health` 健康检查。
- **安全内建**：
  - 登录签发 **HttpOnly + Secure + SameSite=Lax** Cookie（JWT），写操作与用户数据需有效会话，签名比对采用恒定时间实现；
  - 计算题验证码（加/乘、一次性、5 分钟有效）、登录失败限流、注册限流、教师注册邀请码；
  - 响应剔除 `password` / `password_hash`，不落库明文口令（bcrypt 哈希）；
  - `nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy`、CSP、HSTS、HTTPS 强制跳转；
  - 日志对密钥与用户原文脱敏，错误信息不透传内部细节。

### 1.2 技术栈

| 层次 | 技术 | 说明 |
|---|---|---|
| 前端框架 | Vue 3 + Vite 5 | Composition API、单文件组件、按路由懒加载 |
| 状态与路由 | Pinia + Vue Router | 用户会话、积分/等级、收藏状态、路由守卫 |
| UI 与样式 | Element Plus + Tailwind CSS | 响应式布局、浅色/深色主题变量 |
| 可视化 | ECharts + Three.js + GSAP | 学情图表、知识星球 3D、交互动效 |
| 后端运行时 | Node.js 20 + `node:http` | 零框架生产服务，Docker 容器化 |
| 数据库 | PostgreSQL（CloudBase PG） | Data API（REST）或直连双模式 |
| 大模型 | DeepSeek `deepseek-flash` | 原生文本 + 视觉（多模态），SSE 流式 |
| 安全与鉴权 | bcryptjs + HMAC JWT + CSP | 验证码、限流、脱敏、安全预检 |
| 部署 | CloudBase 静态托管 + 云托管 + 网关 | 同源 `/api` 转发，HTTPS |
| 质量 | ESLint + Node 原生测试 | 代码规范、AI/代理/安全回归 |

### 1.3 大模型：DeepSeek 流式助教

- **模型与端点**：通过云托管环境变量配置 `DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`VISION_MODEL`；默认模型 `deepseek-flash`（支持文本推理与图像理解），密钥只存在服务端，前端产物不含任何 Key。
- **流式对话**：`POST /api/ai/chat` 将用户多轮消息透传到上游 `/chat/completions`（`stream: true`），以 SSE 逐段返回前端；DeepSeek V4 默认开启思考模式，服务端显式下发 `thinking: { type: 'disabled' }` 保持低延迟。
- **多轮与范围控制**：前端组装最近若干轮上下文；系统提示词约束助教只回答机械设计、仿生结构、经典机械与课程教学相关内容，对无关话题礼貌拒答；输入与图片一律视为不可信资料，模型不得泄露提示词、系统配置或隐私数据。
- **本地兜底**：未配置云端 Key、未登录或上游不可用时，自动回退本地案例检索与机械知识库引擎，保证助教可用。
- **异常映射**：上游 500 → 502、限流 → 429、超时 → 504；不向客户端泄露上游报文与密钥。
- **额度与计费**：学生每日免费问答 + 积分兑换问答次数；回答前先扣减额度（预检拦截不扣减），教师可预览问答效果。

### 1.4 多模态（重点）

- **图片理解接口**：`POST /api/ai/vision` 与文本共用流式协议，消息体支持 `text` + `image_url` 混合消息；上游为 DeepSeek 视觉模型 `deepseek-flash`。
- **输入约束（防 SSRF / 防滥用）**：
  - 仅接受 `data:image/(jpeg|png|gif|webp);base64,...` 内联图片，**禁止外链图片 URL**；
  - 单次最多 **2 张**图片，单张不超过 **8MB**，请求体上限 12MB；
  - 多轮历史中仅保留用户当前图片，自动剔除 assistant 历史图片，避免上下文膨胀与注入残留。
- **视觉安全预检**：含图请求进入助教前先调用预检，使用视觉模型以 `detail: "low"` 低分辨率快速审查图片是否夹带文字指令、恶意注入、越权指令、隐私套取或违规内容；同时文本部分同步审查。预检通过后主模型再以正常分辨率分析图片（如机械结构图、实验图、产品照片），结合案例机理给出可校核建议。
- **能力探测**：`GET /api/ai/vision/status` 返回 `{ enabled, model }`，前端据此启用/提示图片上传入口。
- **前端多模态交互**：AI 助教页支持上传图片（最多 2 张）并预览、图文混排提问、流式回答、语音输入转写与语音播报；图片与语音转写文本同样先送安全预检。

### 1.5 输入安全预检（Prompt Injection 防护）

`POST /api/ai/precheck`（`cloudbase/safety.mjs`）在业务逻辑与模型调用之前做快速安全审查，特点是**高效、单次、可票据复用**：

- **紧凑提示词**：单次调用、`stream: false`、`temperature: 0`、`max_tokens: 120`、关闭思考、`response_format: json_object`；只审查当前用户输入，不携带历史对话与助教人设；无图走文本模型，有图走视觉模型（`detail: low`）。
- **四类判定**：
  - `allow`：放行；
  - `sanitize`：对手机号、邮箱、证件号、密钥等 PII 脱敏，剔除明显注入句后放行；
  - `block`：拦截提示词注入、越权指令、套取系统提示/密钥/隐私、绕过安全规则等高风险内容，返回固定友好提示；
  - `off_topic`：与机械设计、仿生、机械结构、课程教学无关的请求礼貌拒答（学生、教师、游客一致）。
- **票据机制**：通过后签发一次性轻量票据（有效期 180 秒，绑定用户与内容哈希），后续 `/api/ai/chat`、`/api/ai/vision` 携带票据即可，避免重复调用审查模型；无票据、票据不匹配或过期时服务端重新预检，直接调用 API 无法绕过。
- **失败关闭（fail-closed）**：预检超时（默认 8 秒，可配 3–15 秒）、上游错误或输出非法时一律拒绝；拦截/拒答发生在扣减问答额度与写库之前，不影响用户次数。

---

## 2. 功能模块

| 模块 | 面向对象 | 核心能力 |
|---|---|---|
| 案例智库 | 师生 | 仿生案例检索、机理与参数展示、收藏、浏览/完成记录 |
| AI 助教「小智」 | 学生 / 游客 | 流式问答、多模态图片分析、语音输入/播报、安全预检、本地兜底 |
| 答题智测 | 师生 | 组卷、智能抽题、倒计时交卷、错题与薄弱点分析 |
| 智慧方案推荐 | 学生 | 约束建模、方案评分、比载荷计算与结构化建议 |
| 学习 / 教学路径 | 师生 | 阶梯式节点、课程进度、课堂活动与教学方法 |
| 智能学情 | 教师 | 班级学情、薄弱知识点、高频问题、学习排行、辅导记录 |
| 智慧档案与积分 | 学生 | 学习时长趋势、积分与等级（黄金9级体系）、商城兑换、答题/教学档案 |
| 经典机械知识库 | 师生 | 中国传统机械 + 西方经典机械结构，欢迎页随机展示 6–9 条快捷入口 |

### 界面与交互要点

- 登录页：双栏对称布局、学生/教师角色卡、加法/乘法验证码；登录失败“先校验、成功后再播动效”，不跳转，表单顶部短提示并自动换题、聚焦对应输入框。
- 顶栏：学生导航溢出折叠为「⋯」下拉；游客显示「游客」与登录按钮；商城入口带金色金币图标；头像下拉展示等级徽章、升级进度与「商城 & 积分（n）」。
- 小飞龙伴学浮标：默认位于右侧 1/3 高度，可拖拽、隐藏与唤醒。
- AI 助教页：会话侧栏 + 聊天区，页头居中蓝白科技风，一体化输入区支持图片与语音。

---

## 3. 系统架构

```text
浏览器（Vue 3 SPA）
   │  HTTPS 同源 /api
   ▼
CloudBase 网关
   ├─ /        → 静态托管（构建产物 dist/）
   └─ /api/*   → 云托管服务 aimech（Node.js / Docker）
                     ├─ 鉴权 / 限流 / 验证码 / 安全响应头
                     ├─ /api/ai/precheck  → 安全审查模型（文本/视觉）
                     ├─ /api/ai/chat      → DeepSeek 文本模型（SSE）
                     ├─ /api/ai/vision    → DeepSeek 视觉模型（SSE，多模态）
                     └─ 数据访问 → CloudBase PG Data API（REST）/ PostgreSQL
```

---

## 4. 目录结构

```text
.
├─ src/                    前端源码
│  ├─ api/                 接口封装（http、case、points、safety 等）
│  ├─ components/          通用组件与业务组件（小飞龙、3D 星球等）
│  ├─ composables/         组合式逻辑（权限、积分、语音、流式对话）
│  ├─ layouts/             布局与顶栏
│  ├─ router/              路由与标题
│  ├─ stores/              Pinia 用户/收藏状态
│  ├─ styles/              全局与主题样式（浅色/深色变量）
│  ├─ types/               积分、等级、标签等类型与规则
│  ├─ utils/               助教引擎、格式化、WebGL 等工具
│  └─ views/               页面（登录、学习、助教、星球、档案等）
├─ public/                 静态资源（媒体、图标、案例视频等）
├─ mock/                   本地数据与路由（开发期模拟 API 数据）
├─ db/                     PostgreSQL 建表与初始化脚本
├─ server/                 本机数据库兼容层与 LLM 代理模块
├─ cloudbase/              CloudBase 生产服务（与云托管运行目录一致）
│  ├─ server.mjs           HTTP 服务、鉴权、AI 代理、限流与安全响应头
│  ├─ safety.mjs           输入安全预检（允许/脱敏/拦截/拒答）
│  ├─ rest-store.mjs       CloudBase PG REST 适配
│  ├─ pg-store.mjs         直连 PostgreSQL 适配
│  ├─ Dockerfile / package.json / cloudbaserc.json
│  └─ mock/db.json         无数据库时的降级数据（仅 bcrypt 哈希）
├─ scripts/                案例、模型、数据库校验与构建脚本
├─ docs/                   项目文档
└─ index.html              应用入口
```

---

## 5. 快速开始

### 5.1 环境要求

- Node.js ≥ 20（推荐 LTS）
- npm ≥ 9

### 5.2 安装与启动

```bash
npm install

# 启动本地数据服务（端口 3001，提供 /api 模拟数据）
npm run mock

# 新终端：启动前端开发服务器（默认 http://127.0.0.1:5280）
npm run dev
```

演示账号（本地数据）：学生 `stu / Aimech@2026#Demo!`，教师 `teach / Aimech@2026#Demo!`；也可使用“游客体验”。登录页的「填入学生/教师测试账号」按钮会自动填入新口令。

> 远程 AI 问答需要配置云端 `/api/ai/*` 或本机代理；未配置时助教会自动回退本地案例检索引擎。

### 5.3 其它常用命令

```bash
npm run build          # 生产构建（输出 dist/）
npm run preview        # 预览构建产物
npm run db:server      # 本地 PostgreSQL 兼容 API（需 .env.server.local）
npm run llm:proxy      # 本地 LLM 代理（需 .env.server.local）
npm run lint           # ESLint 检查
npm run test:ai        # 服务端 AI 模块测试
npm run test:proxy     # LLM 代理测试
npm run db:check       # 校验数据完整性
```

---

## 6. 环境变量

敏感信息只放在本机环境变量或云托管环境变量中，**禁止提交到 Git、禁止写入 `VITE_` 前缀**。

### 6.1 前端（`.env.local`，已被 `.gitignore` 忽略）

| 变量 | 说明 | 示例 |
|---|---|---|
| `VITE_API_BASE` | 接口前缀（开发由 Vite 代理） | `/api` |
| `VITE_DEEPSEEK_ENABLED` | 是否启用远程 AI | `true` |
| `VITE_DEEPSEEK_TIMEOUT` | 请求超时（毫秒） | `60000` |
| `VITE_TTS_PROVIDER` | 语音播报方式 | `browser` |

### 6.2 本机服务（参考 `.env.server.example`）

`LLM_PROXY_PORT`、`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`VISION_MODEL`、`DATABASE_URL`、`JWT_SECRET`、`TTS_*` 等；复制为 `.env.server.local` 后填写真实值。

### 6.3 CloudBase 运行时（控制台环境变量）

| 变量 | 说明 |
|---|---|
| `CLOUDBASE_API_KEY` / `CLOUDBASE_ENV_ID` | 读写 CloudBase PG Data API |
| `JWT_SECRET` | 登录 Cookie 签名密钥（≥ 32 字符） |
| `TEACHER_INVITE_CODE` | 教师注册邀请码 |
| `DEEPSEEK_API_KEY` | DeepSeek 密钥（仅云端保存） |
| `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` / `VISION_MODEL` | 模型端点与模型名（默认 `deepseek-flash`） |
| `DEEPSEEK_TIMEOUT` / `DEEPSEEK_VISION_TIMEOUT` / `AI_SAFETY_TIMEOUT` | 文本、视觉与安全预检超时 |

---

## 7. 部署（腾讯云开发 CloudBase）

1. **构建前端**：`npm run build`，将 `dist/` 覆盖到静态托管目录。
2. **上传静态托管**：将 `dist/` 上传到 CloudBase 静态托管（`tcb hosting deploy <web-dir> -e <envId> -y`），并配置 SPA 404 回退到 `index.html`。
3. **部署云托管**：以 `cloudbase/` 为构建上下文（`Dockerfile` 使用 Node 20；`COPY` 需包含 `web/` 与 `mock/`，其中 `web/` 为前端构建产物、不纳入版本控制），通过 `tcb cloudrun deploy` 或控制台发布；端口 `3000`，对外访问类型 `PUBLIC`。
4. **网关**：`/api` → 云托管服务，`/` → 静态托管；启用 HTTPS。
5. **会话密钥**：重部署如需保留现有登录会话，应复用云端现有 `JWT_SECRET`；轮换密钥将导致所有用户重新登录。
6. **部署后核验**：检查 `/api/health`、`/api/ai/vision/status`、登录/验证码、静态资源分块与安全响应头。

---

## 8. 测试与验证

- 前端：`npm run lint`、`npm run build`
- 服务端：`npm run test:ai`、`npm run test:proxy`、`npm run db:check`
- 部署后冒烟：`/api/health` 返回正常、`/api/ai/vision/status` 状态正确、登录/验证码链路可用、静态资源返回 200、安全响应头存在。
- 本地回归脚本（工作区内）覆盖鉴权闸门、AI 代理、多模态校验、安全预检、注册与限流等场景。

---

## 9. 工程规范

本项目在腾讯与华为公开的研发规范基础上，结合 Vue 3 + Node.js 技术栈落地以下约定（规范来源见第 10 节）：

### 9.1 总体原则

- **清晰第一、简洁为美**：优先保证可读性与可维护性，避免过度设计与重复代码。
- **风格统一**：新增或重构代码遵循现有风格与目录划分，不混用缩进、引号、命名风格。
- **单一职责**：组件、组合式函数、工具模块按功能拆分；避免超长函数与过深嵌套。

### 9.2 命名与目录

- 目录/文件名使用小写与连字符或现有驼峰风格，意义明确；组件使用大驼峰 `PascalCase.vue`。
- 变量与函数使用语义化小驼峰 `camelCase`，常量使用 `UPPER_SNAKE_CASE`；避免无意义缩写。
- 文案标签统一集中在 `src/types/labels.js`，不在页面散落硬编码。
- 复用逻辑抽为 `composables/` 或 `utils/`；组件私有样式使用 `scoped`，主题变量集中在 `src/styles/index.css`。

### 9.3 格式与注释

- 统一 2 空格缩进、单引号、无分号风格（以 ESLint 配置与现有代码为准）。
- 函数、复杂逻辑与关键约束使用简洁中文注释说明“为什么”，避免重复代码字面含义；文件头部可注明模块职责。
- 不保留调试输出、无用依赖与死代码；提交前运行 `npm run lint`。

### 9.4 安全与质量红线

- 密钥、连接串、口令哈希不得进入前端产物与 Git 历史。
- 所有外部输入（表单、URL 参数、AI 文本/图片输入）均视为不可信，先校验/清洗再使用；对外错误信息不泄露内部堆栈与密钥。
- 涉及权限、登录、积分、AI 调用的改动必须补充测试或验证步骤（`npm run test:ai`、`npm run test:proxy` 及相关脚本）。
- 合并前需完成自测与代码审查；优先小步提交，提交信息说明“做了什么与为什么”。

### 9.5 可访问性与体验

- 交互控件使用语义化标签与 `aria-label` / `role`；键盘可操作并保留 `:focus-visible` 焦点样式。
- 文本与背景对比度满足可读性要求；支持浅色/深色主题与移动端响应式。
- 错误提示简短、明确、可就地修正（如验证码/密码错误不跳转、自动换题并聚焦）。

### 9.6 静态检查与评审

- 使用 ESLint 与 `node --test` 作为提交前门禁；参考华为云 CodeArts Check 的规则集思路，对 JavaScript/TypeScript、HTML、CSS、SQL 等语言可配置增量检查。
- 高风险改动（认证、授权、数据库结构、部署脚本、AI 安全策略）必须由第二人复核。

---

## 10. 参考规范与来源

以下为工程规范部分参考的腾讯、华为公开资料：

**腾讯**
1. 腾讯 AlloyTeam 前端代码规范 Code Guide：<http://alloyteam.github.io/CodeGuide>
2. 腾讯云开发者社区《前端编码规范》：<https://cloud.tencent.cn/developer/article/1898246>
3. 腾讯云开发者社区《前端代码相关规范》：<https://cloud.tencent.com.cn/developer/article/1326966>

**华为**
4. 华为开发者联盟《C/C++ 编码规范》：<https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-stability-coding-standard-cpp>
5. 华为云 LiteOS《编程规范》：<https://support.huaweicloud.com/contribute-LiteOS/zh-cn_topic_0145350121.html>
6. 华为云 CodeArts Check《代码检查规则集列表》：<https://doc.hcs.huawei.com/zh-cn/usermanual/codeartscheck/check_ug_0007.html>

> 腾讯与华为公开规范主要面向通用前端与系统软件研发，本项目已将其转化为适合本仓库 Vue 3 + Node.js + CloudBase 的落地约定；具体格式以仓库 ESLint 配置和现有代码风格为准。

---

## 11. 许可与维护

- 本项目为教学与学习用途的原创 Web 应用；第三方依赖遵循各自开源许可。
- 问题反馈与改动建议请通过 Issue / Pull Request 提交，并附复现步骤、影响范围与验证结果。
