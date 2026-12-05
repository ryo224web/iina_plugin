/*
 * Multi Playlist for IINA
 * 複数のプレイリストを保存し、サイドバー / プラグインメニューから切り替える。
 *
 * データは @data/playlists.json に保存する（全ウィンドウ共通）。
 * 各操作の前に毎回ファイルを読み直すので、複数ウィンドウで開いていても
 * 最新状態を基準に更新される。
 */

const { core, mpv, playlist, sidebar, menu, event, utils, file, preferences, console } = iina;

const STORE_PATH = "@data/playlists.json";

// ---------- 保存データ ----------

function newId() {
  return "pl_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 1e6).toString(36);
}

function defaultStore() {
  const id = newId();
  return { version: 1, active: id, lists: [{ id: id, name: "プレイリスト 1", items: [] }] };
}

function loadStore() {
  try {
    if (file.exists(STORE_PATH)) {
      const text = file.read(STORE_PATH);
      if (text) {
        const data = JSON.parse(text);
        if (data && Array.isArray(data.lists) && data.lists.length > 0) {
          if (!findList(data, data.active)) data.active = data.lists[0].id;
          return data;
        }
      }
    }
  } catch (e) {
    console.error("playlists.json の読み込みに失敗: " + e);
  }
  const store = defaultStore();
  saveStore(store);
  return store;
}

function saveStore(store) {
  try {
    file.write(STORE_PATH, JSON.stringify(store, null, 2));
  } catch (e) {
    console.error("playlists.json の保存に失敗: " + e);
    core.osd("プレイリストの保存に失敗しました");
  }
}

function findList(store, id) {
  for (let i = 0; i < store.lists.length; i++) {
    if (store.lists[i].id === id) return store.lists[i];
  }
  return null;
}

// ---------- IINA 側の再生リスト ----------

function currentItems() {
  return playlist.list().map(function (item) {
    return { filename: item.filename, title: item.title || null };
  });
}

function sameItems(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].filename !== b[i].filename) return false;
  }
  return true;
}

function displayName(item) {
  if (item.title) return item.title;
  let name = item.filename || "";
  const q = name.indexOf("?");
  if (/^[a-z]+:\/\//i.test(name) && q >= 0) name = name.substring(0, q);
  name = name.replace(/\/+$/, "");
  name = name.substring(name.lastIndexOf("/") + 1);
  try {
    name = decodeURIComponent(name);
  } catch (e) {
    /* そのまま */
  }
  return name || item.filename;
}

/** 保存済みリストを IINA の再生リストに読み込む（既存の再生リストは置き換え） */
function loadIntoPlayer(list, startIndex) {
  const items = list.items;
  if (items.length === 0) {
    // 再生中の曲は止めず、それ以外の項目だけ消す（stop するとウィンドウが閉じる設定があるため）
    mpv.command("playlist-clear", []);
    core.osd("「" + list.name + "」は空です。曲を追加して保存してください");
    return;
  }
  const start = Math.max(0, Math.min(startIndex || 0, items.length - 1));
  mpv.command("loadfile", [items[0].filename, "replace"]);
  for (let i = 1; i < items.length; i++) {
    mpv.command("loadfile", [items[i].filename, "append"]);
  }
  if (start > 0) playlist.play(start);
  core.osd("プレイリスト: " + list.name);
}

// ---------- 操作 ----------

/** 切り替え前に、今の再生リストをアクティブなリストへ保存するか判断する */
function maybeSaveBeforeSwitch(store) {
  const active = findList(store, store.active);
  if (!active) return;
  const cur = currentItems();
  if (cur.length === 0 || sameItems(cur, active.items)) return;

  const mode = preferences.get("onSwitch") || "ask";
  let save = false;
  if (mode === "save") save = true;
  else if (mode === "ask") {
    save = utils.ask("現在の再生リストに変更があります。\n「" + active.name + "」に保存してから切り替えますか？\n（キャンセル = 保存せずに切り替え）");
  }
  if (save) active.items = cur;
}

function switchTo(id, startIndex) {
  const store = loadStore();
  const target = findList(store, id);
  if (!target) return;
  if (store.active !== id) maybeSaveBeforeSwitch(store);
  store.active = id;
  saveStore(store);
  loadIntoPlayer(target, startIndex);
  refreshAll();
}

function saveCurrentTo(id) {
  const store = loadStore();
  const target = findList(store, id || store.active);
  if (!target) return;
  target.items = currentItems();
  saveStore(store);
  core.osd("「" + target.name + "」に " + target.items.length + " 件保存しました");
  refreshAll();
}

function createList(name, fromCurrent) {
  const store = loadStore();
  const n = (name || "").trim() || "プレイリスト " + (store.lists.length + 1);
  const list = { id: newId(), name: n, items: fromCurrent ? currentItems() : [] };
  store.lists.push(list);
  saveStore(store);
  refreshAll();
  return list;
}

function promptCreate(fromCurrent) {
  const name = utils.prompt("新しいプレイリストの名前");
  if (name === undefined || name === null) return;
  createList(name, fromCurrent);
}

function renameList(id) {
  const store = loadStore();
  const list = findList(store, id);
  if (!list) return;
  const name = utils.prompt("「" + list.name + "」の新しい名前");
  if (name === undefined || name === null || !name.trim()) return;
  list.name = name.trim();
  saveStore(store);
  refreshAll();
}

function duplicateList(id) {
  const store = loadStore();
  const list = findList(store, id);
  if (!list) return;
  store.lists.push({ id: newId(), name: list.name + " のコピー", items: list.items.slice() });
  saveStore(store);
  refreshAll();
}

function deleteList(id) {
  const store = loadStore();
  const list = findList(store, id);
  if (!list) return;
  if (store.lists.length <= 1) {
    core.osd("最後のプレイリストは削除できません");
    return;
  }
  if (!utils.ask("「" + list.name + "」を削除しますか？（ファイル自体は削除されません）")) return;
  store.lists = store.lists.filter(function (l) { return l.id !== id; });
  if (store.active === id) store.active = store.lists[0].id;
  saveStore(store);
  refreshAll();
}

function moveList(id, delta) {
  const store = loadStore();
  const i = store.lists.findIndex(function (l) { return l.id === id; });
  const j = i + delta;
  if (i < 0 || j < 0 || j >= store.lists.length) return;
  const tmp = store.lists[i];
  store.lists[i] = store.lists[j];
  store.lists[j] = tmp;
  saveStore(store);
  refreshAll();
}

function addCurrentFileTo(id) {
  const url = core.status.url;
  if (!url) {
    core.osd("再生中のファイルがありません");
    return;
  }
  const store = loadStore();
  const list = findList(store, id);
  if (!list) return;
  list.items.push({ filename: url, title: null });
  saveStore(store);
  core.osd("「" + list.name + "」に追加しました");
  refreshAll();
}

function removeItem(id, index) {
  const store = loadStore();
  const list = findList(store, id);
  if (!list || index < 0 || index >= list.items.length) return;
  list.items.splice(index, 1);
  saveStore(store);
  refreshAll();
}

function moveItem(id, index, delta) {
  const store = loadStore();
  const list = findList(store, id);
  if (!list) return;
  const j = index + delta;
  if (index < 0 || j < 0 || index >= list.items.length || j >= list.items.length) return;
  const tmp = list.items[index];
  list.items[index] = list.items[j];
  list.items[j] = tmp;
  saveStore(store);
  refreshAll();
}

// ---------- サイドバー ----------

function stateForView(selectedId) {
  const store = loadStore();
  const cur = currentItems();
  const active = findList(store, store.active);
  return {
    active: store.active,
    selected: selectedId && findList(store, selectedId) ? selectedId : store.active,
    dirty: !!active && cur.length > 0 && !sameItems(cur, active.items),
    nowPlaying: core.status.url || null,
    lists: store.lists.map(function (l) {
      return {
        id: l.id,
        name: l.name,
        items: l.items.map(function (it) {
          return { filename: it.filename, name: displayName(it) };
        }),
      };
    }),
  };
}

let viewSelected = null;

function pushState() {
  sidebar.postMessage("state", stateForView(viewSelected));
}

function refreshAll() {
  pushState();
  buildMenu();
}

sidebar.onMessage("ready", function () { pushState(); });
sidebar.onMessage("refresh", function () { pushState(); });
sidebar.onMessage("select", function (d) { viewSelected = d.id; pushState(); });
sidebar.onMessage("switch", function (d) { switchTo(d.id, d.index || 0); });
sidebar.onMessage("save", function (d) { saveCurrentTo(d.id); });
sidebar.onMessage("create", function (d) {
  const name = utils.prompt("新しいプレイリストの名前");
  if (name === undefined || name === null) return;
  const list = createList(name, !!(d && d.fromCurrent));
  viewSelected = list.id;
  pushState();
});
sidebar.onMessage("rename", function (d) { renameList(d.id); });
sidebar.onMessage("duplicate", function (d) { duplicateList(d.id); });
sidebar.onMessage("delete", function (d) {
  deleteList(d.id);
  viewSelected = null;
  pushState();
});
sidebar.onMessage("moveList", function (d) { moveList(d.id, d.delta); });
sidebar.onMessage("addCurrent", function (d) { addCurrentFileTo(d.id); });
sidebar.onMessage("removeItem", function (d) { removeItem(d.id, d.index); });
sidebar.onMessage("moveItem", function (d) { moveItem(d.id, d.index, d.delta); });

// ---------- プラグインメニュー ----------

function buildMenu() {
  const store = loadStore();
  menu.removeAllItems();
  store.lists.forEach(function (l, i) {
    const opts = { selected: l.id === store.active };
    if (i < 9) opts.keyBinding = "Ctrl+Alt+" + (i + 1);
    menu.addItem(menu.item(l.name + "（" + l.items.length + "）", function () { switchTo(l.id, 0); }, opts));
  });
  menu.addItem(menu.separator());
  menu.addItem(menu.item("現在の再生リストをアクティブなリストに保存", function () { saveCurrentTo(null); }));
  menu.addItem(menu.item("現在の再生リストから新規作成…", function () { promptCreate(true); }));
  menu.addItem(menu.item("空のプレイリストを新規作成…", function () { promptCreate(false); }));
  menu.addItem(menu.item("サイドバーを表示", function () { sidebar.show(); }));
  menu.forceUpdate();
}

// ---------- 起動 ----------

event.on("iina.window-loaded", function () {
  sidebar.loadFile("sidebar.html");
  buildMenu();
});

event.on("iina.file-loaded", function () { refreshAll(); });
event.on("mpv.playlist-count.changed", function () { pushState(); });
