/**
 * 笔记系统 v2 存储层单测：独立目录落盘、v1 幂等迁移与备份、文件夹 CRUD、
 * 置顶/标签/移动、待办计数、索引重建、附件越界防护与故障保护。
 *
 *   node --experimental-strip-types bridge/tests/notes-v2-store.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pi-notes-v2-"));
process.env.PI_WEB_STATE = TMP;

const {
  addNoteAsset,
  deleteFolder,
  getNote,
  getNoteAsset,
  indexFile,
  listFolders,
  listIndex,
  listNotes,
  moveNote,
  notesFile,
  purgeTrash,
  rebuildNotesIndex,
  removeNoteAsset,
  saveFolder,
  saveNote,
  searchNotes,
  setNoteLife,
  setNotePin,
  setNoteStatus,
  setNoteTags,
} = await import("../src/notes.ts");
const { legacyBackupFile, migratedMarkerFile } = await import("../src/notes/paths.ts");

function run(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

try {
  run("v1 bug-notes.json 幂等迁移 + 备份 + 保留原 id", () => {
    const legacyDir = path.join(TMP, "notes", "assets", "n_old1");
    fs.mkdirSync(legacyDir, { recursive: true });
    const shotFile = path.join(legacyDir, "shot-1.png");
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    fs.writeFileSync(shotFile, pngBytes);
    fs.mkdirSync(path.dirname(notesFile()), { recursive: true });
    fs.writeFileSync(
      notesFile(),
      JSON.stringify({
        version: 1,
        notes: [
          {
            id: "n_old1",
            kind: "bug",
            status: "pending",
            mode: "quick",
            title: "旧 bug 标题",
            body: "<p>旧正文</p>",
            shots: [shotFile],
            createdAt: 1000,
            updatedAt: 2000,
            archivedAt: null,
            deletedAt: null,
          },
          {
            id: "n_old2",
            kind: "idea",
            status: "broken_status",
            mode: "broken_mode",
            title: "旧想法",
            body: "<p>灵感内容</p>",
            shots: [],
            createdAt: 1100,
            updatedAt: 1500,
            archivedAt: 1600,
            deletedAt: null,
          },
        ],
      }),
    );

    const list = listNotes();
    assert.equal(list.length, 2);
    assert.ok(fs.existsSync(legacyBackupFile()), "应保留 v1 备份");
    assert.ok(fs.existsSync(migratedMarkerFile()), "应写入迁移标记");
    const n1 = getNote("n_old1");
    assert.equal(n1.folderId, "bug");
    assert.equal(n1.status, "pending");
    assert.equal(n1.assets.length, 1);
    assert.equal(n1.assets[0].inline, false);
    assert.equal(n1.shots.length, 1);
    assert.ok(fs.existsSync(n1.shots[0]), "截图应迁入独立目录");
    const n2 = getNote("n_old2");
    assert.equal(n2.folderId, "idea");
    assert.equal(n2.status, "pending", "坏旧 status 应回落默认值而非中断迁移");
    assert.equal(n2.mode, "quick", "坏旧 mode 应回落默认值而非中断迁移");
    assert.equal(n2.archivedAt, 1600);
    // 再次读取幂等，不重复。
    assert.equal(listNotes().length, 2);
  });

  run("新建笔记默认 inbox + 无状态；bug 文件夹默认待处理", () => {
    const a = saveNote({ title: "普通随笔", body: "<p>记一点东西</p>" });
    assert.equal(a.folderId, "inbox");
    assert.equal(a.status, "none");
    assert.equal(a.pinned, false);

    const b = saveNote({
      folderId: "bug",
      title: "新问题",
      body: '<ul data-type="task-list"><li data-checked="true">1</li><li data-checked="false">2</li></ul>',
      tags: ["#UI", "ui", "性能"],
      pinned: true,
    });
    assert.equal(b.status, "pending");
    assert.equal(b.pinned, true);
    assert.deepEqual(b.tags, ["UI", "性能"]);
    assert.equal(b.todoDone, 1);
    assert.equal(b.todoTotal, 2);
  });

  run("文件夹 CRUD：禁止删收件箱；删文件夹只把笔记移回 inbox", () => {
    assert.throws(() => deleteFolder("inbox"), /收件箱/);
    const f = saveFolder({ name: "项目管理", icon: "book" });
    const sub = saveFolder({ name: "Q4", parentId: f.id });
    assert.ok(listFolders().some((x) => x.id === f.id));
    const n = saveNote({ folderId: f.id, title: "里程碑" });
    const res = deleteFolder(f.id);
    assert.equal(res.deleted, true);
    assert.equal(res.movedNotes, 1);
    const moved = getNote(n.id);
    assert.equal(moved.folderId, "inbox", "笔记应移回 inbox");
    const idxEntry = listIndex().entries.find((e) => e.id === n.id);
    assert.equal(idxEntry.updatedAt, moved.updatedAt, "删文件夹后索引 updatedAt 应同步更新");
    assert.equal(listIndex().entries[0].id, n.id, "删文件夹后索引应按 updatedAt 降序重排");
    assert.equal(listFolders().find((x) => x.id === sub.id).parentId, null, "子文件夹上提一级");
  });

  run("置顶 / 标签 / 移动 / 状态 / 归档 / 垃圾箱清理", () => {
    const n = saveNote({ title: "流转测试", body: "<p>关键字alpha</p>" });
    assert.equal(setNotePin(n.id, true).pinned, true);
    assert.deepEqual(setNoteTags(n.id, ["测试", "#前端"]).tags, ["测试", "前端"]);
    assert.equal(moveNote(n.id, "idea").folderId, "idea");
    assert.equal(setNoteStatus(n.id, "done").status, "done");
    assert.equal(searchNotes({ q: "alpha" }).length, 1);
    assert.equal(searchNotes({ q: "#前端" }).length, 1);
    assert.equal(searchNotes({ tag: "测试" }).length, 1);
    setNoteLife(n.id, "trashed");
    assert.equal(searchNotes({ q: "alpha", view: "active" }).length, 0);
    assert.equal(searchNotes({ q: "alpha", view: "trash" }).length, 1);
    const purged = purgeTrash([n.id]);
    assert.deepEqual(purged, [n.id]);
    assert.equal(getNote(n.id), null);
  });

  run("附件上传、读取与删除 + 路径越界拦截", () => {
    const n = saveNote({ title: "带附件笔记" });
    const dataUrl = `data:text/plain;base64,${Buffer.from("hello note").toString("base64")}`;
    const out = addNoteAsset(n.id, { name: "../evil.txt", dataUrl, inline: false });
    assert.equal(out.asset.name, "evil.txt");
    assert.ok(out.url.includes("/api/notes/asset?"));
    const got = getNoteAsset(n.id, out.asset.id);
    assert.ok(got);
    assert.equal(fs.readFileSync(got.abs, "utf8"), "hello note");
    assert.equal(getNoteAsset(n.id, "../../etc/passwd"), null);
    assert.equal(removeNoteAsset(n.id, out.asset.id).assets.length, 0);
    assert.equal(fs.existsSync(got.abs), false);
  });

  run("index.json 丢失可从 items/ 全量重建", () => {
    const before = listIndex().entries.length;
    fs.rmSync(indexFile(), { force: true });
    const rebuilt = rebuildNotesIndex();
    assert.equal(rebuilt.length, before);
  });

  run("index.json 损坏时拒写保护，不覆盖坏文件", () => {
    const bad = "{ broken json";
    fs.writeFileSync(indexFile(), bad);
    assert.deepEqual(listNotes(), []);
    assert.throws(() => saveNote({ title: "不该覆盖" }), /这次改动没有保存/);
    assert.equal(fs.readFileSync(indexFile(), "utf8"), bad);
  });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
