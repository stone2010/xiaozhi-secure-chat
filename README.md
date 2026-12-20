# 小智密聊 · XiaoZhi Link

一个采用 **Google Material Design 3（Material You）** 风格与配色的响应式加密聊天/语音通话网站，专为**平时没有手机和电脑的朋友**设计。通过与协作者的「小智」机器人对接，实现加密消息推送、语音播报（TTS）、语音回传（ASR）与通话界面。

- 🌐 **静态部署**：零构建步骤，可直接托管在 GitHub Pages。
- 🔒 **端到端加密**：使用浏览器原生 Web Crypto API（`PBKDF2-SHA256` + `AES-256-GCM`），消息在本地加密后存储/传输，可随时点击顶部盾牌查看密文摘要。
- 📱 **双端现代适配**：桌面端侧边栏 + 移动端抽屉菜单，支持浅色 / 深色模式切换、`100dvh` 安全区适配。
- 🤖 **小智机器人桥接层**：内置 `js/adapters/xiaozhi-adapter.js` 与 JSON 协议规范，方便协作者对接。
- ⚡ **Supabase 即插即用**：内置 `js/adapters/supabase-adapter.js` 与建表脚本 `supabase/schema.sql`，填入 URL 和 Anon Key 即可切换为 Realtime 实时互通。
- ✨ **小智 AI 助手（免费）**：侧边栏「小智 AI 助手」可直接使用 xiaozhi.me 官方免费模型聊天。浏览器无法自定义 WebSocket 请求头，因此通过 `supabase/functions/xiaozhi-ai` 这个 Edge Function 在服务端完成设备协议握手；此对话不加密、不写入 Supabase 消息表。
- 📞 **AI 实时语音通话**：助手弹窗右上角的电话按钮可通过 `supabase/functions/xiaozhi-voice` 双向代理原始 Opus 音频帧，浏览器用 WebCodecs 编码 16 kHz 麦克风、解码 24 kHz TTS 音频，接通后直接说话即可。语音同样不加密、不留存。

## 目录结构

```text
├── index.html                        # 页面主结构（Material 3 布局、通话浮层、设置弹窗）
├── css/
│   └── styles.css                    # 谷歌配色与响应式样式（浅色/深色主题）
├── js/
│   ├── app.js                        # 主交互逻辑、语音录制、通话 UI
│   ├── crypto.js                     # AES-256-GCM 端到端加密工具
│   └── adapters/
│       ├── xiaozhi-adapter.js        # 小智机器人桥接适配层 & 协议定义
│       ├── xiaozhi-ai-adapter.js     # 小智免费模型 Edge Function 客户端
│       ├── xiaozhi-voice-adapter.js  # 小智原生语音通话客户端
│       └── supabase-adapter.js       # Supabase Realtime 后端适配层
└── supabase/
    ├── schema.sql                    # Supabase 建表 + RLS + Realtime 初始化 SQL
    └── functions/
        ├── xiaozhi-ai/               # 小智设备协议 → 文本回复的中转 Edge Function
        └── xiaozhi-voice/            # 小智原生语音 Opus 帧双向代理 Edge Function
```

## 接下来接入 Supabase 的步骤

1. 在 [Supabase](https://supabase.com/) 创建项目。
2. 打开 **SQL Editor**，粘贴并执行 [`supabase/schema.sql`](./supabase/schema.sql)。
3. 打开网站右上角 **设置 → Supabase 后端**：
   - 运行模式选择 **Supabase Realtime 模式**
   - 填入你的 **Project URL** 和 **Anon Public Key**
   - 设置同一个 **房间频道 ID (`room_id`)**
4. 在 **端到端加密** 标签页中，将同一份共享口令发给协作者和小智桥接服务。

## 小智机器人协作者对接协议

可在网页 **设置 → 协作接口协议** 中一键复制完整 JSON 规范。所有消息正文均位于 `ciphertext` 字段中，使用相同 `room_id` + 共享口令派生 `AES-256-GCM` 密钥进行加解密。
