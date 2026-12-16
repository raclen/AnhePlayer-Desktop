/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

// 仅测试非 UI 的缓存维护逻辑：不渲染组件，也不搭通用测试框架。
function loadModule() {
    const filename = resolve(__dirname, '..', 'src/infra/systemUtil/cacheMaintenance.ts');
    const exports = {};
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    runInNewContext(
        outputText,
        {
            exports,
            console,
            require(id) {
                if (id === '@infra/appConfig/renderer' || id === './renderer') {
                    return { default: {} };
                }
                throw new Error(`Unexpected import: ${id}`);
            },
        },
        { filename },
    );
    return exports;
}

const { CacheMaintenanceService, shouldNotifyCacheActivity } = loadModule();
const MB = 1024 * 1024;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness(initial = {}, system = {}, clock = {}) {
    let config = {
        'normal.autoClearCache': true,
        'normal.cacheSizeLimitMB': 1024,
        ...initial,
    };
    let configListener = null;
    let unsubscribed = 0;
    const timers = new Map();
    let nextTimerId = 1;
    const calls = { size: 0, clear: 0 };
    let currentTime = clock.initialNow ?? 1_000_000;

    const service = new CacheMaintenanceService({
        appConfig: {
            getConfigByKey: (key) => config[key],
            onConfigUpdated: (callback) => {
                configListener = callback;
                return () => {
                    configListener = null;
                    unsubscribed += 1;
                };
            },
        },
        systemUtil: {
            getCacheSize: async () => {
                calls.size += 1;
                return system.getSize ? system.getSize() : 10 * MB;
            },
            clearCache: async () => {
                calls.clear += 1;
                if (system.clear) return system.clear();
            },
        },
        setTimeout: (callback, delay) => {
            const id = nextTimerId++;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout: (id) => timers.delete(id),
        now: () => currentTime,
        debounceMs: clock.debounceMs ?? 15_000,
        minIntervalMs: clock.minIntervalMs ?? 60_000,
        logError: () => {},
    });

    return {
        service,
        calls,
        timers,
        get unsubscribed() {
            return unsubscribed;
        },
        advanceBy(ms) {
            currentTime += ms;
        },
        update(patch) {
            config = { ...config, ...patch };
            configListener?.(patch, config);
        },
        fireNext(delay) {
            const entry = [...timers.entries()].find(
                ([, t]) => delay === undefined || t.delay === delay,
            );
            assert.ok(entry, `Missing timer with delay ${delay}`);
            timers.delete(entry[0]);
            currentTime += entry[1].delay;
            entry[1].callback();
            return entry[1].delay;
        },
    };
}

test('启动立即检查一次，完成后空闲不保留后台轮询定时器', async () => {
    const h = harness();
    const dispose = h.service.start();
    assert.equal(h.timers.size, 1);
    assert.equal(h.fireNext(), 0);
    await flush();
    assert.equal(h.calls.size, 1, '首次检查应读取大小');
    assert.equal(h.calls.clear, 0, '未超阈值不应清理');
    assert.equal(h.timers.size, 0, '空闲时不应再排周期轮询定时器');
    assert.equal(h.service.getSnapshot().lastKnownSize, 10 * MB, 'UI 能拿到实际大小');
    dispose();
    assert.equal(h.timers.size, 0);
    assert.equal(h.unsubscribed, 1);
});

test('资源写入或切歌触发防抖检查，连续突发活动合并为一次', async () => {
    let size = 10 * MB;
    const h = harness({}, { getSize: () => size });
    h.service.start();
    assert.equal(h.fireNext(), 0);
    await flush();
    assert.equal(h.calls.size, 1);

    // 经过冷却期后连续触发多次活动，只应排期一个 15 秒防抖定时器
    h.advanceBy(70_000);
    h.service.notifyActivity();
    h.service.notifyActivity();
    h.service.notifyActivity();
    assert.deepEqual(
        [...h.timers.values()].map((t) => t.delay),
        [15_000],
    );

    size = 1500 * MB;
    assert.equal(h.fireNext(), 15_000);
    await flush();
    await flush();
    assert.equal(h.calls.clear, 1, '超限后应自动清理');
    assert.equal(h.timers.size, 0, '本轮清理完成后不再空转排期');
});

test('两次活动检查受最小冷却时间限制，避免高频切歌反复扫盘', async () => {
    const h = harness();
    h.service.start();
    h.fireNext();
    await flush();
    assert.equal(h.calls.size, 1);

    // 上次检查完成 10 秒后又有活动，应至少等待剩余冷却（50 秒）
    h.advanceBy(10_000);
    h.service.notifyActivity();
    assert.deepEqual(
        [...h.timers.values()].map((t) => t.delay),
        [50_000],
    );

    h.fireNext();
    await flush();
    assert.equal(h.calls.size, 2);
    assert.equal(h.timers.size, 0);
});

test('超阈值才自动清理，并在原生完成后重新统计', async () => {
    let size = 2048 * MB;
    let done = false;
    const h = harness(
        { 'normal.cacheSizeLimitMB': 1024 },
        {
            getSize: () => size,
            clear: async () => {
                await new Promise((resolve) => setImmediate(resolve));
                done = true;
                size = 3 * MB;
            },
        },
    );
    h.service.start();
    h.fireNext();
    await flush();
    await flush();
    assert.equal(h.calls.clear, 1);
    assert.equal(done, true);
    assert.equal(h.calls.size, 2, '清理完成后应再读一次实际大小');
    assert.equal(h.service.getSnapshot().lastKnownSize, 3 * MB);
    assert.equal(h.service.getSnapshot().lastAutoResult, 'cleared');
});

test('关闭自动清理后不统计、不清缓存、不响应活动；重新开启立即检查', async () => {
    const h = harness({ 'normal.autoClearCache': false });
    h.service.start();
    h.service.notifyActivity();
    assert.equal(h.timers.size, 0);
    assert.equal(h.calls.size, 0);

    h.update({ 'normal.autoClearCache': true });
    assert.equal(h.timers.size, 1);
    assert.equal([...h.timers.values()][0].delay, 0, '配置变化应立即检查');
    h.fireNext();
    await flush();
    assert.equal(h.calls.size, 1);

    h.advanceBy(120_000);
    h.service.notifyActivity();
    assert.equal(h.timers.size, 1);
    h.update({ 'normal.autoClearCache': false });
    assert.equal(h.timers.size, 0, '禁用后取消定时器');
    assert.equal(h.service.getSnapshot().status.type, 'idle');
});

test('配置变化时取消旧定时器并立即检查，排队中的旧任务不会叠加清理', async () => {
    let resolveClear;
    const h = harness(
        { 'normal.cacheSizeLimitMB': 256 },
        {
            getSize: () => 512 * MB,
            clear: () => new Promise((resolve) => (resolveClear = resolve)),
        },
    );
    h.service.start();
    h.fireNext();
    await flush();
    assert.equal(h.calls.clear, 1, '第一轮超阈值正在清理');

    h.update({ 'normal.cacheSizeLimitMB': 1024 });
    assert.equal(h.timers.size, 0, '清理进行中不叠加第二个 timer');
    resolveClear();
    await flush();
    await flush();
    assert.equal(h.timers.size, 1, '完成后按新配置立即检查');
    assert.equal([...h.timers.values()][0].delay, 0);
});

test('检查进行中修改配置：旧检查失效，完成后立即按新配置重查一次', async () => {
    let size = 512 * MB;
    let resolveSize;
    let reads = 0;
    const h = harness(
        { 'normal.cacheSizeLimitMB': 256 },
        {
            getSize: () => {
                reads += 1;
                if (reads === 1) return new Promise((resolve) => (resolveSize = resolve));
                return Promise.resolve(size);
            },
            clear: async () => {
                throw new Error('旧配置下不应清理');
            },
        },
    );
    h.service.start();
    h.fireNext();
    await flush();
    assert.equal(reads, 1);

    h.update({ 'normal.cacheSizeLimitMB': 1024 });
    resolveSize(size);
    await flush();
    await flush();
    assert.equal(h.calls.clear, 0, '旧配置的检查结果不能触发清理');
    assert.equal(h.timers.size, 1);
    assert.equal([...h.timers.values()][0].delay, 0);
    h.fireNext();
    await flush();
    assert.equal(reads, 2);
    assert.equal(h.calls.clear, 0, '新阈值下未超限不应清理');
    assert.equal(h.timers.size, 0);
});

test('手动与自动清理串行，不产生并发原生命令', async () => {
    let activeClear = 0;
    let maxActiveClear = 0;
    const h = harness(
        {},
        {
            getSize: () => 2 * 1024 * MB,
            clear: async () => {
                activeClear += 1;
                maxActiveClear = Math.max(maxActiveClear, activeClear);
                await new Promise((resolve) => setTimeout(resolve, 5));
                activeClear -= 1;
            },
        },
    );
    h.service.start();
    const first = h.service.checkNow();
    const second = h.service.clearCache();
    await Promise.all([first, second]);
    assert.equal(maxActiveClear, 1, '同一时间只允许一个清理任务');
    assert.equal(h.calls.clear, 2);
});

test('读取失败会 reject 且不伪造 0；失败后不会紧循环，新活动仍受冷却保护', async () => {
    const h = harness(
        {},
        {
            getSize: () => {
                throw new Error('native unavailable');
            },
        },
    );
    h.service.start();
    h.fireNext();
    await flush();
    assert.equal(h.service.getSnapshot().lastKnownSize, null);
    assert.equal(h.service.getSnapshot().status.type, 'error');
    assert.equal(h.calls.clear, 0);
    assert.equal(h.timers.size, 0, '失败后不应自动空转循环');

    h.service.notifyActivity();
    assert.deepEqual(
        [...h.timers.values()].map((t) => t.delay),
        [60_000],
        '失败后收到新活动也应等待冷却间隔',
    );
    await assert.rejects(h.service.refreshSize(), /native unavailable/);
    assert.equal(h.service.getSnapshot().lastKnownSize, null);
});

test('手动清理等待原生完成后才统计；统计失败保留 null 并友好 consume', async () => {
    let phase = 'before';
    const h = harness(
        {},
        {
            getSize: () => {
                if (phase === 'before') return 12 * MB;
                throw new Error('stat failed');
            },
            clear: async () => {
                await new Promise((resolve) => setImmediate(resolve));
                phase = 'after';
            },
        },
    );
    h.service.start();
    h.fireNext();
    await flush();
    const sizeAfter = await h.service.clearCache();
    assert.equal(phase, 'after');
    assert.equal(sizeAfter, null, '统计失败不能用 0 冒充');
    assert.equal(h.service.getSnapshot().lastKnownSize, null);
});

test('原生清理失败会 reject，不推进为已清理状态，后续任务仍可执行', async () => {
    let fail = true;
    const h = harness(
        {},
        {
            getSize: () => 8 * MB,
            clear: async () => {
                if (fail) throw new Error('clear failed');
            },
        },
    );
    h.service.start();
    h.fireNext();
    await flush();
    await assert.rejects(h.service.clearCache(), /clear failed/);
    assert.equal(h.service.getSnapshot().status.type, 'error');
    assert.equal(h.service.getSnapshot().lastAutoResult, null);

    fail = false;
    const sizeAfter = await h.service.clearCache();
    assert.equal(sizeAfter, 8 * MB);
    assert.equal(h.service.getSnapshot().status.type, 'ready');
});

test('卸载后取消定时器与订阅，迟到结果不更新状态', async () => {
    let resolveSize;
    const h = harness(
        {},
        {
            getSize: () => new Promise((resolve) => (resolveSize = resolve)),
        },
    );
    const dispose = h.service.start();
    h.fireNext();
    await flush();
    dispose();
    assert.equal(h.timers.size, 0);
    assert.equal(h.unsubscribed, 1);
    const before = h.service.getSnapshot();
    resolveSize(42 * MB);
    await flush();
    assert.deepEqual(h.service.getSnapshot(), before, '卸载后的迟到结果不能派发');
});

test('shouldNotifyCacheActivity 仅对外部缓存资源返回 true', () => {
    assert.equal(
        shouldNotifyCacheActivity({
            name: 'https://p2.music.126.net/cover.jpg',
            initiatorType: 'img',
            transferSize: 0,
        }),
        true,
    );
    assert.equal(
        shouldNotifyCacheActivity({
            name: 'http://127.0.0.1:45678/stream.mp3',
            initiatorType: 'audio',
            transferSize: 0,
        }),
        true,
    );
    assert.equal(
        shouldNotifyCacheActivity({
            name: 'https://api.example.com/song',
            initiatorType: 'fetch',
            transferSize: 1024,
        }),
        true,
    );
    assert.equal(
        shouldNotifyCacheActivity({
            name: 'http://tauri.localhost/assets/index.js',
            initiatorType: 'script',
            transferSize: 1024,
        }),
        false,
    );
    assert.equal(
        shouldNotifyCacheActivity({
            name: 'http://asset.localhost/local.mp3',
            initiatorType: 'audio',
            transferSize: 1024,
        }),
        false,
    );
    assert.equal(
        shouldNotifyCacheActivity({
            name: 'data:image/png;base64,AAA',
            initiatorType: 'img',
            transferSize: 0,
        }),
        false,
    );
});
