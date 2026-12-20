# 小智密聊 · XiaoZhi Link

面向普通用户的聊天网站：注册账号、加好友、单聊；也可以直接和小智 AI 助手打字或语音聊天。

- 注册（邮箱 + 密码 + 用户名）/ 登录（邮箱或用户名 + 密码）
- 好友申请、接受 / 忽略、好友列表；进入「好友聊天」先选好友，再进入单聊
- 小智 AI 助手：免费文本与实时语音通话（xiaozhi.me 设备协议）
- 4 位数字设备配对码，24 小时有效、一次性使用
- 清爽简洁的界面，浅色 / 深色模式，移动端适配

## 目录结构

```text
├── index.html                        # 页面结构：登录、聊天、AI 助手、好友与设备
├── css/styles.css                    # 样式与主题
├── js/
│   ├── app.js                        # 主逻辑：登录、好友、消息、AI、语音通话
│   ├── crypto.js                     # AES-256-GCM 加密工具
│   └── adapters/
│       ├── xiaozhi-ai-adapter.js     # 小智文本 AI 客户端
│       └── xiaozhi-voice-adapter.js  # 小智语音通话客户端
└── supabase/
    ├── schema.sql                    # 初始化消息表
    ├── schema_social.sql             # 账号资料、好友、配对码、权限
    └── functions/
        ├── xiaozhi-ai/               # 文本回复中转（过滤模型泄漏的工具调用行）
        ├── xiaozhi-voice/            # Opus 音频双向代理
        ├── username-login/           # 用户名登录（服务端解析邮箱）
        └── device-pair/              # 设备配对码兑换接口
```

## 数据库初始化

在 Supabase SQL Editor 依次执行：

1. `supabase/schema.sql`
2. `supabase/schema_social.sql`

并开启 `messages`、`friend_requests`、`friends` 的 Realtime。

## 设备配对接口

ESP 设备无法用浏览器账号登录时，先在网页「好友与设备」生成 4 位配对码，再由设备调用：

```http
POST https://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/device-pair
Content-Type: application/json

{"code":"1234"}
```

成功返回：

```json
{"ok":true,"user_id":"...","username":"...","display_name":"...","room_id":"main-room"}
```

配对码只能使用一次，24 小时后失效。设备拿到 `user_id` 后即可按原有小智桥接协议收发消息。

## 说明

- 聊天消息在浏览器加密后存储；AI 对话和语音不加密、不留存。
- 小智免费模型原生面向语音设备，回复偏短；长文本提示词会被服务端拒绝，因此没有做系统提示词注入。
- 语音通话需要最新版 Chrome / Edge，并在浏览器弹窗中允许麦克风权限。接通后直接说话，停顿约 0.7 秒后会自动提交给小智并继续听下一句，无需任何额外按钮。
- 上行使用 libopus WASM 编码的 16 kHz 单声道、60 ms Opus 包，与服务端固定 60 ms 解码严格对齐；浏览器 WebCodecs 产生的 20 ms Opus 包会被服务端静默丢弃。
