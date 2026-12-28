// 非 UI 回归：只校验备份解析与底层快照写入，不启动应用或操作真实歌单。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function loadTs(path, dependencies = {}) {
    const filename = resolve(__dirname, '..', path);
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    runInNewContext(
        outputText,
        {
            exports,
            setTimeout: () => 1,
            clearTimeout: () => {},
            require(id) {
                if (!Object.hasOwn(dependencies, id)) throw new Error(`Unexpected import: ${id}`);
                return dependencies[id];
            },
        },
        { filename },
    );
    return exports;
}

const sourceIdentity = loadTs('src/infra/backup/common/sourceIdentity.ts');
const { parseBackupData, normalizeBackupSong, toBackupSong } = loadTs(
    'src/infra/backup/common/restoreValidation.ts',
    { './sourceIdentity': sourceIdentity },
);
const emptySheet = { id: 'favorite', title: '我喜欢', musicList: [] };
const parse = (input) => parseBackupData(JSON.stringify(input));
const plain = (value) => JSON.parse(JSON.stringify(value));

test('支持当前与旧版备份，区分明确保存的空歌单和损坏结构', () => {
    assert.deepEqual(plain(parse({ version: 1, musicSheets: [emptySheet] }).data.musicSheets), [
        emptySheet,
    ]);
    assert.equal(parse({ musicSheets: [emptySheet] }).data.version, 1);
    assert.equal(parse({ version: 1, musicSheets: [] }).data.musicSheets.length, 0);
    assert.throws(() => parse({ version: 2, musicSheets: [] }), /不支持/);
    assert.throws(() => parseBackupData('[invalid json'), { name: 'SyntaxError' });
    assert.throws(() => parse({ version: 1 }), /歌单列表无效/);
    assert.throws(() => parse({ version: 1, musicSheets: {} }), /歌单列表无效/);
});

test('拒绝后续歌单结构损坏或同一个歌单身份重复的备份', () => {
    for (const badSheet of [
        null,
        { ...emptySheet, id: null },
        { ...emptySheet, id: 'other', title: [] },
        { ...emptySheet, id: 'other', musicList: null },
        { ...emptySheet },
    ]) {
        assert.throws(
            () => parse({ version: 1, musicSheets: [emptySheet, badSheet] }),
            /第 2 个歌单结构无效/,
        );
    }
});

test('跳过无身份曲目并计数，清洗显示字段但保留取流元数据', () => {
    const parsed = parse({
        version: 1,
        musicSheets: [
            {
                ...emptySheet,
                musicList: [
                    null,
                    { id: 'a', platform: ' ' },
                    { id: 'a\0b', platform: 'wy' },
                    { id: null, platform: 'wy' },
                    {
                        platform: 'kw',
                        id: 42,
                        title: '测试歌曲',
                        artist: [],
                        album: false,
                        artwork: 123,
                        duration: -1,
                        raw: { songmid: 'song' },
                    },
                ],
            },
        ],
    });
    assert.equal(parsed.skippedSongsCount, 4);
    assert.deepEqual(plain(parsed.data.musicSheets[0].musicList), [
        { platform: 'kw', id: '42', title: '测试歌曲', artist: '', raw: { songmid: 'song' } },
    ]);
});

test('全坏的非空歌单不能被清洗成可覆盖的空歌单', () => {
    assert.throws(
        () =>
            parse({
                version: 1,
                musicSheets: [{ ...emptySheet, musicList: [{ id: 'x' }] }],
            }),
        /没有可恢复的曲目/,
    );
});

test('平台展示名、前缀 ID 与原始导出字段跨端对齐', () => {
    const song = normalizeBackupSong({
        platform: '网易云音乐',
        id: 'wy@123',
        title: '晴天',
        artist: '周杰伦',
    });
    assert.deepEqual(plain(song), {
        platform: 'wy',
        id: '123',
        title: '晴天',
        artist: '周杰伦',
        _backupPlatform: '网易云音乐',
        _backupId: 'wy@123',
    });
    assert.deepEqual(plain(toBackupSong(song)), {
        platform: '网易云音乐',
        id: 'wy@123',
        title: '晴天',
        artist: '周杰伦',
    });
    // 二次导入已存库的归一结果仍保持原始导出字段。
    assert.deepEqual(plain(toBackupSong(normalizeBackupSong(song))), plain(toBackupSong(song)));

    for (const [raw, platform, id] of [
        ['网易音乐', 'wy', '1'],
        ['小芸', 'wy', '1'],
        ['QQ音乐', 'tx', '1'],
        ['小秋', 'tx', '1'],
        ['酷狗', 'kg', '1'],
        ['小枸', 'kg', '1'],
        ['酷我音乐', 'kw', '1'],
        ['小蜗', 'kw', '1'],
        ['咪咕音乐', 'mg', '1'],
        ['小蜜', 'mg', '1'],
        ['汽水音乐', 'qs', '1'],
        ['lx-wy', 'wy', '1'],
        ['qishui', 'qs', '1'],
        ['subsonic:home', 'subsonic:home', '1'],
        ['third-party-plugin', 'third-party-plugin', '1'],
    ]) {
        const item = normalizeBackupSong({ platform: raw, id, title: 't', artist: 'a' });
        assert.equal(item?.platform, platform, raw);
        assert.equal(item?.id, id, raw);
    }

    // 平台与 ID 前缀互相矛盾、或前缀指向本地来源时拒绝。
    assert.equal(normalizeBackupSong({ platform: 'wy', id: 'tx@1', title: 't' }), null);
    assert.equal(normalizeBackupSong({ platform: 'wy', id: 'local@1', title: 't' }), null);
});

test('本地、电台、概念版与 kgc_ 曲目不进入跨端备份', () => {
    const excluded = [
        { platform: 'local', id: '1' },
        { platform: '本地', id: '1' },
        { platform: '本地音乐', id: '1' },
        { platform: 'radio-browser', id: '1' },
        { platform: 'radio-domestic', id: '1' },
        { platform: 'kg_concept', id: '1' },
        { platform: '酷狗概念版', id: '1' },
        { platform: 'qsvip', id: '1' },
        { platform: 'qq svip', id: '1' },
        { platform: 'kg', id: 'kgc_123' },
        { platform: 'kg', id: '0123456789abcdef', hash: 'kgc_123' },
    ];
    for (const item of excluded) {
        assert.equal(normalizeBackupSong({ ...item, title: 't' }), null, JSON.stringify(item));
        assert.equal(toBackupSong({ ...item, title: 't' }), null, JSON.stringify(item));
    }

    // 仅含本地/电台条目的歌单保留为空壳，不写入不可同步内容；混合歌单只保留有效曲目。
    const parsed = parse({
        version: 1,
        musicSheets: [
            {
                id: 'local-only',
                title: '本地',
                musicList: [{ platform: '本地', id: '/a.mp3', title: 'a' }],
            },
            {
                id: 'mixed',
                title: '混合',
                musicList: [
                    { platform: 'local', id: '/b.mp3', title: 'b' },
                    { platform: 'wy', id: 'wy@9', title: '在线', artist: '歌手' },
                ],
            },
            {
                id: 'radio-only',
                title: '旧电台',
                musicList: [{ platform: 'radio-browser', id: 'uuid', title: '电台' }],
            },
        ],
    });
    assert.deepEqual(plain(parsed.data.musicSheets.map((sheet) => sheet.id)), [
        'local-only',
        'mixed',
        'radio-only',
    ]);
    assert.deepEqual(
        plain(parsed.data.musicSheets.map((sheet) => sheet.musicList.length)),
        [0, 1, 0],
    );
    assert.deepEqual(plain(parsed.data.musicSheets[1].musicList), [
        {
            platform: 'wy',
            id: '9',
            title: '在线',
            artist: '歌手',
            _backupId: 'wy@9',
        },
    ]);
    assert.equal(parsed.skippedSongsCount, 2);
});

test('合并 sourceData 播放字段并剥离凭据、临时地址与本地路径', () => {
    const song = normalizeBackupSong({
        source: '网易云音乐',
        sourceId: 'wy@42',
        title: '歌曲',
        artist: '歌手',
        url: 'https://cdn.example/audio?ekey=secret',
        headers: { Authorization: 'Bearer secret' },
        userAgent: 'UA',
        localPath: '/tmp/a.mp3',
        folder: '/tmp',
        fileMtime: 123,
        createdAt: 456,
        downloadData: { path: '/tmp/a.mp3', quality: 'high' },
        cookie: 'MUSIC_U=secret',
        sourceData: JSON.stringify({
            songmid: '42',
            hash: 'abcdef',
            meta: { albumName: '专辑', picUrl: 'https://img.example/a.jpg' },
            _backupPlatform: '网易云音乐',
            _backupId: 'wy@42',
            source: 'wy',
            sourceId: '42',
            ekey: 'secret-ekey',
            player_info: { play_auth: 'secret' },
        }),
        raw: {
            id: 42,
            songmid: '42',
            album: { name: '专辑', picUrl: 'https://img.example/a.jpg' },
            url: 'https://cdn.example/raw',
            cookie: 'secret',
            token: 'secret',
            player_info: { ekey: 'secret' },
        },
    });
    assert.deepEqual(plain(song), {
        platform: 'wy',
        id: '42',
        title: '歌曲',
        artist: '歌手',
        songmid: '42',
        hash: 'abcdef',
        meta: { albumName: '专辑', picUrl: 'https://img.example/a.jpg' },
        raw: {
            id: 42,
            songmid: '42',
            album: { name: '专辑', picUrl: 'https://img.example/a.jpg' },
        },
        source: 'wy',
        sourceId: '42',
        _backupPlatform: '网易云音乐',
        _backupId: 'wy@42',
    });
    assert.equal(JSON.stringify(song).includes('secret'), false);
    assert.equal('sourceData' in song, false);
    // 导出不带 source/sourceId 与内部备份键。
    const exported = toBackupSong(song);
    assert.equal(exported.platform, '网易云音乐');
    assert.equal(exported.id, 'wy@42');
    assert.equal('_backupPlatform' in exported, false);
    assert.equal('source' in exported, false);
    assert.equal(JSON.stringify(exported).includes('secret'), false);
});

function fakeStore(writeTextFile) {
    const { JsonFileStore } = loadTs('src/infra/tauriBridge/bridges/data/jsonFile.ts', {
        '../globalContext': { whenGlobalContextReady: async () => {} },
        './pathUtils': { dirnameOf: () => '/mock' },
        './tauriFs': {
            ensureDir: async () => {},
            readTextFile: async () => JSON.stringify({ sheets: ['已有歌单'] }),
            writeTextFile,
        },
    });
    return new JsonFileStore(
        () => '/mock/sheets.json',
        () => ({ sheets: [] }),
    );
}

test('原子写入失败时仍保留原缓存，且没有取消旧快照的待保存修改', async () => {
    const writes = [];
    const store = fakeStore(async (_path, text) => {
        writes.push(JSON.parse(text));
        return writes.length > 1;
    });
    const previous = await store.load();
    previous.sheets.push('未落盘修改');
    store.scheduleSave();
    await assert.rejects(store.replaceData({ sheets: ['待恢复'] }), /写入数据文件失败/);
    assert.equal(store.get(), previous);
    await store.flush();
    assert.deepEqual(writes, [{ sheets: ['待恢复'] }, { sheets: ['已有歌单', '未落盘修改'] }]);
});

test('先等旧写入结束，新快照落盘成功前始终保留原缓存', async () => {
    const oldWrite = Promise.withResolvers();
    const newWrite = Promise.withResolvers();
    const writingOld = Promise.withResolvers();
    const writingNew = Promise.withResolvers();
    const writes = [];
    const store = fakeStore(async (_path, text) => {
        writes.push(JSON.parse(text));
        if (writes.length === 1) {
            writingOld.resolve();
            return oldWrite.promise;
        }
        writingNew.resolve();
        return newWrite.promise;
    });
    const previous = await store.load();
    const next = { sheets: ['新快照'] };
    store.scheduleSave();
    const flushing = store.flush();
    await writingOld.promise;
    const replacing = store.replaceData(next);
    await Promise.resolve();
    assert.equal(writes.length, 1);
    oldWrite.resolve(true);
    await writingNew.promise;
    assert.equal(store.get(), previous);
    newWrite.resolve(true);
    await Promise.all([flushing, replacing]);
    assert.equal(await store.load(), next);
    assert.deepEqual(writes, [{ sheets: ['已有歌单'] }, next]);
});
