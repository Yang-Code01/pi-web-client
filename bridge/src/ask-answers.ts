/**
 * 问卷作答的清洗与附图落盘（`sessions.ts` 的 `answerAsk` 调它；从那里搬出来，也是为了让 sessions.ts 不超体积预算）。
 *
 * 网页作答时输入框里带的图片随答案送来（base64）。这里把它们写进 pi 的 agent 目录，路径追加到
 * 这一题的答案文字里：提问工具（`@juicesharp/rpiv-ask-user-question`）生成的结果是纯文字，没有图片的位置，
 * 模型用 read 就能看到。只认常见图片 MIME，不把任意二进制写进磁盘。
 */
import fs from "node:fs";
import path from "node:path";
import { agentDir } from "./paths.ts";
import type { AskAnswer, AskQuestion } from "./sessions.ts";

export interface AskImage {
  data: string;
  mimeType: string;
}

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** 认得出的图片（MIME 在白名单里、带数据）；其余整张丢掉。 */
export function askImagesOf(raw: unknown): AskImage[] {
  if (!Array.isArray(raw)) return [];
  const out: AskImage[] = [];
  for (const it of raw as Record<string, unknown>[]) {
    const data = typeof it?.data === "string" ? it.data : "";
    const mimeType = typeof it?.mimeType === "string" ? it.mimeType.toLowerCase() : "";
    if (data && EXT[mimeType]) out.push({ data, mimeType });
  }
  return out;
}

/** 多选题：选中的序号 + 另写的话 + 附图；什么都没有就不算答。 */
function cleanMulti(q: AskQuestion, got: AskAnswer, images: AskImage[]): AskAnswer | null {
  const picks = [...new Set((got.picks ?? []).map(Number))]
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= q.options.length)
    .sort((a, b) => a - b);
  const text = q.allowOther === false ? "" : String(got.text ?? "").trim();
  if (!picks.length && !text && !images.length) return null;
  const label = [...picks.map((n) => q.options[n - 1].label), ...(text ? [text] : [])].join("、");
  return {
    id: q.id,
    value: label,
    label,
    picks,
    ...(text ? { text } : {}),
    ...(images.length ? { images } : {}),
  };
}

/** 单选 / 自由题：值必须来自给出的选项，除非这题允许自己写。 */
function cleanSingle(q: AskQuestion, got: AskAnswer, images: AskImage[]): AskAnswer | null {
  // 带了图就是在写话，不是点选：值恰好撞上选项 value 也按自写处理，否则图片会被静默丢掉。
  const known = q.options.find((o) => o.value === got.value && !(images.length && q.allowOther !== false));
  if (known)
    return { id: q.id, value: known.value, label: known.label, wasCustom: false, index: q.options.indexOf(known) + 1 };
  if (q.allowOther === false) return null;
  return {
    id: q.id,
    value: String(got.value),
    label: String(got.label ?? got.value),
    wasCustom: true,
    ...(images.length ? { images } : {}),
  };
}

/** 答案逐题对齐问题；答不完整返回 null（调用方保持等待作答）。 */
export function cleanAskAnswers(questions: AskQuestion[], answers: AskAnswer[]): AskAnswer[] | null {
  const clean: AskAnswer[] = [];
  for (const q of questions) {
    const got = answers.find((a) => a.id === q.id);
    if (!got) continue;
    const images = q.allowOther === false ? [] : askImagesOf(got.images);
    const one = q.multiSelect ? cleanMulti(q, got, images) : cleanSingle(q, got, images);
    if (one) clean.push(one);
  }
  return clean.length === questions.length ? clean : null;
}

const safeName = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "x";

/**
 * 把答案里的图片落盘，路径追加进答案文字；返回的答案不再带 base64，WS 帧与工具结果都用这一份。
 * 目录：`<agentDir>/ask-images/<会话>/<问卷>/<题id>-<序号>.<ext>`。
 */
export function stashAskImages(
  answers: AskAnswer[],
  opts: { sessionId: string; askId: string; dir?: string },
): AskAnswer[] {
  const base = path.join(
    opts.dir ?? path.join(agentDir(), "ask-images"),
    safeName(opts.sessionId),
    safeName(opts.askId),
  );
  return answers.map((a) => {
    const { images, ...rest } = a;
    const list = askImagesOf(images);
    if (!list.length) return rest;
    const notes = list
      .map((img, i) => {
        const file = path.join(base, `${safeName(a.id)}-${i + 1}.${EXT[img.mimeType]}`);
        try {
          fs.mkdirSync(base, { recursive: true });
          fs.writeFileSync(file, Buffer.from(img.data.replace(/^data:[^,]*,/, ""), "base64"));
          return `[附图] ${file}`;
        } catch (err) {
          return `[附图保存失败] ${(err as Error).message}`;
        }
      })
      .join("\n");
    const value = [rest.value, notes].filter(Boolean).join("\n\n");
    return { ...rest, value, label: rest.value ? value : notes };
  });
}
