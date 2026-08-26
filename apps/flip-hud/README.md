# Flip HUD

外屏语音 HUD —— 为 **Galaxy Z Flip6 封面屏（3.4 吋 / 720×748）** 做的快速对话 App。

```
   ┌──────────────┐
   │ ● 待命   ZH 🔊│   状态栏
   │      ▼        │
   │   ╭──────╮    │   转盘：拖动 / 滑动切换 Agent
   │   │  ◈   │    │   6 个 Agent 各有自己的系统提示与配色
   │   │ 助手  │    │
   │   ╰──────╯    │
   │   按住说话     │
   │      (◉)  ⌨   │   按住 = 说话，松开 = 送出
   └──────────────┘
```

按住麦克风说话 → 松开 → 屏幕上流式打出文字回复。整个交互单手、不用看键盘。

## 组成

| 文件 | 作用 |
|---|---|
| `server.ts` | Bun 服务：托管静态 HUD + 把提问以 SSE 代理到 Claude Messages API（API key 不下发到手机） |
| `lib.ts` | 纯函数：配置校验、历史裁剪、SSE 编码（有单元测试） |
| `agents.json` | 转盘上的 Agent：名称、图标、配色、系统提示、模型参数 |
| `public/` | HUD 前端（原生 JS + SVG 转盘 + Web Speech API），装成 PWA |

模型默认 `claude-opus-5`，`effort: low`、`max_tokens: 2048` —— 外屏要的是一眼能读完的短答案，所以提示词和上限都往「短」调。

## 跑起来

```bash
export ANTHROPIC_API_KEY=sk-ant-...
bun run flip-hud            # 等同 bun run apps/flip-hud/server.ts
```

默认监听 `0.0.0.0:8787`。环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | 监听地址 |
| `FLIP_HUD_TOKEN` | 空 | 设了之后所有请求要带 `?t=<token>`（局域网外可见时务必设） |
| `FLIP_HUD_TLS_CERT` / `_KEY` | 空 | 提供证书就跑 HTTPS |
| `FLIP_HUD_AGENTS` | `agents.json` | 换一套 Agent 配置 |

`agents.json` 每次请求都会重新读取，改完提示词直接再按一次说话即可，不用重启。

## 让手机连上（麦克风必须是 secure context）

浏览器只在 `localhost` 或 `https://` 下开放语音识别。三选一：

**A. Tailscale（最推荐，出门也能用）**

```bash
tailscale serve --bg 8787          # 得到 https://<机器名>.ts.net
```

真证书、免局域网限制，手机装了 Tailscale 就能用。

**B. USB 直连（临时试最快）**

```bash
adb reverse tcp:8787 tcp:8787      # 手机的 localhost:8787 → 电脑
```

手机上开 `http://localhost:8787` —— localhost 本身就是 secure context，麦克风直接可用。

**C. 局域网 + 自签证书**

```bash
./apps/flip-hud/scripts/gen-cert.sh 192.168.1.23
FLIP_HUD_TLS_CERT=apps/flip-hud/certs/cert.pem \
FLIP_HUD_TLS_KEY=apps/flip-hud/certs/key.pem \
FLIP_HUD_TOKEN=$(openssl rand -hex 8) bun run flip-hud
```

手机开 `https://192.168.1.23:8787/?t=<token>`，第一次点「继续访问」接受警告。token 会存进 localStorage，之后从图标启动也带着。

> 连不上麦克风时 HUD 不会瘫痪：点右下 `⌨` 直接打字，功能一样。

## 装到封面屏

1. 手机（内屏）用 **Samsung Internet** 或 Chrome 打开上面的地址。
2. 菜单 → **添加到主屏幕** —— manifest 里是 `display: fullscreen`，启动后没有地址栏。
3. 先在内屏点一次说话，把**麦克风权限**授权掉（外屏弹权限框很难点）。
4. 允许 App 上封面屏：**设置 → 高级功能 → Labs → 封面屏可用应用**（One UI 6.1.1）里打开 Flip HUD。
   想要完整的外屏应用抽屉，装 **Good Lock → MultiStar → Launcher Widget**。
5. 合上盖子，从外屏启动。`wakeLock` 会在使用中保持外屏常亮。

## 操作

| 动作 | 结果 |
|---|---|
| 转盘上拖动 / 划一圈 | 切 Agent，每格一次震动反馈，松手吸附 |
| 点某个刻度 | 直接跳到那个 Agent |
| 按住 ◉ | 开始听（波纹动画 + 实时识别文字显示在按钮上方） |
| 松开 ◉ | 送出，回复流式打在屏幕上，底部显示耗时 / token |
| `×` 或 Esc | 回到转盘 |
| `ZH` | 循环识别语言 ZH → EN → JA |
| `🔊` | 朗读回复（speechSynthesis） |
| `⌨` | 打字输入（没麦克风权限时的兜底） |
| 空格键 / 方向键 | 桌面浏览器上调试用：空格 = 按住说话，左右 = 切 Agent |

每个 Agent 各自记 8 轮对话（存在手机 localStorage），发请求时只带最近 `historyTurns` 轮。

## 换 Agent

编辑 `agents.json`：

```json
{
  "id": "sql",
  "name": "查库",            // 转盘中心显示，≤4 字最好看
  "glyph": "⌗",             // 单个字符/emoji，画在刻度上
  "accent": "#38bdf8",       // 选中时整个 HUD 的主色
  "system": "…",             // 系统提示：一定要写「短、纯文本、无 Markdown」
  "maxTokens": 1024,         // 可选，覆盖 defaults
  "effort": "low"            // low | medium | high | xhigh | max
}
```

系统提示是外屏体验的关键：约束长度、禁止 Markdown、禁止反问，答案才能一眼读完。

## 测试

```bash
bun test ./apps/flip-hud/__tests__/lib.test.ts
```
