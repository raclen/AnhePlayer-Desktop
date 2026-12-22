// 歌词在线补全译文回归：纯函数 + 适配器补全 + LyricManager 两阶段应用。
// 只做内存/桩数据测试，不启动应用、不访问真实网络、不修改用户曲库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { runInThisContext } = require('node:vm');
const ts = require('typescript');

globalThis.DOMParser = require('@xmldom/xmldom').DOMParser;
globalThis.globalContext = { ...(globalThis.globalContext ?? {}), platform: 'win32' };

const src = path.resolve(__dirname, '../src');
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
        const js = outputText.replace(
            /\bimport\.meta\.url\b/g,
            JSON.stringify(pathToFileURL(file).href),
        );
        const nativeRequire = createRequire(file);
        const resolveDependency = (name) => {
            if (Object.hasOwn(stubs, name)) return stubs[name];
            if (name.startsWith('@infra/') || name.startsWith('@common/')) {
                return load(path.join(src, `${name.slice(1)}.ts`));
            }
            if (name.startsWith('.')) return load(path.resolve(path.dirname(file), `${name}.ts`));
            return nativeRequire(name);
        };
        runInThisContext(`(function (module, exports, require) { ${js}\n})`, { filename: file })(
            module,
            module.exports,
            resolveDependency,
        );
        return module.exports;
    }
    return (file) => load(path.resolve(src, `${file}.ts`));
}

const ORIGINAL = { rawLrc: '[00:01.00]Hello\n[00:05.00]World' };

test('原文指纹忽略译文并随原文变化', () => {
    const { getLyricOriginalFingerprint } = createLoader()('common/lyricSupplement');
    const base = getLyricOriginalFingerprint(ORIGINAL);
    assert.equal(typeof base, 'string');
    assert.equal(
        base,
        getLyricOriginalFingerprint({
            ...ORIGINAL,
            translation: '[00:01.00]你好\n[00:05.00]世界',
            romanization: 'haro\nwarudo',
        }),
    );
    assert.notEqual(
        base,
        getLyricOriginalFingerprint({ rawLrc: '[00:01.00]Hello\n[00:06.00]World' }),
    );

    const lines = [{ start: 1000, original: 'A', translation: '甲' }];
    assert.equal(
        getLyricOriginalFingerprint({ lines }),
        getLyricOriginalFingerprint({ lines: [{ start: 1000, original: 'A' }] }),
    );
    assert.notEqual(
        getLyricOriginalFingerprint({ lines }),
        getLyricOriginalFingerprint({ lines: [{ start: 2000, original: 'A' }] }),
    );
});

test('extractLyricAuxiliary 覆盖顶层译文、结构化译文、翻译-only 与无时间轴源', () => {
    const { extractLyricAuxiliary } = createLoader()('common/lyricSupplement');

    assert.deepEqual(
        extractLyricAuxiliary({
            rawLrc: '[00:01.00]Hello\n[00:05.00]World',
            translation: '[00:01.10]你好\n[00:05.10]世界',
            romanization: 'haro\nwarudo',
        }),
        {
            translation: '[00:01.00] 你好\n[00:05.00] 世界',
            romanization: '[00:01.00] haro\n[00:05.00] warudo',
        },
    );

    assert.deepEqual(
        extractLyricAuxiliary({
            lines: [
                { start: 1000, original: 'A', translation: '甲' },
                { start: 2500, original: 'B', translation: '乙' },
            ],
        }),
        { translation: '[00:01.00] 甲\n[00:02.50] 乙' },
    );

    // 翻译-only 源保留为译文，不被提升成原文
    assert.deepEqual(extractLyricAuxiliary({ translation: '你好\n世界' }), {
        translation: '你好\n世界',
    });

    // 候选原文没有时间轴时导出纯文本译文，交给原文侧按行序配对
    assert.deepEqual(extractLyricAuxiliary({ rawLrc: 'Hello\nWorld', translation: '你好\n世界' }), {
        translation: '你好\n世界',
    });

    assert.equal(extractLyricAuxiliary({ rawLrc: '[00:01.00]Hello' }), null);
    assert.equal(extractLyricAuxiliary(null), null);
});

test('mergeLyricSupplement 只补译文不改原文，不覆盖已有音译', () => {
    const { mergeLyricSupplement } = createLoader()('common/lyricSupplement');
    const source = {
        rawLrc: '[00:01.00]Hello',
        romanization: '[00:01.00]haro',
    };
    const merged = mergeLyricSupplement(source, {
        translation: '[00:01.00]你好',
        romanization: '[00:01.00]ro',
    });
    assert.equal(merged.rawLrc, '[00:01.00]Hello');
    assert.equal(merged.translation, '[00:01.00]你好');
    assert.equal(merged.romanization, '[00:01.00]haro');
    assert.equal(source.translation, undefined);

    const filled = mergeLyricSupplement(
        { rawLrc: '[00:01.00]Hello' },
        { translation: '[00:01.00]你好', romanization: '[00:01.00]ro' },
    );
    assert.equal(filled.romanization, '[00:01.00]ro');
});

test('canApplyLyricSupplement 只接受能配上原文行的时间轴', () => {
    const { canApplyLyricSupplement } = createLoader()('common/lyricSupplement');
    assert.equal(
        canApplyLyricSupplement(ORIGINAL, { translation: '[00:01.10]你好\n[00:05.10]世界' }),
        true,
    );
    assert.equal(canApplyLyricSupplement(ORIGINAL, { translation: '[00:01.00]你好' }), true);
    assert.equal(canApplyLyricSupplement(ORIGINAL, { translation: '[00:30.00]你好' }), false);
});

function createAdapterLoader() {
    return createLoader({ '../../ipc': { tauriInvoke: async () => null } });
}

function createSupplementDeps(overrides = {}) {
    return {
        callPluginMethod: async () => null,
        meta: {
            getLyricTranslationCache: async () => null,
            setLyricTranslationCache: async () => {},
        },
        listLyricSearchPlugins: () => [{ platform: 'tx' }],
        ...overrides,
    };
}

test('补全优先命中同一原文指纹的缓存，不联网', async () => {
    const adapter = createAdapterLoader()('infra/tauriBridge/bridges/pluginManager/lyricAdapter');
    const { getLyricOriginalFingerprint } = createLoader()('common/lyricSupplement');
    const fingerprint = getLyricOriginalFingerprint(ORIGINAL);
    const calls = [];
    const deps = createSupplementDeps({
        callPluginMethod: async (params) => {
            calls.push(params);
            return null;
        },
        meta: {
            getLyricTranslationCache: async () => ({
                originalFingerprint: fingerprint,
                translation: '[00:01.00]你好\n[00:05.00]世界',
            }),
            setLyricTranslationCache: async () => {
                assert.fail('命中缓存不应重写');
            },
        },
    });

    const result = await adapter.getLyricTranslationSupplement(
        {
            musicItem: { platform: '本地', id: 'local-1', title: 'Song', artist: 'Singer' },
            originalSource: ORIGINAL,
            originalFingerprint: fingerprint,
        },
        deps,
    );
    assert.deepEqual(result, { translation: '[00:01.00]你好\n[00:05.00]世界' });
    assert.equal(calls.length, 0);
});

test('缓存指纹不一致时重新搜索，联网命中只写独立补全缓存', async () => {
    const adapter = createAdapterLoader()('infra/tauriBridge/bridges/pluginManager/lyricAdapter');
    const { getLyricOriginalFingerprint } = createLoader()('common/lyricSupplement');
    const fingerprint = getLyricOriginalFingerprint(ORIGINAL);
    const calls = [];
    const writes = [];
    const deps = createSupplementDeps({
        callPluginMethod: async (params) => {
            calls.push(params);
            if (params.method === 'search') {
                return {
                    isEnd: true,
                    data: [
                        {
                            id: 't1',
                            platform: 'tx',
                            title: 'Song',
                            artist: 'Singer',
                            duration: 100,
                        },
                    ],
                };
            }
            if (params.method === 'getLyric') {
                return {
                    rawLrc: '[00:01.00]Hello\n[00:05.00]World',
                    translation: '[00:01.00]你好\n[00:05.00]世界',
                };
            }
            return null;
        },
        meta: {
            getLyricTranslationCache: async () => ({
                originalFingerprint: 'stale-fingerprint',
                translation: '[00:01.00]旧译文',
            }),
            setLyricTranslationCache: async (platform, musicId, cache) => {
                writes.push({ platform, musicId, cache });
            },
        },
        // 原平台（tx）插件也要参与补全
        listLyricSearchPlugins: () => [{ platform: 'tx' }],
    });

    const result = await adapter.getLyricTranslationSupplement(
        {
            musicItem: {
                platform: 'tx',
                id: 'tx-1',
                title: 'Song',
                artist: 'Singer',
                duration: 100,
            },
            originalSource: ORIGINAL,
            originalFingerprint: fingerprint,
        },
        deps,
    );

    assert.deepEqual(result, { translation: '[00:01.00] 你好\n[00:05.00] 世界' });
    const search = calls.find((item) => item.method === 'search');
    assert.ok(search, '应发起歌词搜索');
    assert.equal(search.platform, 'tx');
    assert.equal(search.args[2], 'lyric');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].platform, 'tx');
    assert.equal(writes[0].musicId, 'tx-1');
    assert.deepEqual(writes[0].cache, {
        originalFingerprint: fingerprint,
        translation: '[00:01.00] 你好\n[00:05.00] 世界',
    });
});

test('无译文或时间轴贴不上的候选被跳过，全部失败返回 null', async () => {
    const adapter = createAdapterLoader()('infra/tauriBridge/bridges/pluginManager/lyricAdapter');
    const { getLyricOriginalFingerprint } = createLoader()('common/lyricSupplement');
    const fingerprint = getLyricOriginalFingerprint(ORIGINAL);
    const writes = [];
    const lyricCandidates = [];
    const deps = createSupplementDeps({
        callPluginMethod: async (params) => {
            if (params.method === 'search') {
                return {
                    isEnd: true,
                    data: [
                        { id: 'c1', platform: 'tx', title: 'Song', artist: 'Singer' },
                        { id: 'c2', platform: 'tx', title: 'Song', artist: 'Singer' },
                    ],
                };
            }
            lyricCandidates.push(params.args[0].id);
            if (params.args[0].id === 'c1') {
                return { rawLrc: '[00:01.00]Hello\n[00:05.00]World' };
            }
            return { rawLrc: '[01:00.00]Hello', translation: '[01:00.00]你好' };
        },
        meta: {
            getLyricTranslationCache: async () => null,
            setLyricTranslationCache: async (...args) => writes.push(args),
        },
    });

    const result = await adapter.getLyricTranslationSupplement(
        {
            musicItem: { platform: '本地', id: 'local-1', title: 'Song', artist: 'Singer' },
            originalSource: ORIGINAL,
            originalFingerprint: fingerprint,
        },
        deps,
    );
    assert.equal(result, null);
    assert.equal(writes.length, 0);
    assert.deepEqual(lyricCandidates.sort(), ['c1', 'c2']);
});

function createLyricManagerHarness(options = {}) {
    const values = new Map();
    const atoms = {
        currentLyric: Symbol('currentLyric'),
        progress: Symbol('progress'),
        associatedLyric: Symbol('associatedLyric'),
    };
    values.set(atoms.progress, { currentTime: 0, duration: 100 });
    const config = { 'lyric.translationSupplement': options.supplementEnabled === true };
    const calls = { getLyric: [], supplement: [] };
    let supplementImpl = options.supplement ?? (async () => null);
    const storeStub = {
        get: (atom) => values.get(atom),
        set: (atom, value) => values.set(atom, value),
    };
    const load = createLoader({
        './store': {
            store: storeStub,
            currentLyricAtom: atoms.currentLyric,
            progressAtom: atoms.progress,
            associatedLyricAtom: atoms.associatedLyric,
        },
        '@infra/pluginManager/renderer': {
            adapters: {
                getLyric: async (musicItem) => {
                    calls.getLyric.push(musicItem);
                    return options.lyric ? options.lyric(musicItem) : null;
                },
                supplementLyricTranslation: async (musicItem, source) => {
                    calls.supplement.push({ musicItem, source });
                    return supplementImpl(musicItem, source);
                },
            },
        },
        '@infra/mediaMeta/renderer': {
            getMeta: async () => options.meta ?? null,
            setMeta: async () => {},
        },
        '@infra/appConfig/renderer': {
            getConfigByKey: (key) => config[key],
        },
        '@infra/neteaseAccount/renderer': { getLyric: async () => null },
        '@infra/kugouAccount/renderer': { resolveLyrics: async () => null },
        '@infra/kugouAccount/common/types': { KUGOU_CONCEPT_SOURCE: 'kugou-concept' },
        '@infra/subsonic/renderer': { lyrics: async () => null, parseSubsonicPlatform: () => null },
    });
    const LyricManager = load('renderer/mainWindow/core/trackPlayer/lyricManager').default;
    return {
        manager: new LyricManager(),
        values,
        atoms,
        config,
        calls,
        setSupplement: (fn) => {
            supplementImpl = fn;
        },
    };
}

test('开关关闭时不发起在线补全；已有译文时也不发起', async () => {
    const off = createLyricManagerHarness({
        supplementEnabled: false,
        lyric: async () => ORIGINAL,
    });
    await off.manager.fetchLyric({ platform: '本地', id: 'local-1', title: 'Song', artist: 'S' });
    await flush();
    assert.equal(off.calls.supplement.length, 0);
    assert.equal(off.values.get(off.atoms.currentLyric).parser.hasTranslation, false);

    const hasTranslation = createLyricManagerHarness({
        supplementEnabled: true,
        lyric: async () => ({
            rawLrc: '[00:01.00]Hello\n[00:05.00]World',
            translation: '[00:01.00]你好\n[00:05.00]世界',
        }),
    });
    await hasTranslation.manager.fetchLyric({
        platform: '本地',
        id: 'local-1',
        title: 'Song',
        artist: 'S',
    });
    await flush();
    assert.equal(hasTranslation.calls.supplement.length, 0);
    assert.equal(
        hasTranslation.values.get(hasTranslation.atoms.currentLyric).parser.hasTranslation,
        true,
    );
});

test('补全成功后更新当前歌词译文，不改变原文与原始歌词源', async () => {
    let resolveSupplement;
    const pending = new Promise((resolve) => {
        resolveSupplement = resolve;
    });
    const harness = createLyricManagerHarness({
        supplementEnabled: true,
        lyric: async () => ORIGINAL,
        supplement: async () => pending,
    });
    harness.values.set(harness.atoms.progress, { currentTime: 6, duration: 100 });

    await harness.manager.fetchLyric({
        platform: '本地',
        id: 'local-1',
        title: 'Song',
        artist: 'Singer',
    });
    await flush();
    assert.equal(harness.calls.supplement.length, 1);
    assert.equal(harness.values.get(harness.atoms.currentLyric).parser.hasTranslation, false);
    assert.equal(harness.values.get(harness.atoms.currentLyric).currentLrc.lrc, 'World');

    resolveSupplement({ translation: '[00:01.00]你好\n[00:05.00]世界' });
    await flush();

    const lyric = harness.values.get(harness.atoms.currentLyric);
    assert.equal(lyric.parser.hasTranslation, true);
    assert.equal(lyric.currentLrc.lrc, 'World');
    assert.equal(lyric.currentLrc.translation, '世界');
    assert.equal(harness.calls.supplement[0].source.translation, undefined);
    assert.equal(ORIGINAL.translation, undefined);
});

test('切歌、重新加载歌词或关闭开关后丢弃迟到的补全结果', async () => {
    const pending = [];
    const harness = createLyricManagerHarness({
        supplementEnabled: true,
        lyric: async (musicItem) => ({
            rawLrc: musicItem.title === 'A' ? '[00:01.00]Hello' : '[00:01.00]Other',
        }),
        supplement: async (musicItem) =>
            new Promise((resolve) => {
                pending.push({ title: musicItem.title, resolve });
            }),
    });
    harness.values.set(harness.atoms.progress, { currentTime: 2, duration: 100 });

    await harness.manager.fetchLyric({ platform: '本地', id: 'a', title: 'A', artist: 'S' });
    await flush();
    await harness.manager.fetchLyric({ platform: '本地', id: 'b', title: 'B', artist: 'S' });
    await flush();
    assert.equal(pending.length, 2);

    // 切歌后旧请求的补全结果被丢弃
    pending[0].resolve({ translation: '[00:01.00]A译文' });
    await flush();
    let lyric = harness.values.get(harness.atoms.currentLyric);
    assert.equal(lyric.currentLrc.lrc, 'Other');
    assert.equal(lyric.parser.hasTranslation, false);

    // 同一首歌重新加载后，旧请求的补全结果同样作废
    await harness.manager.fetchLyric({ platform: '本地', id: 'b', title: 'B', artist: 'S' });
    await flush();
    assert.equal(pending.length, 3);
    pending[1].resolve({ translation: '[00:01.00]旧B译文' });
    await flush();
    lyric = harness.values.get(harness.atoms.currentLyric);
    assert.equal(lyric.parser.hasTranslation, false);

    // 关闭开关后，新请求的结果也不应用
    harness.config['lyric.translationSupplement'] = false;
    pending[2].resolve({ translation: '[00:01.00]新B译文' });
    await flush();
    lyric = harness.values.get(harness.atoms.currentLyric);
    assert.equal(lyric.parser.hasTranslation, false);
});
