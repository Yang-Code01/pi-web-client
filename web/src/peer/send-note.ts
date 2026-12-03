/**
 * 把一张记录包发给内网通里的人：**先逐张发截图、拿到条目 id，再发正文**（#882 / D521）。
 *
 * 为什么要这个顺序：对方离线时截图与正文各自排队补投，正文的投递会被「截图还没到」挡住
 * （peer 的 `deliver()` 里那道 `attachmentPending`）。截图先传，对方上线后先落文件条目、
 * 再落记录包；卡片靠帧里带的 `shots[].entryId` 把图认领进去（`bridge/src/peer-notes.ts`）。
 *
 * 从 `notesheet.ts` 搬出来，因为那个文件也顶着 D498 的行数预算。
 */
import { tr } from "../i18n/index.ts";

export interface NotePerson {
  nodeId: string;
}

export interface NoteShotIn {
  name: string;
  size: number;
  sha256: string;
}

export interface NoteBodyIn {
  title: string;
  body: string;
  kind: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  /** 截图在本机磁盘上的路径，顺序与 `shots` 一致。 */
  shots: string[];
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** 发出去（截图 + 正文）。失败抛错，调用方按自己的口吻说人话。 */
export async function sendNoteToPeer(person: NotePerson, note: NoteBodyIn, shots: NoteShotIn[]): Promise<void> {
  const shotIds: string[] = [];
  for (let i = 0; i < note.shots.length; i += 1) {
    try {
      const sent = await post<{ id?: string }>("/api/peer/sendfile", { peer: person.nodeId, path: note.shots[i] });
      shotIds.push(String(sent?.id ?? ""));
    } catch (err) {
      throw new Error(tr("第 {p1} 张图没发出去：{p2}", { p1: i + 1, p2: (err as Error).message }), { cause: err });
    }
  }
  await post("/api/peer/sendnote", {
    peer: person.nodeId,
    note: {
      title: note.title,
      body: note.body,
      kind: note.kind,
      status: note.status,
      shots: shots.map((shot, i) => (shotIds[i] ? { ...shot, entryId: shotIds[i] } : shot)),
      noteCreatedAt: note.createdAt,
      noteUpdatedAt: note.updatedAt,
    },
  });
}
