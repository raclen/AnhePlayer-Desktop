// 非 UI 回归：只使用内存文件与插件桩，不访问网络、不操作用户下载或曲库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { runInThisContext } = require('node:vm');
const ts = require('typescript');

const src = path.resolve(__dirname, '../src');
globalThis.globalContext = { platform: 'win32' };
globalThis.DOMParser = require('@xmldom/xmldom').DOMParser;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function createLoader(stubs = {}) {
    const modules = new Map();
    function load(file) {
        if (modules.has(file)) return modules.get(file).exports;
        const module = { exports: {} };
        modules.set(file, module);
        const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
                esModuleInterop: true,
            },
        });
        const nativeRequire = createRequire(file);
        const requireDependency = (name) => {
            if (Object.hasOwn(stubs, name)) return stubs[name];
            if (name.startsWith('@infra/') || name.startsWith('@common/'))
                return load(path.join(src, `${name.slice(1)}.ts`));
            if (name.startsWith('.')) return load(path.resolve(path.dirname(file), `${name}.ts`));
            return nativeRequire(name);
        };
        runInThisContext(`(function(module, exports, require) { ${outputText}\n})`, {
            filename: file,
        })(module, module.exports, requireDependency);
        return module.exports;
    }
    return (file) => load(path.resolve(src, `${file}.ts`));
}

function plugin(platform, lxSourceKey = platform) {
    return {
        platform,
        lxSourceKey,
        hash: platform,
        supportedMethod: ['search', 'getMusicInfo'],
        supportedSearchType: ['music'],
    };
}
const song = {
    id: 'kg_original',
    platform: 'kg',
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    duration: 269,
};
const payload = {
    filePath: 'C:\\test-download\\song.mp3',
    coverUrl: null,
    title: song.title,
    artist: song.artist,
    album: song.album,
    lyrics: '[00:01.00]故事的小黄花',
};
const helper = () =>
    createLoader()('infra/tauriBridge/bridges/data/downloadMetadata')
        .writeDownloadMetadataWithCoverFallback;

test('原封面成功写入后不查询其它平台，歌词与标签一起交给原生', async () => {
    const writes = [];
    await helper()(
        song,
        { ...payload, coverUrl: 'https://kugou.com/cover.jpg' },
        {
            writeMeta: async (args) => {
                writes.push(args);
                return true;
            },
            getPlugins: async () => assert.fail('不应搜索'),
            callPluginMethod: async () => assert.fail('不应查详情'),
        },
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0].lyrics, payload.lyrics);
    assert.equal(writes[0].title, song.title);
});

test('酷狗无封面时补网易云同曲，拒绝同名不同歌手，不改变原歌曲路由', async () => {
    const writes = [];
    const original = { ...song };
    await helper()(original, payload, {
        getPlugins: async () => [plugin('洛雪酷狗', 'kg'), plugin('网易云', 'wy')],
        callPluginMethod: async ({ platform, method }) => {
            if (method === 'getMusicInfo') return null;
            assert.equal(platform, '网易云');
            return {
                data: [
                    {
                        ...song,
                        id: 'wrong',
                        artist: '其他歌手',
                        artwork: 'https://music.126.net/wrong.jpg',
                    },
                    { ...song, id: 'wy_good', artwork: 'https://music.126.net/good.jpg' },
                ],
            };
        },
        writeMeta: async (args) => {
            writes.push(args);
            return args.coverUrl?.endsWith('/good.jpg') === true;
        },
    });
    assert.deepEqual(original, song);
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], {
        filePath: payload.filePath,
        coverUrl: 'https://music.126.net/good.jpg',
    });
    assert.equal(writes[0].lyrics, payload.lyrics);
});

test('无效图片与详情异常不阻止同平台下一候选和其它平台', async () => {
    const writes = [];
    const searches = [];
    await helper()(
        song,
        { ...payload, coverUrl: 'https://kugou.com/broken.jpg' },
        {
            getPlugins: async () => [plugin('qq'), plugin('wy')],
            callPluginMethod: async ({ platform, method }) => {
                if (method === 'getMusicInfo') throw new Error('详情失败');
                searches.push(platform);
                return {
                    data:
                        platform === 'qq'
                            ? [
                                  { ...song, id: 'bad1', artwork: 'https://qq.com/html.jpg' },
                                  {
                                      ...song,
                                      id: 'bad2',
                                      artwork: 'https://qq.com/write-error.jpg',
                                  },
                              ]
                            : [{ ...song, id: 'good', artwork: 'https://music.126.net/good.jpg' }],
                };
            },
            writeMeta: async (args) => {
                writes.push(args.coverUrl);
                if (args.coverUrl?.endsWith('/write-error.jpg')) throw new Error('封面未写入');
                return args.coverUrl?.endsWith('/good.jpg') === true;
            },
        },
    );
    assert.deepEqual(searches, ['qq', 'wy']);
    assert.deepEqual(writes, [
        'https://kugou.com/broken.jpg',
        'https://qq.com/html.jpg',
        'https://qq.com/write-error.jpg',
        'https://music.126.net/good.jpg',
    ]);
});

test('跨平台封面不使用现场、伴奏或明显不同时长的版本', async () => {
    const writes = [];
    await helper()(song, payload, {
        getPlugins: async () => [plugin('wy')],
        callPluginMethod: async ({ method }) =>
            method === 'search'
                ? {
                      data: [
                          {
                              ...song,
                              id: 'live',
                              title: '晴天 (Live)',
                              artwork: 'https://music.126.net/live.jpg',
                          },
                          {
                              ...song,
                              id: 'karaoke',
                              title: '晴天 (伴奏)',
                              artwork: 'https://music.126.net/karaoke.jpg',
                          },
                          {
                              ...song,
                              id: 'short',
                              duration: 180,
                              artwork: 'https://music.126.net/short.jpg',
                          },
                          { ...song, id: 'good', artwork: 'https://music.126.net/good.jpg' },
                      ],
                  }
                : null,
        writeMeta: async (args) => {
            writes.push(args.coverUrl);
            return args.coverUrl !== null;
        },
    });
    assert.deepEqual(writes, [null, 'https://music.126.net/good.jpg']);
});

test('已关联的本机封面和原平台详情封面均可优先使用', async () => {
    const writes = [];
    await helper()(
        song,
        { ...payload, coverUrl: 'C:\\test-download\\cover.jpg' },
        {
            writeMeta: async (args) => {
                writes.push(args.coverUrl);
                return true;
            },
            getPlugins: async () => assert.fail('本机封面命中不应搜索'),
            callPluginMethod: async () => null,
        },
    );
    assert.deepEqual(writes, ['C:\\test-download\\cover.jpg']);
    writes.length = 0;
    await helper()(song, payload, {
        getPlugins: async () => [plugin('洛雪酷狗', 'kg')],
        callPluginMethod: async ({ hash, method }) => {
            assert.equal(hash, '洛雪酷狗');
            assert.equal(method, 'getMusicInfo');
            return { artwork: 'https://kugou.com/detail.jpg' };
        },
        writeMeta: async (args) => {
            writes.push(args.coverUrl);
            return args.coverUrl !== null;
        },
    });
    assert.deepEqual(writes, [null, 'https://kugou.com/detail.jpg']);
});

test('酷我原封面写入异常后仍按原 RID 补图，不更换歌曲或重复写文本', async () => {
    const musicItem = { id: '5886682', platform: '酷我音乐', title: '海阔天空', artist: 'BEYOND' };
    const before = JSON.stringify(musicItem);
    const writes = [];
    await helper()(
        musicItem,
        { ...payload, coverUrl: 'https://img4.kuwo.cn/broken.jpg' },
        {
            getPlugins: async () => [plugin('酷我音乐', 'kw')],
            callPluginMethod: async ({ hash, method, args }) => {
                assert.equal(hash, '酷我音乐');
                assert.equal(method, 'getMusicInfo');
                assert.deepEqual(args, [musicItem]);
                return { artwork: 'https://img1.kuwo.cn/star/albumcover/500/good.jpg' };
            },
            writeMeta: async (args) => {
                writes.push(args);
                if (writes.length === 1) throw new Error('原标签写入失败');
                return true;
            },
        },
    );
    assert.equal(writes.length, 2);
    assert.equal(writes[0].lyrics, payload.lyrics);
    assert.deepEqual(writes[1], {
        filePath: payload.filePath,
        coverUrl: 'https://img1.kuwo.cn/star/albumcover/500/good.jpg',
    });
    assert.equal(JSON.stringify(musicItem), before);
});

test('重复失效封面不重复请求，没有封面仍保存歌词和标签', async () => {
    const writes = [];
    await helper()(
        song,
        { ...payload, coverUrl: 'https://kugou.com/broken.jpg' },
        {
            getPlugins: async () => [plugin('wy')],
            callPluginMethod: async ({ method }) =>
                method === 'search'
                    ? { data: [{ ...song, id: 'wy', artwork: 'https://kugou.com/broken.jpg' }] }
                    : { artwork: 'https://kugou.com/broken.jpg' },
            writeMeta: async (args) => {
                writes.push(args);
                return false;
            },
        },
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0].lyrics, payload.lyrics);
});

test('取消附加资源检索后，不使用迟到结果再次写入文件', async () => {
    const controller = new AbortController();
    let completeSearch;
    const search = new Promise((resolve) => {
        completeSearch = resolve;
    });
    let writes = 0;
    const execution = helper()(song, payload, {
        signal: controller.signal,
        getPlugins: async () => [plugin('wy')],
        callPluginMethod: async () => search,
        writeMeta: async () => {
            writes++;
            return false;
        },
    });
    await flush();
    controller.abort();
    await assert.rejects(execution, /cancelled/);
    completeSearch({ data: [{ ...song, artwork: 'https://music.126.net/late.jpg' }] });
    await flush();
    assert.equal(writes, 1);
});

function createStoreHarness({
    getLyric = async () => ({ rawLrc: payload.lyrics }),
    writeMeta = async () => true,
    contentType = 'audio/mpeg',
    header = [0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0],
    plugins = [],
    pluginMeta = {},
    activeSourceHash = '',
    readRawMusic = async () => null,
    removeFile = (files, file) => files.delete(file),
    callPluginMethod = async () => null,
    getMediaSource = null,
    downloadFile = null,
    whenQualityMissing = 'lower',
} = {}) {
    const files = new Map();
    const events = [];
    const writes = [];
    const downloads = [];
    const audio = Uint8Array.from(header);
    class MemoryFile {
        constructor(_path, createDefault) {
            this.data = createDefault();
        }
        load() {
            return Promise.resolve(this.data);
        }
        get() {
            return this.data;
        }
        isLoaded() {
            return true;
        }
        scheduleSave() {}
    }
    const pluginMod = {
        getLyric,
        getAllPlugins: async () => plugins,
        getAllPluginMeta: async () => pluginMeta,
        getActiveSourceHash: async () => activeSourceHash,
        callPluginMethod,
        ...(getMediaSource ? { getMediaSource } : {}),
    };
    const load = createLoader({
        nanoid: { nanoid: () => 'test-id' },
        './jsonFile': { JsonFileStore: MemoryFile },
        './mediaMetaStore': {
            mediaMetaStore: {
                getDownloadData: async () => null,
                getAllDownloaded: async () => [],
                setMeta: async (_p, _id, patch) => downloads.push(patch),
            },
        },
        './musicSheetStore': {
            musicSheetStore: {
                addMusicToDownloaded: async () => {},
                getRawMusicItem: readRawMusic,
            },
        },
        './tauriFs': {
            getUserDataDir: () => 'C:\\test-download',
            getUserDataFile: () => 'memory.json',
            ensureDir: async () => {},
            createExclusiveFile: async (file) => {
                if (files.has(file)) return false;
                files.set(file, new Uint8Array());
                return true;
            },
            readFileHead: async (file) => files.get(file),
            removePath: async (file) => removeFile(files, file),
            renamePath: async (from, to) => {
                assert.ok(files.has(from), `内存文件不存在: ${from}`);
                files.set(to, files.get(from));
                files.delete(from);
            },
        },
        '../../ipc': {
            tauriListen: async () => () => {},
            tauriInvoke: async (command, args) => {
                if (command === 'download_file') {
                    if (downloadFile) return downloadFile(args, files, audio);
                    files.set(args.path, audio);
                    return { contentType };
                }
                if (command === 'download_cancel') return;
                assert.equal(command, 'write_audio_meta');
                writes.push(args);
                return writeMeta(args);
            },
        },
    });
    const { CONTEXT_BRIDGE_KEY } = load('infra/pluginManager/common/constant');
    globalThis.window = { [CONTEXT_BRIDGE_KEY]: pluginMod };
    const { downloadStore: store } = load('infra/tauriBridge/bridges/data/downloadStore');
    // 模拟 addTask 前已经执行完启动恢复，不能把刚添加的 pending 任务当成上次中断任务。
    store.initialized = true;
    store.config = { 'download.whenQualityMissing': whenQualityMissing };
    store.onTaskEvent((event) => events.push(event));
    const task = {
        id: 'test-id',
        platform: 'kg',
        musicId: 'kg_original',
        title: song.title,
        artist: song.artist,
        album: song.album,
        quality: 'standard',
        status: 'pending',
        filePath: 'C:\\test-download\\song',
        tempPath: 'C:\\test-download\\song.downloading',
        mediaSource: JSON.stringify({ url: 'https://example.com/song.mp3' }),
        musicItemRaw: JSON.stringify({
            ...song,
            artwork: 'https://kugou.com/cover.jpg',
            year: 2003,
            track: '3',
            disc: 1,
            genre: '流行',
        }),
        downloadedBytes: 0,
        totalBytes: 0,
        createdAt: 0,
        updatedAt: 0,
    };
    store.file.data.tasks.push(task);
    return { store, task, files, events, writes, downloads };
}

test('下载完成通知必须等待标签写入，原始歌词和数字年份传入原生', async () => {
    let finishWrite;
    const writing = new Promise((resolve) => {
        finishWrite = resolve;
    });
    const h = createStoreHarness({ writeMeta: async () => writing });
    const execution = h.store.runTask(h.task, 0);
    await flush();
    assert.equal(h.writes.length, 1);
    assert.equal(
        h.events.some((event) => event.type === 'completed'),
        false,
    );
    assert.equal(h.downloads.length, 0);
    assert.equal(h.writes[0].lyrics, payload.lyrics);
    assert.equal(h.writes[0].year, '2003');
    finishWrite(true);
    await execution;
    assert.equal(h.events.at(-1).type, 'completed');
    assert.equal(h.downloads.length, 1);
});

test('FLAC 的通用响应头不再导致 MP3 扩展名与标签格式错配', async () => {
    const h = createStoreHarness({
        contentType: 'application/octet-stream',
        header: [0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0],
    });
    await h.store.runTask(h.task, 0);
    assert.equal(h.writes[0].filePath, 'C:\\test-download\\song.flac');
    assert.ok(h.files.has(h.writes[0].filePath));
    assert.equal(h.events.at(-1).type, 'completed');
});

test('实际 MP3 魔数优先于错误的 FLAC 响应类型', async () => {
    const h = createStoreHarness({ contentType: 'audio/flac' });
    await h.store.runTask(h.task, 0);
    assert.equal(h.writes[0].filePath, 'C:\\test-download\\song.mp3');
    assert.equal(h.events.at(-1).type, 'completed');
});

test('下载跨平台补全不访问已禁用的音源', async () => {
    const h = createStoreHarness({
        writeMeta: async () => false,
        plugins: [plugin('wy')],
        pluginMeta: { wy: { enabled: false } },
        callPluginMethod: async () => assert.fail('不能请求已禁用音源'),
    });
    await h.store.runTask(h.task, 0);
    assert.equal(h.writes.length, 1);
    assert.equal(h.events.at(-1).type, 'completed');
});

test('rich-only 歌词转为行级 LRC 后写入，标签失败不删除下载音频', async () => {
    const h = createStoreHarness({
        getLyric: async () => ({ yrc: '[1000,2000](1000,500,0)Hello(1500,500,0) world' }),
        writeMeta: async () => {
            throw new Error('标签失败');
        },
    });
    await h.store.runTask(h.task, 0);
    assert.match(h.writes[0].lyrics, /Hello world/);
    assert.equal(h.events.at(-1).type, 'completed');
    assert.ok(h.files.has('C:\\test-download\\song.mp3'));
});

test('标签处理期间暂停：等待原生写入并恢复临时文件，不产生完成记录', async () => {
    let finishWrite;
    const writing = new Promise((resolve) => {
        finishWrite = resolve;
    });
    const h = createStoreHarness({ writeMeta: async () => writing });
    const execution = h.store.runTask(h.task, 0);
    h.store.activeExecutions.set(h.task.id, execution);
    await flush();
    let paused = false;
    const pause = h.store.pauseTask(h.task.id).then(() => {
        paused = true;
    });
    await flush();
    assert.equal(paused, false);
    finishWrite(true);
    await pause;
    assert.equal(h.task.status, 'paused');
    assert.equal(h.downloads.length, 0);
    assert.ok(h.files.has(h.task.tempPath));
    assert.equal(h.files.has('C:\\test-download\\song.mp3'), false);
});

test('标签处理期间删除：没有迟到完成和孤立文件', async () => {
    let finishWrite;
    const writing = new Promise((resolve) => {
        finishWrite = resolve;
    });
    const h = createStoreHarness({ writeMeta: async () => writing });
    const execution = h.store.runTask(h.task, 0);
    h.store.activeExecutions.set(h.task.id, execution);
    await flush();
    const removing = h.store.removeTask(h.task.id);
    await flush();
    finishWrite(true);
    await removing;
    assert.equal(h.events.at(-1).type, 'removed');
    assert.equal(
        h.events.some((event) => event.type === 'completed'),
        false,
    );
    assert.equal(h.downloads.length, 0);
    assert.equal(h.files.size, 0);
});

test('下载阶段遇 HTTP 404 时按策略自动降档重取流，且请求头大小写去重', async () => {
    const requestedQualities = [];
    const downloadCalls = [];
    const h = createStoreHarness({
        plugins: [
            {
                platform: 'kg',
                lxSourceKey: 'kg',
                hash: 'kg',
                supportedMethod: ['getMediaSource'],
            },
        ],
        getMediaSource: async ({ quality }) => {
            requestedQualities.push(quality);
            return {
                url: `https://example.com/${quality}.mp3`,
                quality,
                headers: { 'user-agent': 'PluginUA/1.0' },
                userAgent: 'OverrideUA/2.0',
            };
        },
        downloadFile: async (args, files, audio) => {
            downloadCalls.push({ url: args.url, headers: args.headers });
            if (args.url.includes('standard')) {
                throw new Error('HTTP 404');
            }
            files.set(args.path, audio);
            return { contentType: 'audio/mpeg' };
        },
    });
    h.task.mediaSource = null;
    await h.store.runTask(h.task, 0);
    // 首次 runTask 降级后重新 enqueueTask 会触发 pump() 继续执行低音质任务
    for (let i = 0; i < 15 && !h.events.some((e) => e.type === 'completed'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(requestedQualities, ['standard', 'low']);
    assert.equal(downloadCalls[0].headers['User-Agent'], 'OverrideUA/2.0');
    assert.equal('user-agent' in downloadCalls[0].headers, false);
    assert.equal(h.task.quality, 'low');
    assert.equal(h.events.at(-1).type, 'completed');
});

test('默认下载 320k 且当前平台明确只有 128k 时，选质计划改为自动尝试跨平台同曲', async () => {
    const h = createStoreHarness({
        plugins: [
            {
                platform: 'kg',
                lxSourceKey: 'kg',
                hash: 'kg-source',
                supportedMethod: ['getMediaSource'],
                lxQualities: ['128k'],
            },
        ],
        getMediaSource: () => assert.fail('音质计划不应提前取流'),
    });
    h.store.config['download.defaultQuality'] = 'standard';
    const plan = await h.store.planDownloadQuality({
        ...song,
        types: [{ type: '128k', size: 1024 }],
    });
    assert.deepEqual(plan, { kind: 'automatic' });
});

test('当前平台仅返回 128k 时，自动匹配其他平台同曲并只请求 320k，下载仍归属原平台', async () => {
    const requests = [];
    const searches = [];
    const h = createStoreHarness({
        whenQualityMissing: 'strict',
        plugins: [
            {
                platform: 'kg',
                lxSourceKey: 'kg',
                hash: 'kg-source',
                supportedMethod: ['getMediaSource'],
                lxQualities: ['128k'],
            },
            {
                platform: 'wy',
                lxSourceKey: 'wy',
                hash: 'wy-source',
                supportedMethod: ['search', 'getMediaSource'],
                supportedSearchType: ['music'],
                lxQualities: ['320k'],
            },
        ],
        getMediaSource: async (params) => {
            requests.push(params);
            if (params.hash === 'kg-source') {
                return { url: 'https://example.com/128.mp3', quality: 'low' };
            }
            return { url: 'https://example.com/320.mp3', quality: 'standard' };
        },
        callPluginMethod: async (params) => {
            searches.push(params);
            assert.equal(params.hash, 'wy-source');
            assert.equal(params.method, 'search');
            return { data: [{ ...song, id: 'wy_same_song', platform: 'wy' }] };
        },
    });
    h.task.mediaSource = null;
    await h.store.runTask(h.task, 0);

    assert.deepEqual(
        requests.map(({ hash, quality, qualityOrder, exactSource }) => [
            hash,
            quality,
            qualityOrder,
            exactSource,
        ]),
        [
            ['kg-source', 'standard', ['standard'], undefined],
            ['wy-source', 'standard', ['standard'], true],
        ],
    );
    assert.equal(searches.length, 1);
    assert.equal(h.task.platform, 'kg');
    assert.equal(h.task.musicId, 'kg_original');
    assert.equal(h.task.sourceHash, 'wy-source');
    assert.equal(JSON.parse(h.task.sourceMusicItemRaw).id, 'wy_same_song');
    assert.equal(JSON.parse(h.task.musicItemRaw).id, 'kg_original');
    assert.equal(h.downloads[0].downloadData.quality, 'standard');
    assert.equal(h.events.at(-1).type, 'completed');
});

test('当前平台完全取不到 320k 地址时，严格不降档设置仍会先尝试其他平台 320k', async () => {
    const requests = [];
    const h = createStoreHarness({
        whenQualityMissing: 'strict',
        plugins: [
            {
                platform: 'kg',
                lxSourceKey: 'kg',
                hash: 'kg-source',
                supportedMethod: ['getMediaSource'],
                lxQualities: ['128k'],
            },
            {
                platform: 'wy',
                lxSourceKey: 'wy',
                hash: 'wy-source',
                supportedMethod: ['search', 'getMediaSource'],
                supportedSearchType: ['music'],
                lxQualities: ['320k'],
            },
        ],
        getMediaSource: async (params) => {
            requests.push(params);
            return params.hash === 'wy-source'
                ? { url: 'https://example.com/320.mp3', quality: 'standard' }
                : null;
        },
        callPluginMethod: async ({ hash }) => {
            assert.equal(hash, 'wy-source');
            return { data: [{ ...song, id: 'wy_same_song', platform: 'wy' }] };
        },
    });
    h.task.mediaSource = null;
    await h.store.runTask(h.task, 0);

    assert.deepEqual(
        requests.map(({ hash, quality }) => [hash, quality]),
        [
            ['kg-source', 'standard'],
            ['kg-source', 'standard'],
            ['wy-source', 'standard'],
        ],
    );
    assert.equal(h.task.quality, 'standard');
    assert.equal(h.events.at(-1).type, 'completed');
});

const mediaPlugin = (hash, lxQualities) => ({
    platform: 'kg',
    lxSourceKey: 'kg',
    hash,
    sourceHash: `package-${hash}`,
    supportedMethod: ['getMediaSource'],
    lxQualities,
});

test('选质预览补全精简歌曲，仅使用当前下载插件的已声明档位且不取流', async () => {
    const full = { ...song, types: [{ type: '320k' }, { type: 'flac', size: 1000 }] };
    const h = createStoreHarness({
        activeSourceHash: 'package-selected',
        plugins: [mediaPlugin('earlier', ['320k']), mediaPlugin('selected', ['flac'])],
        readRawMusic: async (platform, id) => {
            assert.equal(platform, song.platform);
            assert.equal(id, String(song.id));
            return full;
        },
        getMediaSource: () => assert.fail('预览不能请求音频地址'),
    });
    assert.deepEqual(await h.store.planDownloadQuality({ ...song, $slim: true }), {
        kind: 'selectable',
        musicItem: full,
        sourceHash: 'selected',
        options: [{ quality: 'high', size: 1000 }],
    });
    assert.deepEqual(await h.store.planDownloadQuality({ ...song, types: [{ type: '320k' }] }), {
        kind: 'unavailable',
    });
    assert.deepEqual(await h.store.planDownloadQuality({ ...song, types: [{ type: '128k' }] }), {
        kind: 'automatic',
    });
    assert.deepEqual(h.events, []);
});

test('显式选质入队后固定插件和档位，下载 404 不降档', async () => {
    const requested = [];
    const h = createStoreHarness({
        activeSourceHash: 'package-other',
        plugins: [mediaPlugin('other', ['320k']), mediaPlugin('chosen', ['flac'])],
        getMediaSource: async (params) => {
            requested.push(params);
            return { url: 'https://example.invalid/stream', quality: params.quality };
        },
        downloadFile: async () => {
            throw new Error('HTTP 404');
        },
    });
    h.store.file.data.tasks.length = 0;
    const enqueued = [];
    h.store.enqueueTask = (id) => enqueued.push(id);
    const task = await h.store.addTask({
        musicItem: song,
        quality: 'high',
        strictQuality: true,
        sourceHash: 'chosen',
    });
    assert.equal(task.strictQuality, true);
    assert.equal(task.sourceHash, 'chosen');
    await h.store.runTask(h.store.file.data.tasks[0], 0);
    assert.deepEqual(enqueued, [task.id]);
    assert.deepEqual(
        requested.map(({ hash, quality, qualityOrder, exactSource }) => [
            hash,
            quality,
            qualityOrder,
            exactSource,
        ]),
        [['chosen', 'high', ['high'], true]],
    );
    assert.equal(h.events.at(-1).task.quality, 'high');
    assert.match(h.events.at(-1).task.error, /HTTP 404/);
    assert.equal(h.downloads.length, 0);
});

test('所选插件被禁用时不使用其他插件', async () => {
    const h = createStoreHarness({
        plugins: [mediaPlugin('other', ['flac']), mediaPlugin('chosen', ['flac'])],
        pluginMeta: { chosen: { enabled: false } },
        getMediaSource: () => assert.fail('不能改用其他插件取流'),
    });
    Object.assign(h.task, {
        strictQuality: true,
        quality: 'high',
        sourceHash: 'chosen',
        mediaSource: null,
    });
    await h.store.runTask(h.task, 0);
    assert.equal(h.task.status, 'error');
    assert.match(h.task.error, /所选音源不可用/);
});

test('音源明确报告了不同档位时不进入下载阶段', async () => {
    let transfers = 0;
    const h = createStoreHarness({
        plugins: [mediaPlugin('chosen', ['flac'])],
        getMediaSource: async () => ({
            quality: 'high',
            reportedQuality: 'standard',
            url: 'https://example.invalid/stream',
        }),
        downloadFile: async () => {
            transfers++;
        },
    });
    Object.assign(h.task, {
        strictQuality: true,
        quality: 'high',
        sourceHash: 'chosen',
        mediaSource: null,
    });
    await h.store.runTask(h.task, 0);
    assert.equal(transfers, 0);
    assert.equal(h.task.status, 'error');
    assert.match(h.task.error, /档位与所选音质不符/);
});

test('显式 FLAC 任务不把返回的 MP3 入库，旧任务保持原有处理', async () => {
    const h = createStoreHarness({ header: [0xff, 0xfb, 0x90, 0x00], contentType: 'audio/flac' });
    h.task.strictQuality = true;
    h.task.quality = 'high';
    await h.store.runTask(h.task, 0);
    assert.equal(h.files.size, 0);
    assert.equal(h.downloads.length, 0);
    assert.equal(h.task.status, 'error');
    assert.match(h.task.error, /收到有损音频/);
    assert.equal(h.task.quality, 'high');

    const legacy = createStoreHarness();
    legacy.task.quality = 'high';
    await legacy.store.runTask(legacy.task, 0);
    assert.equal(legacy.downloads.length, 1);
});

test('显式 FLAC 成功时按文件头保存，并保留用户选择的档位', async () => {
    const h = createStoreHarness({
        plugins: [mediaPlugin('chosen', ['flac'])],
        contentType: 'application/octet-stream',
        header: [0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0],
        getMediaSource: async () => ({
            url: 'https://example.invalid/stream',
            quality: 'high',
        }),
    });
    Object.assign(h.task, {
        strictQuality: true,
        quality: 'high',
        sourceHash: 'chosen',
        mediaSource: null,
    });
    await h.store.runTask(h.task, 0);
    assert.equal(h.events.at(-1).type, 'completed');
    assert.match(h.events.at(-1).task.filePath, /\.flac$/);
    assert.equal(h.downloads[0].downloadData.quality, 'high');
});

test('重选音质或更换音源丢弃断点，重试同源同档保留有效文件', async () => {
    const h = createStoreHarness();
    h.store.enqueueTask = () => {};
    h.store.pump = async () => {};
    Object.assign(h.task, {
        strictQuality: true,
        status: 'error',
        quality: 'high',
        sourceHash: 'chosen',
        error: '网络异常',
        downloadedBytes: 4,
    });
    h.files.set(h.task.tempPath, Uint8Array.of(0x66, 0x4c, 0x61, 0x43));
    await h.store.retryAllFailed();
    assert.equal(h.files.has(h.task.tempPath), true);
    assert.equal(h.task.downloadedBytes, 4);
    assert.equal(h.task.sourceHash, 'chosen');
    assert.equal(h.task.quality, 'high');
    assert.equal(h.task.strictQuality, true);

    h.task.status = 'error';
    await h.store.retryTask(h.task.id, {
        sourceHash: 'another',
        quality: 'high',
        strictQuality: true,
    });
    assert.equal(h.files.has(h.task.tempPath), false);
    assert.equal(h.task.downloadedBytes, 0);
    assert.equal(h.task.sourceHash, 'another');

    h.task.status = 'error';
    h.files.set(h.task.tempPath, Uint8Array.of(0x66, 0x4c, 0x61, 0x43));
    await h.store.retryTask(h.task.id, {
        sourceHash: 'another',
        quality: 'standard',
        strictQuality: true,
    });
    assert.equal(h.files.has(h.task.tempPath), false);
    assert.equal(h.task.quality, 'standard');
});

test('无法清理旧断点时拒绝换档，不向旧文件续写', async () => {
    const h = createStoreHarness({
        removeFile: () => {
            throw new Error('fixture: 文件已锁定');
        },
    });
    h.store.enqueueTask = () => assert.fail('断点未清理不应入队');
    Object.assign(h.task, {
        strictQuality: true,
        status: 'error',
        quality: 'high',
        sourceHash: 'chosen',
        error: '网络异常',
        downloadedBytes: 4,
    });
    await assert.rejects(
        h.store.retryTask(h.task.id, {
            sourceHash: 'chosen',
            quality: 'standard',
            strictQuality: true,
        }),
        /无法清理旧下载断点/,
    );
    assert.equal(h.task.quality, 'high');
    assert.equal(h.task.status, 'error');
});

test('网络中断失败手动重试保留有效断点，内容损坏失败清理临时文件', async () => {
    const h = createStoreHarness();
    h.store.enqueueTask = () => {};
    h.files.set(h.task.tempPath, Uint8Array.from([0x49, 0x44, 0x33]));
    h.task.status = 'error';
    h.task.error = '网络连接中断，请检查网络后重试';
    h.task.downloadedBytes = 3;
    await h.store.retryTask(h.task.id);
    assert.equal(h.task.status, 'pending');
    assert.equal(h.files.has(h.task.tempPath), true);
    assert.equal(h.task.downloadedBytes, 3);

    h.task.status = 'error';
    h.task.error = '下载内容不是有效音频（可能是加密格式或错误页）';
    await h.store.retryTask(h.task.id);
    assert.equal(h.files.has(h.task.tempPath), false);
    assert.equal(h.task.downloadedBytes, 0);
});

test('批量失败重试仅重置 error 任务并保留其他状态任务', async () => {
    const h = createStoreHarness();
    h.store.pump = async () => {};
    h.task.status = 'error';
    h.task.error = '请求或传输超时';
    const pausedTask = {
        ...h.task,
        id: 'paused-id',
        musicId: 'kg_paused',
        status: 'paused',
        error: null,
    };
    const errorTask2 = {
        ...h.task,
        id: 'err-2',
        musicId: 'kg_err2',
        status: 'error',
        error: 'HTTP 503',
    };
    h.store.file.data.tasks.push(pausedTask, errorTask2);
    await h.store.retryAllFailed();
    assert.equal(h.task.status, 'pending');
    assert.equal(errorTask2.status, 'pending');
    assert.equal(pausedTask.status, 'paused');
});

test('元数据补全受并发上限限制，避免批量完成时同时打爆插件', async () => {
    let activeWrites = 0;
    let maxActiveWrites = 0;
    const resolvers = [];
    const h = createStoreHarness({
        writeMeta: () =>
            new Promise((resolve) => {
                activeWrites += 1;
                maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
                resolvers.push(() => {
                    activeWrites -= 1;
                    resolve(true);
                });
            }),
    });
    const t1 = h.task;
    const t2 = { ...h.task, id: 't2', musicId: 'm2', tempPath: 'C:\\test-download\\t2.dl' };
    const t3 = { ...h.task, id: 't3', musicId: 'm3', tempPath: 'C:\\test-download\\t3.dl' };
    h.store.file.data.tasks.push(t2, t3);

    const p1 = h.store.runTask(t1, 0);
    const p2 = h.store.runTask(t2, 0);
    const p3 = h.store.runTask(t3, 0);
    await flush();
    await flush();
    assert.equal(maxActiveWrites, 2);
    assert.equal(resolvers.length, 2);
    resolvers.shift()();
    await flush();
    await flush();
    assert.equal(resolvers.length, 2);
    resolvers.shift()();
    resolvers.shift()();
    await Promise.all([p1, p2, p3]);
    assert.equal(maxActiveWrites, 2);
});
