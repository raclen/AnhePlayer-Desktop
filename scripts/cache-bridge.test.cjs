/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

// 只验证 IPC 的完成/失败语义，不挂载界面，也不调用真实用户缓存。
function harness(invoke, desktop = true) {
    const filename = resolve(__dirname, '../src/infra/tauriBridge/bridges/systemUtil.ts');
    const window = desktop ? { __TAURI_INTERNALS__: {} } : {};
    const exports = {};
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    runInNewContext(
        outputText,
        {
            exports,
            window,
            console,
            require(id) {
                if (id === '@infra/systemUtil/common/constant')
                    return { CONTEXT_BRIDGE_KEY: 'bridge' };
                if (id === '../ipc') return { tauriInvoke: invoke };
                throw new Error(`Unexpected import: ${id}`);
            },
        },
        { filename },
    );
    exports.registerSystemUtilBridge();
    return window.bridge.app;
}

test('缓存统计返回真实大小，拒绝假零及无效结果', async () => {
    for (const size of [0, 13, 1024 * 1024]) {
        assert.equal(await harness(async () => size).getCacheSize(), size);
    }
    for (const size of [null, undefined, -1, NaN, Infinity, '123']) {
        await assert.rejects(harness(async () => size).getCacheSize(), /无法读取缓存大小/);
    }
});

test('缓存统计原样传播原生失败', async () => {
    await assert.rejects(
        harness(async () => {
            throw new Error('native-error');
        }).getCacheSize(),
        /native-error/,
    );
});

test('非桌面环境不得把跳过 IPC 伪装成清理成功', async () => {
    const app = harness(async () => null, false);
    await assert.rejects(app.getCacheSize(), /仅在桌面应用/);
    await assert.rejects(app.clearCache(), /仅在桌面应用/);
});

test('手动和自动共享原生清理请求，并等待回调完成', async () => {
    let calls = 0;
    let finish;
    const app = harness((command) => {
        assert.equal(command, 'clear_cache');
        calls++;
        return new Promise((resolve) => {
            finish = resolve;
        });
    });
    const first = app.clearCache();
    const second = app.clearCache();
    assert.equal(first, second);
    let completed = false;
    first.then(() => {
        completed = true;
    });
    await Promise.resolve();
    assert.equal(completed, false);
    assert.equal(calls, 1);
    finish();
    await first;
    assert.equal(completed, true);
});

test('失败清理释放在途状态，后续请求可以重试', async () => {
    let calls = 0;
    const app = harness(async () => {
        if (++calls === 1) throw new Error('clear-error');
    });
    await assert.rejects(app.clearCache(), /clear-error/);
    await app.clearCache();
    assert.equal(calls, 2);
});
