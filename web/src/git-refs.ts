/**
 * `/api/git/refs` 的回包：直接用桥那份形状（同 `web/src/frames.ts` 的做法）。
 *
 * 前端手抄一份的话，桥端加字段（比如 `checkouts`）不会有任何编译期提示，
 * `api.gitRefs()` 的返回类型就会和真实回包对不上。
 */
export type { GitRefs } from "../../bridge/src/git-refs.ts";
