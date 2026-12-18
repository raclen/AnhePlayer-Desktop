/* eslint-disable @typescript-eslint/no-require-imports */
/*
 * 非 UI 回归：音源插件会话内熔断器。
 * 通过 TypeScript transpile + VM 载入真实纯逻辑，验证硬失败判定、阈值、冷却与重置。
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const MODULES = {
    lxRuntime: resolve(__dirname, '../src/infra/pluginManager/common/lxRuntime.ts'),
    circuit: resolve(__dirname, '../src/infra/pluginManager/common/pluginCircuitBreaker.ts'),
};
const compiled = new Map();

function compile(filename) {
    if (!compiled.has(filename)) {
        const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
                esModuleInterop: true,
            },
        });
        compiled.set(filename, outputText);
    }
    return compiled.get(filename);
}

function runCommonJs(filename, dependencies, globals = {}) {
    const module = { exports: {} };
    runInNewContext(
        compile(filename),
        {
            URL,
            ...globals,
            module,
            exports: module.exports,
            require(id) {
                if (!Object.hasOwn(dependencies, id)) {
                    throw new Error(`Unexpected import: ${id}`);
                }
                return dependencies[id];
            },
        },
        { filename },
    );
    return module.exports;
}

const lxRuntime = runCommonJs(MODULES.lxRuntime, {});
const { isCircuitHardFailure, PluginCircuitBreaker, PLUGIN_CIRCUIT_COOLDOWN_MS } = runCommonJs(
    MODULES.circuit,
    { './lxRuntime': lxRuntime },
);

const httpError = (status) => new lxRuntime.LxRuntimeError({ code: 'http-status', status });

test('只有 401/403/429/5xx 计入熔断硬失败', () => {
    for (const status of [401, 403, 429, 500, 502, 503, 504, 599]) {
        assert.equal(isCircuitHardFailure(httpError(status)), true, `status ${status}`);
    }
    for (const status of [400, 404, 408, 410]) {
        assert.equal(isCircuitHardFailure(httpError(status)), false, `status ${status}`);
    }
    for (const code of ['timeout', 'network', 'cancelled', 'circuit-open', 'script-error']) {
        assert.equal(isCircuitHardFailure(new lxRuntime.LxRuntimeError({ code })), false, code);
    }
    assert.equal(isCircuitHardFailure(new Error('network')), false);
    assert.equal(isCircuitHardFailure(null), false);
});

test('连续硬失败达到阈值后熔断，冷却期内直接拒绝且不重复计数', () => {
    let now = 1_000;
    const breaker = new PluginCircuitBreaker({ threshold: 2, cooldownMs: 60_000, now: () => now });

    breaker.assertAvailable('source:self:kg');
    breaker.recordFailure('source:self:kg', httpError(401));
    assert.equal(breaker.isOpen('source:self:kg'), false);
    breaker.assertAvailable('source:self:kg');

    breaker.recordFailure('source:self:kg', httpError(503));
    assert.equal(breaker.isOpen('source:self:kg'), true);
    assert.throws(
        () => breaker.assertAvailable('source:self:kg'),
        (error) => lxRuntime.describeLxFailure(error).code === 'circuit-open',
    );

    // 冷却期间再次记录失败不延长冷却时间。
    now += 30_000;
    breaker.recordFailure('source:self:kg', httpError(500));
    now += 30_000;
    breaker.assertAvailable('source:self:kg');
    assert.equal(breaker.isOpen('source:self:kg'), false);
});

test('成功调用重置连续失败，普通失败不累计到熔断阈值', () => {
    let now = 0;
    const breaker = new PluginCircuitBreaker({ threshold: 2, cooldownMs: 60_000, now: () => now });

    breaker.recordFailure('plugin', httpError(429));
    breaker.recordSuccess('plugin');
    breaker.recordFailure('plugin', httpError(429));
    assert.equal(breaker.isOpen('plugin'), false);

    breaker.recordFailure('plugin', new lxRuntime.LxRuntimeError({ code: 'timeout' }));
    breaker.recordFailure('plugin', new lxRuntime.LxRuntimeError({ code: 'no-url' }));
    breaker.recordFailure('plugin', httpError(404));
    assert.equal(breaker.isOpen('plugin'), false);
    breaker.assertAvailable('plugin');
});

test('冷却结束后需重新累计失败次数，不同插件键互不影响', () => {
    let now = 10_000;
    const breaker = new PluginCircuitBreaker({
        threshold: 2,
        cooldownMs: PLUGIN_CIRCUIT_COOLDOWN_MS,
        now: () => now,
    });

    breaker.recordFailure('a', httpError(401));
    breaker.recordFailure('b', httpError(401));
    breaker.recordFailure('a', httpError(401));
    assert.equal(breaker.isOpen('a'), true);
    assert.equal(breaker.isOpen('b'), false);
    breaker.assertAvailable('b');

    now += PLUGIN_CIRCUIT_COOLDOWN_MS;
    assert.equal(breaker.isOpen('a'), false);
    breaker.assertAvailable('a');
    // 冷却到期后只失败一次还不足以再次熔断。
    breaker.recordFailure('a', httpError(403));
    assert.equal(breaker.isOpen('a'), false);
    breaker.recordFailure('a', httpError(403));
    assert.equal(breaker.isOpen('a'), true);

    breaker.reset('a');
    assert.equal(breaker.isOpen('a'), false);
    breaker.recordFailure('b', httpError(502));
    breaker.recordFailure('b', httpError(502));
    assert.equal(breaker.isOpen('b'), true);
    breaker.reset();
    assert.equal(breaker.isOpen('b'), false);
});
