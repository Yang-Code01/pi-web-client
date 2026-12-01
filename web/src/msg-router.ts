/**
 * WS 帧的模块认领表（docs/PLAN-app-split.md 第 0 阶段）。
 *
 * `App.onMessage` 先按登记顺序问一遍这里的处理器，谁返回 `true` 就算认领、后面不再看；
 * 都不认领才走 App 自己那个 switch。从 app.ts 拆出去的模块把自己的 `case` 一起带走，
 * 在这里登记一个处理器即可，不用一次性重写整段 switch。
 *
 * 处理器里抛的异常不吞：跟原来写在 switch 里一样，冒到 `onMessage` 的调用方。
 */
// 帧是 bridge 送来的 JSON，字段因帧而异；与 App.onMessage 一致用 any，各模块按自己的帧收窄。
export type MsgHandler = (msg: any) => boolean;

export class MsgRouter {
  private readonly handlers: MsgHandler[] = [];

  /** 登记一个处理器；返回的函数把它摘掉（模块销毁时用）。 */
  add(handler: MsgHandler): () => void {
    this.handlers.push(handler);
    return () => {
      const at = this.handlers.indexOf(handler);
      if (at >= 0) this.handlers.splice(at, 1);
    };
  }

  /** 按登记顺序分发；有处理器认领就返回 `true`。 */
  dispatch(msg: any): boolean {
    // 拷一份再遍历：处理器里摘掉自己（一次性的等待）不会让下一个被跳过。
    for (const handler of [...this.handlers]) {
      if (handler(msg)) return true;
    }
    return false;
  }
}
