/*
 * PROTOTYPE — 一次性状态机原型（不进生产，不进 main 产品代码）
 * 纯函数 reducer：无 DOM、无时钟、无网络。副作用通过 state.effects（本步新产生的副作用）表达，页面只负责画出来。
 * 回答的问题：spec #1115 的「两层开关 + 在场判断 + 置前/深链 + 解释 dialog」模型，在边界与并发场景下是否符合直觉？
 */
(function (root) {
  "use strict";

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function initialState(overrides) {
    const base = {
      today: "2026-12-08", // 本地自然日（跨午夜测试时直接改成 2026-12-09）
      config: {
        enabled: true, // A 层：自动呼出总开关（永久）
        mutedDay: null, // A 层：今日临时关闭（YYYY-MM-DD）
        explainNever: false, // B 层：解释提示以后不再弹
        explainMutedDay: null, // B 层：解释提示今日不再弹
      },
      clients: {
        c1: { label: "浏览器窗口 A（本机）", channel: "local", connected: true, visibleFocused: false },
      },
      sessions: {
        s1: { id: "s1", name: "支付网关重构", isScratch: false, owned: true, muted: false, pending: {} },
        s2: { id: "s2", name: "订单库存对账", isScratch: false, owned: true, muted: false, pending: {} },
        sScratch: { id: "sScratch", name: "随手问", isScratch: true, owned: true, muted: false, pending: {} },
      },
      seenItemIds: [], // 本桥进程内已呼出过的 itemId（内存去重）
      focusJob: null, // { itemId, sessionId, extraItemIds: [], deadlineLabel }
      lastOutcome: null, // { tone: "act"|"skip"|"info", text: string }
      effects: [], // 桥刚发出的外部动作（模拟日志）
      page: {
        currentSessionId: "s1",
        url: "http://127.0.0.1:7864/",
        highlightedItemId: null,
        notice: null,
        dialog: null, // 同一时间最多一个解释 dialog（对象非 null 即开着）
        dialogOpens: 0, // 累计弹出次数（用来观察“同一待答/多个待答弹了几次”）
      },
      nextSeq: 100,
    };
    return Object.assign(base, clone(overrides || {}));
  }

  function effectiveEnabled(state) {
    return state.config.enabled && state.config.mutedDay !== state.today;
  }
  function effectiveExplain(state) {
    return !state.config.explainNever && state.config.explainMutedDay !== state.today;
  }
  function anyLocalPresent(state) {
    return Object.values(state.clients).some((c) => c.channel === "local" && c.connected && c.visibleFocused);
  }
  function hasLocalClient(state) {
    return Object.values(state.clients).some((c) => c.channel === "local" && c.connected);
  }
  function deepLink(state, itemId, sessionId) {
    return `http://127.0.0.1:7864/?autoOpen=${encodeURIComponent(itemId)}#/s/${encodeURIComponent(sessionId)}`;
  }
  function findPending(state, sessionId, itemId) {
    const s = state.sessions[sessionId];
    return s && s.pending[itemId] ? s.pending[itemId] : null;
  }

  // 页面落地行为（WS 置前成功 或 深链打开页面，最终都走这一段）
  function applyLanding(next, { sessionId, itemId, source }) {
    const item = findPending(next, sessionId, itemId);
    if (source === "deeplink") {
      // 模拟深链参数已被 replaceState 抹掉、hash 保留
      next.page.url = `http://127.0.0.1:7864/#/s/${encodeURIComponent(sessionId)}`;
    }
    next.page.currentSessionId = sessionId;
    if (!item) {
      next.page.highlightedItemId = null;
      next.page.notice = "落地时该提问/审批已经被处理掉了，不再弹解释。";
      return { landed: false, why: "stale" };
    }
    next.page.highlightedItemId = itemId;
    next.page.notice = null;
    if (effectiveExplain(next)) {
      const isUpdate = Boolean(next.page.dialog);
      next.page.dialog = {
        itemId,
        sessionId,
        sessionName: next.sessions[sessionId].name,
        kind: item.kind,
        summary: item.summary,
        questionCount: item.questionCount,
        source,
      };
      next.page.dialogOpens += isUpdate ? 0 : 1;
      return { landed: true, dialog: isUpdate ? "updated" : "opened" };
    }
    next.page.notice = "已自动切到该会话并高亮待答卡；解释提示已被关闭（今日或永久），故不弹解释。";
    return { landed: true, dialog: "suppressed" };
  }

  function explainSkipReason(cfg, today) {
    if (cfg.explainNever) return "解释提示已「以后不再提示」";
    if (cfg.explainMutedDay === today) return "解释提示已「今日不再提示」（明天恢复）";
    return "";
  }

  function reduce(prev, action) {
    const state = clone(prev);
    state.effects = [];
    const act = (kind, detail, extra) => {
      state.effects.push(Object.assign({ kind, detail }, extra || {}));
    };
    const skip = (text) => {
      state.lastOutcome = { tone: "skip", text };
    };
    const good = (text) => {
      state.lastOutcome = { tone: "act", text };
    };
    const info = (text) => {
      state.lastOutcome = { tone: "info", text };
    };

    switch (action.type) {
      case "arrive": {
        // action: { kind: "ask"|"approval", sessionId, itemId, summary, questionCount }
        const session = state.sessions[action.sessionId];
        if (!session) return state;
        const item = {
          id: action.itemId,
          kind: action.kind,
          summary: action.summary,
          questionCount: action.questionCount || 1,
          createdDay: state.today,
        };
        session.pending[action.itemId] = item;
        act(
          "ws-broadcast",
          `${action.kind === "ask" ? "ask.add" : "approval.add"} → 所有页面更新角标（待答照常显示）`,
          { itemId: action.itemId },
        );

        // ---- 以下是自动呼出的判定 ----
        if (!effectiveEnabled(state)) {
          const why = !state.config.enabled
            ? "自动呼出总开关已永久关闭"
            : "今日临时关闭自动打开生效中（跨午夜自动恢复）";
          skip(`只正常显示角标，未呼出浏览器：${why}。`);
          return state;
        }
        if (session.isScratch) {
          skip("这是随手问（scratch）会话，按规则不触发正式会话的自动呼出。");
          return state;
        }
        if (!session.owned) {
          skip("会话由终端占用（网页只读，审批要回终端做），跳过自动呼出。");
          return state;
        }
        if (session.muted) {
          skip(`会话「${session.name}」已被设为静音，按规则不自动呼出打扰。`);
          return state;
        }
        if (state.seenItemIds.includes(action.itemId)) {
          skip(`待答项 ${action.itemId} 在本次桥运行中已经自动呼出过一次（同一待答只呼出一次），不重复弹。`);
          return state;
        }
        if (anyLocalPresent(state)) {
          skip("已有本机浏览器页面正处于「可见 + 有焦点」，判断人正盯着屏幕看，不拉窗也不开标签。");
          return state;
        }

        state.seenItemIds.push(action.itemId);

        // 若已经有一个置前任务在跑：合并进当前任务，不并行跑两个置前脚本（原型探索点 P-1）
        if (state.focusJob) {
          if (state.focusJob.itemId !== action.itemId && !state.focusJob.extraItemIds.includes(action.itemId)) {
            state.focusJob.extraItemIds.push(action.itemId);
          }
          info(
            `已有一个置前任务正在进行（目标 ${state.focusJob.itemId}）。新待答 ${action.itemId} 合并进这次置前，不并行再拉一次浏览器。`,
          );
          return state;
        }

        const deep = deepLink(state, action.itemId, action.sessionId);
        if (!hasLocalClient(state)) {
          state.page.url = deep;
          act("openPage", `没有任何本机页面连着 → 默认浏览器打开深链：${deep}`, { url: deep });
          const r = applyLanding(state, { sessionId: action.sessionId, itemId: action.itemId, source: "deeplink" });
          good(
            `无本机页面：直接深链打开并切到「${state.sessions[action.sessionId].name}」。${r.dialog === "opened" ? "弹出了解释 dialog。" : "未弹解释 dialog（解释开关已关）。"}`,
          );
          return state;
        }

        // 有本机页面但人没在看：先尝试拉回已有窗口
        state.focusJob = { itemId: action.itemId, sessionId: action.sessionId, extraItemIds: [] };
        act("focusWindow", `拉起一次性 Windows 置前脚本（最多等约 2.5–3 秒），匹配「… · pi / (n) … · pi」窗口`);
        info(
          `正在尝试把已有浏览器窗口拉回前台（目标 ${action.itemId}，会话「${session.name}」）。置前结果尚未返回……你可以趁这几秒模拟「用户在手机上答掉了」或「又来个新待答」。`,
        );
        return state;
      }

      case "focusResult": {
        // action: { ok: boolean }
        const job = state.focusJob;
        if (!job) {
          info("当前没有正在进行的置前任务，忽略这次置前回调。");
          return state;
        }
        state.focusJob = null;
        const item = findPending(state, job.sessionId, job.itemId);

        // 复查 1：主目标在置前途中被答掉 → 看看合并进来的额外待答里还有没有活着的
        let targetJob = item ? job : null;
        let replacement = null;
        if (!item) {
          for (const extraId of job.extraItemIds) {
            for (const sid of Object.keys(state.sessions)) {
              if (findPending(state, sid, extraId)) {
                replacement = { sessionId: sid, itemId: extraId };
                break;
              }
            }
            if (replacement) break;
          }
          if (replacement) targetJob = { sessionId: replacement.sessionId, itemId: replacement.itemId };
        } else if (job.extraItemIds.length > 0) {
          // 主目标还在，但也有合并项：只落主目标一次，其余留在各自会话待答列表里
          info(
            `本次置前顺带合并了 ${job.extraItemIds.length} 个其他待答（${job.extraItemIds.join("、")}），只切到主目标一次，其余留在角标里。`,
          );
        }

        if (!targetJob) {
          skip(
            `置前完成前，目标 ${job.itemId}${job.extraItemIds.length ? " 及合并的待答" : ""} 已被处理掉：取消呼出，不拉窗也不开深链（没有拿过期信息烦人）。`,
          );
          return state;
        }

        // 复查 2：置前的这几秒里 A 层被用户关掉了
        if (!effectiveEnabled(state)) {
          skip(`置前刚返回，但用户在这几秒内把「自动呼出」关了（今日/永久）：尊重最新开关，放弃呼出。`);
          return state;
        }

        const deep = deepLink(state, targetJob.itemId, targetJob.sessionId);
        if (action.ok) {
          // 选一个本机客户端发 auto.open.show（优先第一个连着的本机客户端）
          const localId = Object.keys(state.clients).find(
            (id) => state.clients[id].channel === "local" && state.clients[id].connected,
          );
          act(
            "ws-send",
            `置前成功 → 不新开标签，只给本机客户端 ${localId} 发 auto.open.show（其余本机页面只收到角标）`,
            { clientId: localId },
          );
          const r = applyLanding(state, { sessionId: targetJob.sessionId, itemId: targetJob.itemId, source: "ws" });
          good(
            `置前成功：复用已有浏览器窗口，切到「${state.sessions[targetJob.sessionId].name}」${r.dialog === "opened" ? "并弹出解释 dialog。" : r.dialog === "updated" ? "，已有解释 dialog 原地更新（未叠第二层）。" : "，未弹解释（B 层已关）。"}`,
          );
        } else {
          state.page.url = deep;
          act("openPage", `置前失败 / 被 Windows 前台锁拦住 / 超时 → 回退默认浏览器打开深链：${deep}`, { url: deep });
          const r = applyLanding(state, {
            sessionId: targetJob.sessionId,
            itemId: targetJob.itemId,
            source: "deeplink",
          });
          good(
            `置前没成功，已用 openPage 打开一个新标签深链兜底。${r.dialog === "opened" ? "弹出了解释 dialog。" : "未弹解释（B 层已关）。"}`,
          );
        }
        return state;
      }

      case "answerItem": {
        const item = findPending(state, action.sessionId, action.itemId);
        if (item) {
          delete state.sessions[action.sessionId].pending[action.itemId];
          act("ws-broadcast", `${action.itemId} 已被回答/审批 → ask.remove / approval.remove（角标减少）`);
          if (state.page.highlightedItemId === action.itemId) state.page.highlightedItemId = null;
          if (state.page.dialog && state.page.dialog.itemId === action.itemId) {
            // 待答已在别处答掉：开着的解释 dialog 自动收起，避免对着已处理的问题表态
            state.page.dialog = null;
            info(`已处理 ${action.itemId}；因为它弹出的解释 dialog 也一并自动收起了。`);
            return state;
          }
          info(
            `已在别处处理 ${action.itemId}。${state.focusJob && state.focusJob.itemId === action.itemId ? "注意：它对应的置前任务还在跑，等回调时会被复查拦截。" : ""}`,
          );
          return state;
        }
        return state;
      }

      case "dialogChoice": {
        // action: { choice: "ack" | "esc" | "explain-today" | "explain-never" | "mute-today" | "disable-forever" }
        const d = state.page.dialog;
        if (!d) return state;
        const c = action.choice;
        state.page.dialog = null;
        if (c === "ack" || c === "esc") {
          info(
            "点了「知道了」（或 Esc / ×）：只关掉这一次解释，任何开关都没改。下次满足条件且解释开关还开着，仍会再解释。",
          );
          return state;
        }
        if (c === "explain-today") {
          state.config.explainMutedDay = state.today;
          good(
            `已写配置 explainMutedDay = ${state.today}：今天内后续自动呼出照常打开浏览器，但不再弹解释；明天解释自动恢复。`,
          );
          return state;
        }
        if (c === "explain-never") {
          state.config.explainNever = true;
          good("已写配置 explainNever = true：以后都不再弹解释 dialog，但自动呼出浏览器功能仍保持开启。");
          return state;
        }
        if (c === "mute-today") {
          state.config.mutedDay = state.today;
          good(
            `已写配置 mutedDay = ${state.today}：今天临时关闭自动打开浏览器，明天 00:00 后自动恢复。解释提示开关未受影响。`,
          );
          return state;
        }
        if (c === "disable-forever") {
          state.config.enabled = false;
          good("已写配置 enabled = false：永久关闭自动打开浏览器，只能去「设置 → 外观 → 对话」重新开启。");
          return state;
        }
        return state;
      }

      case "setting": {
        // action: { key: "enabled" | "mutedToday" | "resumeToday" | "explainNever" | "resetExplain" }
        const k = action.key;
        if (k === "enabled") {
          state.config.enabled = !state.config.enabled;
          act("save", `写配置 enabled = ${state.config.enabled}`);
          info(
            `设置里把「自动呼出总开关」改为 ${state.config.enabled ? "开启" : "关闭"}。${state.config.mutedDay === state.today && state.config.enabled ? "注意：mutedDay 仍是今天，所以今天仍不会呼出（状态胶囊会提示「今日临时关闭中」）。" : ""}`,
          );
        } else if (k === "mutedToday") {
          state.config.mutedDay = state.today;
          act("save", `写配置 mutedDay = ${state.today}`);
          good("在设置里点了「今日临时关闭」：今天不再自动打开，明天自动恢复。");
        } else if (k === "resumeToday") {
          state.config.mutedDay = null;
          act("save", "写配置 mutedDay = null");
          good("在设置里点了「立即恢复今日自动打开」：清掉 mutedDay，今天剩余时间恢复自动呼出。");
        } else if (k === "explainNever") {
          state.config.explainNever = !state.config.explainNever;
          act("save", `写配置 explainNever = ${state.config.explainNever}`);
          info(`设置里「自动打开时弹出原因说明」改为 ${!state.config.explainNever ? "开启" : "关闭"}。`);
        } else if (k === "resetExplain") {
          state.config.explainNever = false;
          state.config.explainMutedDay = null;
          act("save", "清 explainNever 与 explainMutedDay");
          good("点了「恢复首次说明提示」：无论之前选了今日还是永久不解释，现在都恢复了。");
        }
        return state;
      }

      case "client": {
        // action: { id, patch } — patch: { connected?, visibleFocused?, channel? }
        if (action.id === "new-local") {
          const id = `c${Object.keys(state.clients).length + 1}`;
          state.clients[id] = {
            label: `浏览器窗口 ${id}（本机）`,
            channel: "local",
            connected: true,
            visibleFocused: false,
          };
          info(`新开了一个本机浏览器标签 ${id}（后台未聚焦）。`);
          return state;
        }
        const c = state.clients[action.id];
        if (!c) return state;
        Object.assign(c, action.patch);
        info(`更新了客户端「${c.label}」状态。`);
        return state;
      }

      case "sessionFlag": {
        const s = state.sessions[action.sessionId];
        if (s && typeof action.muted === "boolean") s.muted = action.muted;
        if (s && typeof action.owned === "boolean") s.owned = action.owned;
        info(`会话「${s ? s.name : action.sessionId}」标记已更新。`);
        return state;
      }

      case "midnight": {
        // 把日期往后推一天，模拟过午夜（配置里的 mutedDay / explainMutedDay 原样留在盘上，靠日期比较自然失效）
        const [y, m, d] = state.today.split("-").map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d + 1));
        state.today = dt.toISOString().slice(0, 10);
        info(
          `时钟走过午夜，本地今天变成 ${state.today}。盘上存的 mutedDay / explainMutedDay 若还是昨天的日期，比较时自然失效（无需清理定时器）。`,
        );
        return state;
      }

      default:
        return state;
    }
  }

  const api = {
    initialState,
    reduce,
    effectiveEnabled,
    effectiveExplain,
    anyLocalPresent,
    hasLocalClient,
    explainSkipReason,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.AutoOpenEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
