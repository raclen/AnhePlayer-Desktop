// 纯播放队列重排逻辑测试：不渲染 UI、不访问播放器或真实用户数据。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const test = require('node:test');
const { runInThisContext } = require('node:vm');
const ts = require('typescript');

const src = resolve(__dirname, '../src');

function createPlayQueueHarness() {
    const bridgeCalls = [];
    const atomValues = new Map();
    const musicQueueAtom = { name: 'musicQueueAtom' };
    const currentQueueIndexAtom = { name: 'currentQueueIndexAtom' };

    const mocks = {
        '@infra/musicSheet/renderer': {
            playQueueBridge: {
                getAll: async () => [],
                set: async (items) => {
                    bridgeCalls.push({ method: 'set', items });
                },
                add: async (items, afterIndex) => {
                    bridgeCalls.push({ method: 'add', items, afterIndex });
                },
                remove: async (bases) => {
                    bridgeCalls.push({ method: 'remove', bases });
                },
                clear: async () => {
                    bridgeCalls.push({ method: 'clear' });
                },
                reorder: async (orderedKeys) => {
                    bridgeCalls.push({ method: 'reorder', orderedKeys });
                },
            },
        },
        '@renderer/common/kvStore': {
            syncKV: {
                get: () => null,
                remove: () => {},
            },
        },
        './store': {
            musicQueueAtom,
            currentQueueIndexAtom,
            store: {
                set: (atom, value) => {
                    atomValues.set(atom, value);
                },
            },
        },
    };

    const loaded = new Map();
    function loadModule(path) {
        if (loaded.has(path)) return loaded.get(path).exports;
        const module = { exports: {} };
        loaded.set(path, module);
        const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText;

        const importModule = (name) => {
            if (Object.prototype.hasOwnProperty.call(mocks, name)) {
                return mocks[name];
            }
            if (name.startsWith('@common/')) {
                return loadModule(resolve(src, `${name.slice(1)}.ts`));
            }
            if (name.startsWith('.')) {
                return loadModule(resolve(dirname(path), `${name}.ts`));
            }
            throw new Error(`Unexpected import: ${name}`);
        };

        runInThisContext(`(function (module, exports, require) { ${compiled}\n})`, {
            filename: path,
        })(module, module.exports, importModule);
        return module.exports;
    }

    const PlayQueue = loadModule(
        resolve(src, 'renderer/mainWindow/core/trackPlayer/playQueue.ts'),
    ).default;

    return {
        queue: new PlayQueue(),
        bridgeCalls,
        getQueueAtom: () => atomValues.get(musicQueueAtom),
        getCurrentIndexAtom: () => atomValues.get(currentQueueIndexAtom),
    };
}

const makeSong = (id, platform = 'netease') => ({
    platform,
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
});

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

test('拖动当前播放项时，currentIndex 精准跟随到目标位置并持久化新顺序', async () => {
    const { queue, bridgeCalls, getCurrentIndexAtom } = createPlayQueueHarness();
    queue.setQueue([makeSong('1'), makeSong('2'), makeSong('3'), makeSong('4')], {
        playIndex: 1,
    });

    const changed = queue.reorder(1, 3);
    assert.equal(changed, true);
    assert.deepEqual(
        queue.queue.map((item) => item.id),
        ['1', '3', '4', '2'],
    );
    assert.equal(queue.getCurrentIndex(), 3);
    assert.equal(getCurrentIndexAtom(), 3);
    assert.equal(queue.getCurrentMusic()?.id, '2');

    await flushMicrotasks();
    const reorderCall = bridgeCalls.find((c) => c.method === 'reorder');
    assert.ok(reorderCall);
    assert.deepEqual(
        reorderCall.orderedKeys.map((k) => k.id),
        ['1', '3', '4', '2'],
    );
});

test('将当前播放项之前的歌曲拖到其后方时，currentIndex 减 1', () => {
    const { queue } = createPlayQueueHarness();
    queue.setQueue([makeSong('1'), makeSong('2'), makeSong('3'), makeSong('4')], {
        playIndex: 2,
    });

    assert.equal(queue.reorder(0, 2), true);
    assert.deepEqual(
        queue.queue.map((item) => item.id),
        ['2', '3', '1', '4'],
    );
    assert.equal(queue.getCurrentIndex(), 1);
    assert.equal(queue.getCurrentMusic()?.id, '3');
});

test('将当前播放项之后的歌曲拖到其前方时，currentIndex 加 1', () => {
    const { queue } = createPlayQueueHarness();
    queue.setQueue([makeSong('1'), makeSong('2'), makeSong('3'), makeSong('4')], {
        playIndex: 1,
    });

    assert.equal(queue.reorder(3, 1), true);
    assert.deepEqual(
        queue.queue.map((item) => item.id),
        ['1', '4', '2', '3'],
    );
    assert.equal(queue.getCurrentIndex(), 2);
    assert.equal(queue.getCurrentMusic()?.id, '2');
});

test('相同或越界索引不会修改队列也不触发持久化', async () => {
    const { queue, bridgeCalls } = createPlayQueueHarness();
    queue.setQueue([makeSong('1'), makeSong('2')], { playIndex: 0 });
    await flushMicrotasks();
    bridgeCalls.length = 0;

    assert.equal(queue.reorder(0, 0), false);
    assert.equal(queue.reorder(-1, 1), false);
    assert.equal(queue.reorder(0, 2), false);

    await flushMicrotasks();
    assert.equal(bridgeCalls.length, 0);
    assert.deepEqual(
        queue.queue.map((item) => item.id),
        ['1', '2'],
    );
});

test('Shuffle 模式下重排队列后，getNextIndex 仍能映射到正确歌曲', () => {
    const { queue } = createPlayQueueHarness();
    queue.setQueue([makeSong('1'), makeSong('2'), makeSong('3'), makeSong('4')], {
        playIndex: 0,
    });
    queue.enterShuffle();
    const nextSongBefore = queue.queue[queue.getNextIndex()]?.id;

    assert.equal(queue.reorder(3, 1), true);
    const nextSongAfter = queue.queue[queue.getNextIndex()]?.id;
    assert.equal(nextSongAfter, nextSongBefore);
});
