# 双击启动（Windows exe）

`pi-web-client.exe` 是一层薄启动器：服务仍是本机的 Node 代码，exe 只负责拉起它、再开一个窗口。

## 用法

```bash
npm run build       # 没编译过、或更新过代码时
npm run build:exe   # 编出仓库根目录的 pi-web-client.exe（用 Windows 自带的编译器，不用装东西）
```

- **双击**：服务已经在跑就直接开窗口；没在跑就在后台启动，就绪后再开。窗口用 Edge 的应用模式（没有地址栏和标签页），没有 Edge 就用默认浏览器。
- **登录口令**：第一次开窗口前会弹框显示，点「确定」复制。以后再看用 `pi-web-client.exe --passphrase`，或打开状态目录（默认 `%LOCALAPPDATA%\pi-web-client`）的 `passphrase.txt`。
- **`pi-web-client.exe --stop`**：整组停机，等同 `npm run bridge:stop`。
- **`pi-web-client.exe --no-window`**：只启动服务，不开窗口。

## 边界

- exe 要留在仓库目录里（它往上找 `scripts/launch.mjs`）；想从桌面启动就建快捷方式。本机仍需要 Node 与 pi。
- **关窗口不停服务**，会话继续跑。要停用 `--stop` 或「设置 → 系统 → 运行」里的「全部停止」。
- 双击不会重新编译。更新走[热部署](hotdeploy.md)或手动 `npm run build`。
- 端口、地址、状态目录与 `npm start` 同一套规则。启动失败会弹框，完整输出在状态目录的 `launcher.log`。

## 怎么验

`npm run build:exe` 之后，设好 `PI_WEB_PORT` 与 `PI_WEB_STATE`（隔离端口和状态目录），依次跑 `--no-window`、`--stop`。
