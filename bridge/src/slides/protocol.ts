/**
 * 演示文稿（.pptx / .ppt）前后端共享协议类型（纯类型 + 常量，无运行依赖）。
 *
 * 通过 eslint.config.mjs 的 SHARED_BRIDGE 白名单被 `web` import：
 * 形状、文本 run、切换、节、写回操作这些结构由桥端解析、前端自绘与写回，
 * 两边必须共用同一份定义（同 `scratch-shot-protocol.ts` 的约定）。
 */

export type SlidesFormat = "pptx" | "ppt" | "unknown";

export interface SlidesRun {
  t: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** 字号，单位 pt。 */
  fontSize?: number;
  fontFamily?: string;
  /** `#rrggbb`。 */
  color?: string;
  alpha?: number;
  highlight?: string;
  href?: string;
  /** 内部跳页：目标幻灯片的 part（pptx）或序号键。 */
  linkPart?: string;
  linkSlideIndex?: number;
  /** 上下标偏移百分比（正为上标，负为下标）。 */
  baseline?: number;
}

export interface SlidesPara {
  level?: number;
  align?: "l" | "ctr" | "r" | "just" | "dist";
  /** 项目符号字符；null 表示显式无符号；undefined 表示未指定（继承）。 */
  bullet?: string | null;
  bulletColor?: string;
  marL?: number;
  indent?: number;
  /** 行距倍数（1.2 = 120%）。 */
  lineSpacing?: number;
  /** 段前/段后间距，单位 pt。 */
  spaceBefore?: number;
  spaceAfter?: number;
  rtl?: boolean;
  runs: SlidesRun[];
}

export interface SlidesTextBody {
  paras: SlidesPara[];
  /** 文本框内垂直对齐。 */
  anchor?: "t" | "ctr" | "b";
  wrap?: boolean;
  /** 文字方向：`horz` / `eaVert` / `vert` / `vert270`。 */
  vert?: string;
  lIns?: number;
  tIns?: number;
  rIns?: number;
  bIns?: number;
  anchorCtr?: boolean;
  autofit?: "none" | "norm" | "sp";
  normFontScale?: number;
}

export type SlidesFill =
  | { kind: "none" }
  | { kind: "solid"; color: string; alpha?: number }
  | { kind: "grad"; angle: number; stops: { pos: number; color: string; alpha?: number }[] }
  | { kind: "blip"; src: string; alpha?: number }
  | { kind: "pattern"; fg: string; bg: string; preset: string };

export interface SlidesLine {
  color?: string;
  alpha?: number;
  /** 线宽，单位 EMU。 */
  width?: number;
  dash?: string;
  headEnd?: string;
  tailEnd?: string;
}

export interface SlidesTableCell {
  text: SlidesTextBody;
  fill?: SlidesFill;
  gridSpan?: number;
  rowSpan?: number;
  /** 合并格里的延续格：不单独绘制。 */
  covered?: boolean;
}

export interface SlidesEffect {
  kind: "shadow" | "glow";
  color: string;
  alpha?: number;
  blur?: number;
  dx?: number;
  dy?: number;
}

export interface SlidesShape {
  id: string;
  name: string;
  kind: "shape" | "pic" | "line" | "table" | "graphic";
  /** 位置与尺寸（EMU，已换算到页面绝对坐标，组内变换已展开）。 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 顺时针旋转角度（度）。 */
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** 占位符类型（title/ctrTitle/subTitle/body/dt/ftr/sldNum…）与 idx。 */
  phType?: string;
  phIdx?: number;
  /** true = 该文本框的内容为空（编辑态可显示版式提示，放映时不显示）。 */
  emptyPlaceholder?: boolean;
  placeholderText?: string;
  text?: SlidesTextBody;
  fill?: SlidesFill;
  line?: SlidesLine;
  effects?: SlidesEffect[];
  /** OOXML 预设形状名（rect / roundRect / ellipse…）。 */
  geom?: string;
  /** 预设几何调整值：`adj1`… 或 `adj` 字典。 */
  adj?: Record<string, number>;
  /** 自定义几何 SVG path 与它的坐标系宽高。 */
  custPath?: string;
  custPathW?: number;
  custPathH?: number;
  hidden?: boolean;
  /** 图片来自源 part（媒体文件在 zip 内的路径，或老 .ppt 的 `bin:<index>`）。 */
  src?: string;
  /** 图片裁剪比例（0..1，left/top/right/bottom）。 */
  crop?: { l: number; t: number; r: number; b: number };
  /** 表格数据（kind === "table"）。 */
  table?: {
    cols: number[];
    rows: { h: number; cells: SlidesTableCell[] }[];
  };
  /** 非原生绘制对象（chart / diagram / ole / media）：若有回退图片已放进 src，否则画占位卡。 */
  graphicKind?: "chart" | "diagram" | "ole" | "media";
  graphicLabel?: string;
  /** 原生图表的可读摘要（柱/折线/饼），有它前端直接画矢量图表，不退成占位卡。 */
  chart?: {
    type: "bar" | "line" | "pie" | "area";
    horizontal?: boolean;
    stacked?: boolean;
    title?: string;
    categories: string[];
    series: { name: string; values: number[]; color?: string }[];
  };
  /** 外部超链接或内部跳页（点对象触发）。 */
  href?: string;
  linkPart?: string;
  linkSlideIndex?: number;
  action?: "next" | "prev" | "first" | "last" | "end";
}

export interface SlidesBg {
  fill?: SlidesFill;
  refIdx?: number;
}

export interface SlidesTransition {
  /** 效果名：`fade` / `push` / `wipe` / `cut` / `none`…（子元素 tag 名）。 */
  kind: string;
  dir?: string;
  spd?: string;
  durMs?: number;
  advClick: boolean;
  /** 自动换片时间（毫秒）。 */
  advTm?: number;
  sound?: boolean;
}

export interface SlidesAnimTarget {
  spid: string;
  presetClass?: number;
  presetId?: number;
  presetSubtype?: number;
  delayMs?: number;
  durMs?: number;
}

export interface SlidesAnimGroup {
  trigger: "click" | "withPrev" | "afterPrev";
  targets: SlidesAnimTarget[];
}

export interface SlidesMasterInfo {
  part: string;
  bg?: SlidesBg;
  /** 母版上的装饰形状（不含纯占位符提示文本）。 */
  shapes: SlidesShape[];
  colorMap: Record<string, string>;
}

export interface SlidesLayoutInfo {
  part: string;
  masterPart: string;
  name: string;
  type: string;
  showMasterSp: boolean;
  bg?: SlidesBg;
  /** 版式里的装饰形状（非占位符图形）。 */
  shapes: SlidesShape[];
}

export interface SlidesSectionInfo {
  id: string;
  name: string;
  /** 该节包含的 `p:sldId` 数字 id 列表（按文件里记录的来；渲染时按幻灯片顺序归组）。 */
  slideIds: number[];
}

export interface SlidesComment {
  author: string;
  text: string;
  dt?: string;
  x?: number;
  y?: number;
}

export interface SlidesSlideSummary {
  /** 数字 slide id（`p:sldId/@id`）；老 .ppt 为序号 + 100。 */
  id: number;
  /** 稳定引用键：pptx 是 part 路径（如 `ppt/slides/slide3.xml`），老 .ppt 是 `slide:<序号>`。 */
  part: string;
  index: number;
  title: string;
  hidden: boolean;
  transition: SlidesTransition;
  sectionId?: string;
  notesPreview: string;
  /** 大纲视图用的文本条目（标题 + 正文层级）。 */
  outline: { text: string; level: number; shapeId: string }[];
  commentCount: number;
}

export interface SlidesSlide {
  id: number;
  part: string;
  index: number;
  hidden: boolean;
  bg?: SlidesBg;
  transition: SlidesTransition;
  shapes: SlidesShape[];
  notes: string;
  comments: SlidesComment[];
  anim: SlidesAnimGroup[];
  layoutPart?: string;
}

export interface SlidesTheme {
  name: string;
  /** 12 槽主题色（`dk1` `lt1` `dk2` `lt2` `accent1`…`hlink` `folHlink`），值为 `#rrggbb`。 */
  colors: Record<string, string>;
  fonts: { major?: string; minor?: string };
}

export interface SlidesShowSettings {
  loop?: boolean;
  from?: number;
  to?: number;
  showAnimation?: boolean;
}

export interface SlidesMeta {
  format: SlidesFormat;
  /** 只读（老 .ppt / 加密包 / 暂不可写的格式）：页管理与备注都不给写。 */
  readOnly: boolean;
  readOnlyReason?: string;
  width: number;
  height: number;
  title: string;
  theme: SlidesTheme;
  masters: SlidesMasterInfo[];
  layouts: SlidesLayoutInfo[];
  sections: SlidesSectionInfo[];
  slides: SlidesSlideSummary[];
  commentsEnabled: boolean;
  hasNotes: boolean;
  show: SlidesShowSettings;
  firstSlideNumber: number;
  /** 解析器没吃透、已在画布上做了降级的特性名（提示给用户看，不静默装懂）。 */
  degraded: string[];
}

/**
 * 页级写回操作。
 * `refId` 给同批次里新建/复制的页起一个临时引用名，后续操作的 `part` / `afterPart` /
 * `beforePart` / `setSections.sections[].parts` 可以写 `@refId` 指到它（前端本地未保存队列重放用）。
 */
export type SlidesPageWriteOp =
  | {
      t: "newSlide";
      afterPart: string | null;
      layoutPart?: string;
      source?: "blank" | "duplicate";
      fromPart?: string;
      refId?: string;
    }
  | { t: "dupSlide"; part: string; refId?: string }
  | { t: "delSlide"; part: string }
  | { t: "moveSlide"; part: string; afterPart: string | null }
  | { t: "hideSlide"; part: string; hidden: boolean }
  | { t: "setNotes"; part: string; text: string }
  | { t: "addSection"; name: string; beforePart: string | null }
  | { t: "renameSection"; id: string; name: string }
  | { t: "removeSection"; id: string }
  | { t: "moveSection"; id: string; dir: -1 | 1 }
  | { t: "setSections"; sections: { id: string; name: string; parts: string[] }[] };

export interface SlidesWriteResult {
  mtime: number;
  size: number;
  /** 写回后 slides 的顺序与数量可能变了：桥回新的 meta 摘要供前端无闪烁替换。 */
  meta: SlidesMeta;
  backupPath: string;
}

/** 版式显示名：WPS 中文通用叫法（来自本机 WPS Slide Layout 资源的名字清单）。 */
export const SLIDE_LAYOUT_LABELS: Record<string, string> = {
  title: "标题幻灯片",
  tx: "标题和内容",
  twoColTx: "两栏内容",
  twoObjTx: "比较",
  txTwoObj: "比较",
  objTx: "内容与标题",
  picTx: "图片与标题",
  secHead: "节标题",
  twoTxTwoObj: "比较",
  titleOnly: "仅标题",
  blank: "空白",
  obj: "标题和内容",
  txAndObj: "标题和文本在内容上方",
  objAndTx: "标题，内容与文本",
  chart: "标题和图表",
  chartAndTx: "标题，图表与文本",
  tbl: "标题和表格",
  vertTx: "竖排文字",
  vertTitleAndTx: "竖版标题与文本",
  twoObj: "两栏内容",
  custom: "自定义版式",
};

export const SECTION_EXT_URI = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";

/** 标准 sRGB 演示色板：「开始 → 字色 / 背景色」色板用的公开 Office 配色语法。 */
export const STANDARD_PALETTE = [
  "#FFFFFF",
  "#000000",
  "#E7E6E6",
  "#44546A",
  "#4472C4",
  "#ED7D31",
  "#A5A5A5",
  "#FFC000",
  "#5B9BD5",
  "#70AD47",
  "#F2F2F2",
  "#7F7F7F",
  "#D0CECE",
  "#D6DCE4",
  "#D9E2F3",
  "#FBE5D6",
  "#EDEDED",
  "#FFF2CC",
  "#DDEBF7",
  "#E2EFDA",
  "#BFBFBF",
  "#595959",
  "#AEAAAA",
  "#8F9BBC",
  "#B4C6E7",
  "#F8CBAD",
  "#DBDBDB",
  "#FFE699",
  "#BDD7EE",
  "#C5E0B4",
  "#808080",
  "#3B3838",
  "#757070",
  "#6578B3",
  "#8EA9DB",
  "#F4B183",
  "#C9C9C9",
  "#FFD966",
  "#9DC3E6",
  "#A9D18E",
  "#404040",
  "#262626",
  "#3A3838",
  "#323F4F",
  "#2F5597",
  "#C55A11",
  "#7B7B7B",
  "#BF8F00",
  "#2E75B6",
  "#548235",
];
