/** 聊天里的计划卡跳到执行面板后：把计划区滚进视野并闪一下。 */
export function jumpToExecPlan(host: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const box = host?.querySelector<HTMLElement>(".exec-plan");
    if (!box) return;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    box.classList.add("exec-flash");
    window.setTimeout(() => box.classList.remove("exec-flash"), 1200);
  });
}
