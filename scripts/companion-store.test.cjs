const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const test = require('node:test');
const { runInThisContext } = require('node:vm');
const ts = require('typescript');

const src = resolve(__dirname, '../src');

function loadSource(path, stubs, loaded) {
    if (loaded.has(path)) return loaded.get(path).exports;
    const module = { exports: {} };
    loaded.set(path, module);
    const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const importModule = (name) => {
        if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name];
        if (/^@(common|infra|renderer)\//.test(name)) {
            return loadSource(resolve(src, `${name.slice(1)}.ts`), stubs, loaded);
        }
        if (name.startsWith('.')) {
            const target = resolve(dirname(path), name);
            return loadSource(target.endsWith('.ts') ? target : `${target}.ts`, stubs, loaded);
        }
        throw new Error(`Unexpected import: ${name}`);
    };
    runInThisContext(`(function (module, exports, require) { ${compiled}\n})`, { filename: path })(
        module,
        module.exports,
        importModule,
    );
    return module.exports;
}

function loadSync() {
    const path = resolve(src, 'infra/backup/common/companionSync.ts');
    return loadSource(path, {}, new Map());
}

function createStoreHarness(t, { server = {}, radio = [], radioStorage = {} } = {}) {
    const sync = loadSync();
    const serverFiles = { ...server };
    let localRadio = radio.map((item) => ({ ...item }));
    let localLx = [];
    const storage = new Map();
    const localStorage = {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key),
    };
    const config = {
        'backup.webdav.url': 'https://example.invalid/dav',
        'backup.webdav.username': 'test',
        'backup.webdav.password': 'unused',
        'backup.webdav.syncSongs': false,
        'backup.webdav.syncRadio': true,
        'backup.webdav.syncLxSources': false,
    };
    const previousWindow = globalThis.window;
    const previousStorage = globalThis.localStorage;
    globalThis.localStorage = localStorage;
    globalThis.window = {
        '@infra/app-config': { syncConfig: async () => ({ ...config }) },
    };
    t.after(() => {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
        if (previousStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousStorage;
    });
    const stubs = {
        '@infra/backup/renderer/companionData': {
            readLocalRadioSection: async () => {
                if (radioStorage.readError) throw radioStorage.readError;
                return {
                    entries: sync.parseRadioItems(localRadio, (id) => id.startsWith('qtfm:'))
                        .entries,
                    passthrough: [],
                };
            },
            applyRadioEntries: async (entries) => {
                if (radioStorage.writeError) throw radioStorage.writeError;
                localRadio = entries.map((entry) => ({ ...entry.value }));
            },
            readLocalLxSection: async () => ({ entries: localLx, passthrough: [] }),
            applyLxEntries: async (entries) => {
                localLx = entries;
            },
        },
        '@infra/backup/common/restoreValidation': {
            parseBackupData: () => {
                throw new Error('unused');
            },
        },
        '@infra/radio/favorites': { subscribeRadioFavoriteChange: () => () => {} },
        './musicSheetStore': {
            onUserSheetsMutated: () => () => {},
            getExportableSheets: async () => [],
            getSheetMusicRaw: async () => [],
            importSheets: async () => ({ sheetsCount: 0, songsCount: 0 }),
            applySyncedSheets: async () => {},
        },
        './tauriFs': { readTextFile: async () => null, writeTextFile: async () => true },
        '../../ipc': {
            tauriInvoke: async (command, args) => {
                if (command === 'webdav_get') return serverFiles[args.path] ?? null;
                if (command === 'webdav_put') {
                    serverFiles[args.path] = args.content;
                    return null;
                }
                throw new Error(`unexpected command ${command}`);
            },
        },
    };
    const { backupStore } = loadSource(
        resolve(src, 'infra/tauriBridge/bridges/data/backupStore.ts'),
        stubs,
        new Map(),
    );
    return {
        sync,
        backupStore,
        serverFiles,
        storage,
        getRadio: () => localRadio,
    };
}

test('只同步所选分区，写入独立文件并保留移动端的在线歌单分区', async (t) => {
    const online = {
        version: 1,
        sections: {
            onlinePlaylists: { items: [{ sourceId: 'wy', playlistId: '42' }] },
            lxSources: { items: [{ name: '云端音源', script: 'keep', addedAt: 1 }] },
            futureSection: { anything: true },
        },
    };
    const harness = createStoreHarness(t, {
        server: { '/AnhePlayer/AnhePlayerSyncData.json': JSON.stringify(online) },
        radio: [{ id: 'qtfm:1', name: '一台', country: 'CN' }],
    });
    const result = await harness.backupStore.syncWebDAV();
    assert.equal(result.success, true);
    assert.equal(result.radioCount, 1);
    assert.equal(result.sheetsCount, 0);
    assert.equal(harness.serverFiles['/AnhePlayer/AnhePlayerBackup.json'], undefined);
    const written = JSON.parse(harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json']);
    assert.deepEqual(written.sections.onlinePlaylists, online.sections.onlinePlaylists);
    assert.deepEqual(written.sections.futureSection, online.sections.futureSection);
    assert.deepEqual(written.sections.lxSources, online.sections.lxSources);
    assert.deepEqual(written.sections.domesticRadio.items, [
        { id: 'qtfm:1', name: '一台', country: 'CN' },
    ]);

    const noop = await harness.backupStore.syncWebDAV();
    assert.equal(noop.success, true);
    assert.equal(noop.direction, 'noop');
});

test('收藏读取失败时不推送删除，也不推进同步基线', async (t) => {
    const radioStorage = {};
    const harness = createStoreHarness(t, {
        radio: [{ id: 'qtfm:1', name: '一台', country: 'CN' }],
        radioStorage,
    });
    assert.equal((await harness.backupStore.syncWebDAV()).success, true);
    const baseline = [...harness.storage.entries()];
    const remoteBefore = harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json'];
    radioStorage.readError = new Error('收藏读取失败');

    assert.equal((await harness.backupStore.syncWebDAV()).success, false);
    assert.deepEqual([...harness.storage.entries()], baseline);
    assert.equal(harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json'], remoteBefore);
});

test('收藏落盘失败保留旧基线，重试会拉取远端新增而不会将其误删', async (t) => {
    const radioStorage = {};
    const harness = createStoreHarness(t, {
        radio: [{ id: 'qtfm:1', name: '一台', country: 'CN' }],
        radioStorage,
    });
    assert.equal((await harness.backupStore.syncWebDAV()).success, true);
    const baseline = [...harness.storage.entries()];
    const remote = JSON.parse(harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json']);
    remote.sections.domesticRadio.items.push({ id: 'qtfm:2', name: '二台', country: 'CN' });
    harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json'] = JSON.stringify(remote);
    radioStorage.writeError = new Error('收藏写入失败');

    assert.equal((await harness.backupStore.syncWebDAV()).success, false);
    assert.deepEqual([...harness.storage.entries()], baseline);
    assert.equal(harness.getRadio().length, 1);
    radioStorage.writeError = null;
    const retried = await harness.backupStore.syncWebDAV();
    assert.equal(retried.success, true);
    assert.equal(retried.direction, 'pull');
    assert.equal(harness.getRadio().length, 2);
    assert.deepEqual(
        JSON.parse(harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json']).sections
            .domesticRadio.items,
        remote.sections.domesticRadio.items,
    );
});

test('删除经基线传播，删除与修改冲突保留仍存在的一端', async (t) => {
    const harness = createStoreHarness(t, {
        radio: [{ id: 'qtfm:1', name: '一台', country: 'CN' }],
    });
    assert.equal((await harness.backupStore.syncWebDAV()).direction, 'push');

    harness.getRadio().length = 0;
    const deleted = await harness.backupStore.syncWebDAV();
    assert.equal(deleted.direction, 'push');
    assert.equal(deleted.radioCount, 0);
    let remote = JSON.parse(harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json']);
    assert.deepEqual(remote.sections.domesticRadio.items, []);

    // 另一端新建电台后，本机空白设备拉取进来。
    remote.sections.domesticRadio.items = [{ id: 'qtfm:2', name: '二台(旧)', country: 'CN' }];
    harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json'] = JSON.stringify(remote);
    const pulled = await harness.backupStore.syncWebDAV();
    assert.equal(pulled.direction, 'pull');
    assert.deepEqual(harness.getRadio(), [{ id: 'qtfm:2', name: '二台(旧)', country: 'CN' }]);

    // 本机删除，同时另一端改名：保留仍存在的远端编辑并报告冲突。
    harness.getRadio().length = 0;
    remote = JSON.parse(harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json']);
    remote.sections.domesticRadio.items = [{ id: 'qtfm:2', name: '二台(新)', country: 'CN' }];
    harness.serverFiles['/AnhePlayer/AnhePlayerSyncData.json'] = JSON.stringify(remote);
    const conflicted = await harness.backupStore.syncWebDAV();
    assert.equal(conflicted.conflictsCount, 1);
    assert.deepEqual(harness.getRadio(), [{ id: 'qtfm:2', name: '二台(新)', country: 'CN' }]);
});
