/**
 * 局域网市场 · 发布弹窗来源收藏的页面侧控制器。
 *
 * 真数据在桥接端 `<state>/market/favorites.json`（走 `market.favorites.get` / `market.favorites.set` 帧）；
 * 这里只持页面这一份：点星标先本地反转生效（不等回包），桥回包再全量校准。
 * git 仓库目录的仓名集合跟着 `market.list` 回包刷新，供发布面板「git 发布」芯片用。
 */
import type { LanPublishModalHandle } from "./lan-publish-form.ts";
import { gitRepoNamesFromItems } from "./lan-publish-filter.ts";

export interface LanPublishFavoritesHost {
  send: (frame: Record<string, unknown>) => void;
  reqId: () => string;
  modal: () => LanPublishModalHandle | null;
}

export class LanPublishFavorites {
  private readonly h: LanPublishFavoritesHost;
  private keys: string[] = [];
  private inflight: string | null = null;
  /** git 仓库目录的仓名（小写），发布面板拿来判「git 发布」。 */
  gitRepos: ReadonlySet<string> = new Set();

  constructor(h: LanPublishFavoritesHost) {
    this.h = h;
  }

  keySet(): ReadonlySet<string> {
    return new Set(this.keys);
  }

  /** 打开发布弹窗时拉一次桥端收藏名单。 */
  load(): void {
    const reqId = this.h.reqId();
    this.inflight = reqId;
    this.h.send({ type: "market.favorites.get", reqId });
  }

  /** 点星标：先本地反转，再带 `on` 写给桥（幂等，连点不打架）。 */
  toggle(key: string): void {
    const next = new Set(this.keys);
    const on = !next.has(key);
    if (on) next.add(key);
    else next.delete(key);
    this.apply([...next]);
    this.h.send({ type: "market.favorites.set", reqId: this.h.reqId(), key, on });
  }

  /** 市场清单刷新后重算 git 仓名并通知弹窗。 */
  setGitItems(items: readonly { publisher?: unknown; id?: unknown }[]): void {
    this.gitRepos = gitRepoNamesFromItems(items);
    this.h.modal()?.updateGitRepos(this.gitRepos);
  }

  /** `market.favorites` 回包（读或切换的响应）：带 keys 且没报错就校准。 */
  onFrame(msg: Record<string, unknown>): void {
    const rid = typeof msg.reqId === "string" ? msg.reqId : null;
    if (this.inflight && rid === this.inflight) this.inflight = null;
    const keys = Array.isArray(msg.keys) ? msg.keys.filter((k): k is string => typeof k === "string") : null;
    if (keys && !msg.error) this.apply(keys);
  }

  private apply(keys: readonly string[]): void {
    this.keys = [...keys];
    this.h.modal()?.updateFavorites(this.keys);
  }
}
