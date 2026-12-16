// 本地音乐扫描完整性：纯函数 + 模拟数据，不读用户曲库、不调用 syncScanFolders。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function loadModule(file, context, imports = {}) {
    const filename = resolve(__dirname, '../src/infra/tauriBridge/bridges', file);
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    runInNewContext(
        outputText,
        {
            ...context,
            exports,
            require(id) {
                assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
                return imports[id];
            },
        },
        { filename },
    );
    return exports;
}

function scanFor(platform) {
    return loadModule(
        'data/localMusicScan.ts',
        {},
        { './pathUtils': loadModule('data/pathUtils.ts', { globalContext: { platform } }) },
    );
}

// 单首标签重读只用内存曲库和原生桩，不读写用户音乐文件。
function metadataHarness(
    items,
    readMeta = async () => ({ title: '新歌名', artist: '新歌手', album: '新专辑', year: '2026' }),
) {
    const data = { folders: [], items };
    const calls = { reads: 0, saves: 0, notifications: 0, snapshots: [] };
    class MemoryFile {
        async load() {
            return data;
        }
        scheduleSave() {
            calls.saves += 1;
        }
    }
    const pathUtils = loadModule('data/pathUtils.ts', { globalContext: { platform: 'win32' } });
    const { localMusicStore } = loadModule(
        'data/localMusicStore.ts',
        { window: {}, setTimeout: () => 1, console },
        {
            nanoid: { nanoid: () => 'unused' },
            '@common/constant': {
                INTERNAL_SLIM_KEY: '__slim',
                LOCAL_PLUGIN_NAME: 'local',
                SUPPORTED_AUDIO_EXTS: [],
            },
            '@infra/appConfig/common/constant': { CONTEXT_BRIDGE_KEY: 'config' },
            './jsonFile': { JsonFileStore: MemoryFile },
            './mediaMetaStore': { mediaMetaStore: {} },
            './musicSheetStore': {
                musicSheetStore: {
                    syncLocalMusicMetadata: async (rows) =>
                        calls.snapshots.push(JSON.parse(JSON.stringify(rows))),
                },
            },
            './localMusicScan': scanFor('win32'),
            './localTagEncoding': { needsLocalMetadataEncodingRepair: () => false },
            './pathUtils': pathUtils,
            './wmaTranscode': { isWmaPath: () => false, probeWmaMeta: async () => ({}) },
            './tauriFs': { getUserDataFile: () => 'unused-memory.json' },
            '../../ipc': {
                tauriInvoke: async (command, args) => {
                    assert.equal(command, 'local_parse_meta');
                    calls.reads += 1;
                    return readMeta(args.filePath);
                },
            },
        },
    );
    localMusicStore.onLibraryChanged(() => {
        calls.notifications += 1;
    });
    return { data, calls, store: localMusicStore };
}

test('标签保存后按精确文件路径重读，保留曲库 ID 和归属并同步歌单队列', async () => {
    const original = {
        platform: 'local',
        id: 'local-id',
        filePath: 'C:\\Music\\one.mp3',
        title: '旧歌名',
        artist: '旧歌手',
        album: '',
        scanFolderId: 'folder',
        createdAt: 12,
        duration: 100,
    };
    const unrelated = { ...original, id: 'other-id', filePath: 'C:\\Music\\one.mp3.bak' };
    const h = metadataHarness([original, unrelated]);
    const target = {
        platform: 'qq',
        id: 'downloaded-id',
        title: '在线旧标题',
        artist: '',
        album: '',
        localPath: 'C:/Music/ONE.mp3',
    };
    const refreshed = await h.store.refreshFileMetadata(target, target.localPath);
    assert.equal(refreshed.title, '新歌名');
    assert.equal(refreshed.year, '2026');
    assert.equal(original.title, '新歌名');
    assert.equal(original.id, 'local-id');
    assert.equal(original.scanFolderId, 'folder');
    assert.equal(original.createdAt, 12);
    assert.equal(unrelated.title, '旧歌名');
    assert.equal(h.calls.notifications, 1);
    assert.equal(h.calls.saves, 1);
    assert.ok(
        h.calls.snapshots[0].some((row) => row.platform === 'local' && row.id === 'local-id'),
    );
    assert.ok(
        h.calls.snapshots[0].some(
            (row) => row.platform === 'qq' && row.id === 'downloaded-id' && row.title === '新歌名',
        ),
    );
});

test('未扫描下载文件可同步原歌曲快照，但不会创建假曲库记录或扫描目录', async () => {
    const h = metadataHarness([]);
    const target = { platform: 'qq', id: 'id', title: '标题', artist: '', album: '' };
    await h.store.refreshFileMetadata(target, 'C:\\Music\\one.mp3');
    assert.equal(h.data.items.length, 0);
    assert.equal(h.calls.saves, 0);
    assert.equal(h.calls.snapshots[0][0].id, 'id');
    assert.equal(h.calls.notifications, 1);
});

test('单首标签读取失败或目标路径不一致时保留原曲库和歌单快照', async () => {
    const original = {
        platform: 'local',
        id: 'id',
        filePath: 'C:\\Music\\one.mp3',
        title: '原标题',
        artist: '',
        album: '',
    };
    const h = metadataHarness([original], async () => {
        throw new Error('读取失败');
    });
    const target = { ...original, localPath: original.filePath };
    await assert.rejects(
        h.store.refreshFileMetadata(target, original.filePath),
        /读取本地音频标签失败/,
    );
    await assert.rejects(
        h.store.refreshFileMetadata(target, 'C:\\Music\\other.mp3'),
        /路径与目标歌曲不一致/,
    );
    assert.equal(original.title, '原标题');
    assert.equal(h.calls.reads, 1);
    assert.equal(h.calls.saves, 0);
    assert.equal(h.calls.snapshots.length, 0);
    assert.equal(h.calls.notifications, 0);
});

const file = (path, size = 1, mtime = 1000) => ({ path, size, mtime });
const row = (path, size = 1, mtime = 1000) => ({
    filePath: path,
    fileSize: size,
    fileMtime: mtime,
});

test('完整扫描：新增 / 变更 / 未变 / 删除', () => {
    const { diffScannedFolder } = scanFor('win32');
    const result = diffScannedFolder({
        folderPath: 'C:\\Music',
        diskFiles: [
            file('C:\\Music\\a.flac'),
            file('C:\\Music\\b.flac', 2, 2000),
            file('C:\\Music\\same.flac'),
        ],
        incompletePaths: [],
        dbRows: [
            row('C:\\Music\\b.flac', 1, 1000),
            row('C:\\Music\\gone.flac'),
            row('C:\\Music\\same.flac'),
        ],
    });
    assert.deepEqual(
        Array.from(result.added, (f) => f.path),
        ['C:\\Music\\a.flac'],
    );
    assert.deepEqual(
        Array.from(result.changed, (f) => f.path),
        ['C:\\Music\\b.flac'],
    );
    assert.equal(result.unchanged, 1);
    assert.deepEqual(
        Array.from(result.removed, (r) => r.filePath),
        ['C:\\Music\\gone.flac'],
    );
});

test('Windows：大小写不产生删除+新增，目录边界不误伤同名前缀', () => {
    const { diffScannedFolder } = scanFor('win32');

    const sameFile = diffScannedFolder({
        folderPath: 'c:/MUSIC/',
        diskFiles: [file('C:\\Music\\A.flac')],
        dbRows: [row('c:\\music\\a.FLAC')],
    });
    assert.equal(sameFile.added.length, 0);
    assert.equal(sameFile.changed.length, 1);
    assert.equal(sameFile.removed.length, 0);

    const boundary = diffScannedFolder({
        folderPath: 'C:\\Music',
        diskFiles: [],
        incompletePaths: ['C:\\Music\\Live'],
        dbRows: [
            row('C:\\Music\\Live\\a.flac'),
            row('C:\\Music\\LIVE\\b.flac'),
            row('C:\\Music\\Live2\\c.flac'),
        ],
    });
    assert.deepEqual(
        Array.from(boundary.removed, (r) => r.filePath),
        ['C:\\Music\\Live2\\c.flac'],
    );
});

test('POSIX：区分大小写、反斜杠是文件名正文、根目录边界正确', () => {
    const { diffScannedFolder } = scanFor('linux');

    const boundary = diffScannedFolder({
        folderPath: '/Music/',
        diskFiles: [],
        incompletePaths: ['/Music/live'],
        dbRows: [
            row('/Music/live/a.flac'),
            row('/Music/Live/b.flac'),
            row('/Music/live2/c.flac'),
            row('/Music/live\\d.flac'),
        ],
    });
    assert.deepEqual(
        Array.from(boundary.removed, (r) => r.filePath),
        ['/Music/Live/b.flac', '/Music/live2/c.flac', '/Music/live\\d.flac'],
    );

    const root = diffScannedFolder({
        folderPath: '/',
        diskFiles: [],
        incompletePaths: ['/Music'],
        dbRows: [row('/Music/a.flac'), row('/Other/b.flac')],
    });
    assert.deepEqual(
        Array.from(root.removed, (r) => r.filePath),
        ['/Other/b.flac'],
    );
});

test('单个条目 metadata 失败按精确路径保护，不是字符串前缀', () => {
    const { diffScannedFolder } = scanFor('win32');
    const result = diffScannedFolder({
        folderPath: 'C:\\Music',
        diskFiles: [],
        incompletePaths: ['C:\\Music\\bad.flac'],
        dbRows: [row('C:\\Music\\bad.flac'), row('C:\\Music\\bad.flac2')],
    });
    assert.deepEqual(
        Array.from(result.removed, (r) => r.filePath),
        ['C:\\Music\\bad.flac2'],
    );
});

test('根目录读取失败 / 深度截断：不删除任何记录', () => {
    const { diffScannedFolder } = scanFor('win32');
    const result = diffScannedFolder({
        folderPath: 'E:\\Music',
        diskFiles: [],
        incompletePaths: ['E:\\Music'],
        dbRows: [row('E:\\Music\\a.flac'), row('E:\\Music\\Sub\\b.flac')],
    });
    assert.equal(result.removed.length, 0);
    assert.equal(result.added.length, 0);
});

test('不在扫描根目录下的记录不会被删除', () => {
    const { diffScannedFolder } = scanFor('win32');
    const result = diffScannedFolder({
        folderPath: 'D:\\Music',
        diskFiles: [],
        dbRows: [row('D:\\Music\\a.flac'), row('C:\\Other\\b.flac')],
    });
    assert.deepEqual(
        Array.from(result.removed, (r) => r.filePath),
        ['D:\\Music\\a.flac'],
    );
    assert.equal(
        diffScannedFolder({
            folderPath: 'Music',
            diskFiles: [],
            dbRows: [row('Music\\a.flac')],
        }).removed.length,
        0,
    );
});

test('旧宿主裸数组：只新增/更新，不删除', () => {
    const { parseScanDirResponse, diffScannedFolder } = scanFor('win32');
    const scan = parseScanDirResponse([file('C:\\Music\\a.flac')]);
    assert.equal(scan.complete, false);
    const result = diffScannedFolder({
        folderPath: 'C:\\Music',
        diskFiles: scan.files,
        incompletePaths: scan.incompletePaths,
        complete: scan.complete,
        dbRows: [row('C:\\Music\\gone.flac')],
    });
    assert.equal(result.added.length, 1);
    assert.equal(result.removed.length, 0);
});

test('无效 / 失败的扫描响应不能当空列表', () => {
    const { parseScanDirResponse } = scanFor('win32');
    for (const raw of [
        null,
        undefined,
        {},
        { files: null },
        { files: 'x' },
        { files: [{}] },
        { files: [{ path: '', size: 1, mtime: 1 }] },
        { files: [] },
        { files: [], incompletePaths: null },
        { files: [], incompletePaths: 'x' },
        { files: [], incompletePaths: [1] },
    ]) {
        assert.throws(() => parseScanDirResponse(raw), /local_scan_dir/);
    }

    const parsed = parseScanDirResponse({ files: [], incompletePaths: [] });
    assert.equal(parsed.complete, true);
    assert.equal(parsed.files.length, 0);
    assert.equal(parsed.incompletePaths.length, 0);
});
