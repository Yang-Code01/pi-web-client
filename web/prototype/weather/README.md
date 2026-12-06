# 天气面板 · 可运行原型

「需要你」栏底部那颗天气按钮点开的东西，照 macOS 天气复刻。**这是一版原型**：用来回答「长得像不像、点起来对不对、窗口变窄/字号放大会不会塌」，不是要合进来的实现。

## 怎么打开

```bash
# 单文件（推荐：自己就带数据，双击即可）
open web/prototype/weather/weather.html

# 或者起个静态服务，边改边看
node web/prototype/weather/build.mjs   # 把 src/ 打成 weather.html
```

截图/探针用的几个开关（写在 URL 的 hash 里，避免自动点）：

| hash | 作用 |
| --- | --- |
| `#pop=wind` | 直接停在「风」的详情浮层（`conditions` / `moon` / `uv` / `average` / `precip` / `visibility` / `humidity` / `pressure` 同理） |
| `#pop=conditions&day=3` | 停在某一天的详情 |
| `#map=1` | 停在空气质量大地图 |
| `#city=2` | 切到侧栏第 3 座城市 |
| `#zoom=1.5` | 模拟「字号 150%」（`#app` 上那层 zoom） |
| `#still=1` | 停掉雨丝与云飘（headless 截图要它，否则 virtual-time 走不完） |
| `#glyphs=1` | 图标墙，一眼看全部天气符号 |

## 这版里什么是真的

- **数据是真的**：`src/data.json` 是一次真实抓取的快照 —— 7 座城市的完整预报（Open-Meteo）、南京 11 个区县的边界（阿里 DataV GeoAtlas）、区县与网格的空气质量（Open-Meteo air-quality）。快照时刻 `2026-12-05T23:30+08`，所以页面里的「现在」永远是那一刻。
- **换算逻辑是真的**：CN AQI（HJ 633-2012 六项取最大）、风力等级、风向、时间话术、月相名、温度区间条，都在 `src/model.mjs` 里，正式实现直接搬。
- **交互是真的**：点模块开浮层、周条换天、城市切换、空气质量大地图（缩放 / AQI↔PM2.5）、Esc 逐层关、拖右下角改窗口大小、搜索过滤城市。

## 这版里什么是假的 / 还没做

- 桥的 `/api/weather/*` 代理、1 小时缓存、真实定位与城市搜索（正式实现才做）。
- 天气符号是手绘 SVG（12 种），不是 Apple 的 SF Symbols 原图；月相是程序化画的，不是那张照片。
- 地图没有道路与河流底图（Apple Maps 拿不到），只有区县多边形 + 地名。
- 侧栏城市卡片的「天气照片底」没做；「强对流」预警徽标按约定不做。
- i18n 只有中文；单位固定 ℃ / 米每秒 / 毫米 / 百帕。

## 目录

```
web/prototype/weather/
├── src/
│   ├── data.json      真实数据快照（379KB）
│   ├── icons.mjs      12 种彩色天气图标 + 卡片头小图标
│   ├── charts.mjs     折线/面积/柱/太阳弧/气压表/月相盘
│   ├── model.mjs      CN AQI、风力、风向、时间、月相（纯函数）
│   ├── map.mjs        区县多边形 → AQI 着色、图例
│   ├── popovers.mjs   11 个模块的详情浮层
│   ├── app.mjs        dialog 外壳 / 仪表盘 / 事件
│   └── styles.css     皮肤（正式实现整份搬去 weather/skin.css）
├── fetch.mjs          重新抓一份 data.json
├── build.mjs          打成自包含的 weather.html
└── weather.html       产物（可直接打开）
```

## 已知要调的地方（评审时按这个提）

1. 卡片普遍偏矮（4 行挤在 840px 里），平均 / 湿度 / 气压三张的信息密度要再收。
2. 天气状况卡的小时条：窗口窄时会横向滚动，macOS 是压缩字号。
3. 空气质量大地图默认视野偏大，城市中心只占中间一块。
4. 浮层的箭头几乎看不见（1px 级别），要再调。
5. 侧栏城市卡片缺少 macOS 那种「天气照片」底纹。
