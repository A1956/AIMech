# AIMech仿生机械设计智能学习平台

AIMech 是面向机械与机器人专业的仿生机械设计教学平台，围绕“案例学习、答题智测、智能助教、方案设计、学习路径、教学学情、智慧档案”形成完整闭环。

## 项目定位与价值

- **原创 Web 应用**：面向机械与机器人工程专业学习场景设计，提供 PC 与移动端自适应的仿生机械设计学习体验。
- **AI 是核心能力**：AI 助教结合案例检索与可选的大模型问答；智慧方案推荐、学习路径和班级学情分析共同支持“学、练、教、评”闭环。远程大模型不可用时，助教可回退到本地案例引擎。
- **社会价值**：帮助学生理解仿生结构与设计原理，为教师提供学习过程与班级学情参考。

## 项目概览

| 模块 | 面向对象 | 核心能力 |
|---|---|---|
| 案例智库 | 师生 | 案例检索、机理展示、参数表、素材来源、收藏与完成记录 |
| 智能助教 | 学生 | 本地案例检索、流式 AI 对话、语音输入、语音播报、上下文问答 |
| 答题智测 | 师生 | 教师组卷、智能抽题、倒计时交卷、得分折算、错题分析 |
| 智慧方案推荐 | 学生 | 约束建模、方案评分、比载荷计算、结构化设计建议 |
| 智能学习/教学路径 | 师生 | 阶梯式学习节点、课程进度、教学方法与课堂活动 |
| 智能学情 | 教师 | 班级学情、薄弱知识点、高频问题、学习排名与辅导记录 |
| 我的智慧档案 | 师生 | 学习趋势、积分、收藏、道具、答题与教学档案 |

## 核心特性

- Vue 3 + Vite 响应式界面，支持桌面端与移动端。
- Pinia 管理登录、收藏、积分与用户状态。
- Element Plus 与 ECharts 提供统一的交互组件和数据可视化。
- GSAP、Reveal 和 Three.js 支持滚动入场、数字递增、曲线绘制和轻量 3D 场景。
- 本地案例检索引擎可在未配置大模型时继续工作。
- DeepSeek/OpenAI 兼容接口通过服务端代理调用，密钥不进入浏览器构建。
- PostgreSQL 兼容层、bcrypt 密码哈希、JWT 登录和数据库迁移脚本已纳入工程。
- 数据库校验覆盖主键、唯一账号、外键引用、试卷题量与作答得分一致性。

## 技术栈

| 分层 | 技术 |
|---|---|
| 前端 | Vue 3.5、Vite 5、Vue Router、Pinia、Element Plus、Tailwind CSS |
| 图表与动效 | ECharts 5、GSAP、CSS Motion、Three.js |
| 前端数据 | Axios、json-server、LocalStorage |
| 服务端代理 | Node.js、Vercel AI SDK、OpenAI Compatible Provider |
| 数据库 | PostgreSQL、pg、JSONB |
| 身份与安全 | bcrypt、JWT |
| 测试与校验 | Node.js Test、ESLint、Vite Build |

## 团队信息

- 团队：**智勇双全队**

## 系统架构

```text
浏览器
  ├─ Vue 前端 /api
  │    ├─ json-server（本地开发）
  │    └─ PostgreSQL DB Server（云数据库模式）
  │
  └─ /llm
       └─ Node.js LLM Proxy
            ├─ 本地案例检索
            ├─ DeepSeek/OpenAI Compatible Chat
            └─ OpenAI Compatible TTS
```

### 本地模式

- `json-server` 读取 `mock/db.json`。
- 前端通过 Vite `/api` 代理访问 3001 端口。
- 登录会优先尝试 `/auth/login`，不可用时回退到本地用户集合。

### PostgreSQL 模式

- `db/schema.sql` 定义业务表与常用索引。
- `scripts/migrate-db.mjs` 将本地 mock 数据迁移到 PostgreSQL。
- `server/db-store.mjs` 提供参数化集合查询和 JSONB 数据访问。
- `server/db-server.mjs` 提供与 json-server 相近的 REST 兼容接口。
- 用户密码迁移时使用 bcrypt 哈希，不保留明文密码。

## 快速开始

### 环境要求

- Node.js 20.6 或更高版本
- npm
- Windows PowerShell 或兼容终端

### 安装与启动

```powershell
npm install

# 终端 1：本地数据服务
npm run mock

# 终端 2：前端开发服务
npm run dev
```

访问地址：

- 前端：`http://127.0.0.1:5280`
- mock API：`http://127.0.0.1:3001`

### 可选：AI 服务代理

```powershell
Copy-Item .env.server.example .env.server.local
npm run llm:proxy
```

在 `.env.server.local` 中配置服务端密钥：

- `DEEPSEEK_API_KEY`
- `DEEPSEEK_BASE_URL`
- `DEEPSEEK_MODEL`
- `TTS_BASE_URL`
- `TTS_API_KEY`
- `TTS_MODEL`

密钥只能保存在服务端环境变量中，不使用 `VITE_` 前缀。

## 演示账号

| 角色 | 账号 | 密码 | 默认页面 |
|---|---|---|---|
| 学生 | `stu` | `MechDemo!26A` | 首页 |
| 教师 | `teach` | `MechDemo!26A` | 智能教学台 |

另提供 `stu2`、`stu3` 等演示账号。

> 以上为公开演示账号，不是生产安全凭据。正式环境必须更换密码、启用真实认证并限制账号注册。

## PostgreSQL 接入

1. 在 Neon 或 Supabase 创建 PostgreSQL 实例。
2. 在 `.env.server.local` 中配置：

```env
DATABASE_URL=postgresql://user:password@host/database
JWT_SECRET=replace-with-a-random-secret
DB_SERVER_PORT=3001
ALLOWED_ORIGINS=http://127.0.0.1:5280
```

3. 执行迁移：

```powershell
npm run db:migrate
```

4. 启动数据库兼容服务：

```powershell
npm run db:server
```

迁移脚本可重复执行，并使用 `ON CONFLICT DO UPDATE` 同步集合数据。生产环境应使用强随机 `JWT_SECRET`、最小权限数据库账号和 HTTPS。

## 常用命令

| 命令 | 用途 |
|---|---|
| `npm run dev` | 启动前端开发服务 |
| `npm run mock` | 启动本地 json-server |
| `npm run db:server` | 启动 PostgreSQL 兼容数据库服务 |
| `npm run db:migrate` | 迁移 mock 数据到 PostgreSQL |
| `npm run db:check` | 校验本地 mock 数据完整性 |
| `npm run llm:proxy` | 启动 AI/语音代理 |
| `npm run test:ai` | 运行 AI Chat 与结构化输出测试 |
| `npm run test:proxy` | 运行代理来源、密钥和流式响应测试 |
| `npm run eval:retrieval` | 评测案例检索效果 |
| `npm run deps:check` | 检查前端依赖白名单 |
| `npm run lint` | 运行 ESLint |
| `npm run build` | 构建生产版本 |
| `npm run preview` | 预览构建产物 |

## 数据校验

`npm run db:check` 会检查：

- 所有集合均为数组且主键不重复。
- 用户账号唯一且角色合法。
- 案例、课程、试卷、作答等关联引用存在。
- 试卷至少包含五道题且题目数量与配置一致。
- 作答记录总分、答对题数和得分比例一致。

## 目录结构

```text
src/
  api/                 Axios 接口
  components/
    business/          业务组件
    common/            通用组件
    three/             Three.js 场景
  composables/         Vue 组合式业务逻辑
  directives/          Vue 自定义指令
  layouts/             页面布局
  router/              路由配置
  services/            外部服务适配
  stores/              Pinia 状态
  utils/               工具与聚合逻辑
  views/               页面视图

server/
  db-server.mjs        PostgreSQL HTTP 兼容服务
  db-store.mjs         PostgreSQL 参数化数据访问
  llm-proxy.mjs        DeepSeek/TTS 代理
  ai-chat.mjs          AI SDK 流式对话
  ai-structure.mjs     结构化设计建议

db/
  schema.sql           PostgreSQL 建表与索引

scripts/
  migrate-db.mjs       mock 数据迁移脚本
  validate-db.mjs      数据完整性校验
  eval-retrieval.mjs   案例检索评测

mock/
  db.json              本地演示数据
```

## 安全文册

- 不提交 `.env`、`.env.local` 或 `.env.server.local`。
- 不把 API Key、数据库连接串和 JWT Secret 写入 `VITE_` 环境变量。
- 不在前端保存明文生产密码或服务端密钥。
- 前端输入、富文本和结构化数据统一进行白名单或转义处理，不使用不受控的 `v-html`。
- 生产环境使用 HTTPS、受认证保护的数据库服务、CORS 白名单、请求限流和审计日志。
- 如密钥曾经泄露，应立即在服务商处撤销并轮换。

## 素材与许可证

项目中使用的免费图片、案例视频和品牌素材应保留来源、作者、许可链接及来源追溯信息。

- 案例素材来源配置：`public/media/cases/sources.json`
- 项目图标与插画：`src/assets/`
- 实拍源片不提交到 Git，成品视频统一放在 `public/media/cases/`

## 验证清单

提交或上线前至少执行：

```powershell
npm run db:check
npm run lint
npm run build
npm run test:ai
npm run test:proxy
npm run eval:retrieval
```

## 运行状态

- 本地开发：`json-server + Vite`
- 云数据库：保留迁移脚本和兼容服务，需配置 `DATABASE_URL`
- AI 服务：未配置密钥时本地案例引擎降级可用
- PostgreSQL 与每日道具事务限制：正式部署前应由后端完成原子校验
