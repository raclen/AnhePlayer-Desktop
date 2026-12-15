/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

// 只验证快捷键基础设施与 IPC 顺序，不挂载组件或构造 UI 测试脚手架。
function loadTs(file, imports = {}, context = {}) {
    const filename = resolve(__dirname, '..', file);
    const exports = {};
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    runInNewContext(
        outputText,
        {
            exports,
            ...context,
            require(id) {
                assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
                return imports[id];
            },
        },
        { filename },
    );
    return exports;
}

const accelerator = loadTs('src/infra/shortCut/common/accelerator.ts');

function snapshot(revision, entries = [], extra = {}) {
    return { revision, enabled: true, suspended: false, registrations: entries, ...extra };
}

function registration(action, keys, registered = true) {
    return { action, accelerator: keys, registered, error: registered ? null : 'occupied' };
}

function harness(initialConfig, options = {}) {
    let config = { 'shortCut.enableLocal': true, ...initialConfig };
    let bindings = {};
    let updateConfig;
    let onNativeStatus;
    let unsubscriptions = 0;
    const commands = [];
    const calls = [];
    const renderer = loadTs(
        'src/infra/shortCut/renderer.ts',
        {
            tinykeys: {
                tinykeys(_window, next) {
                    bindings = next;
                    return () => {
                        bindings = {};
                        unsubscriptions++;
                    };
                },
            },
            './common/accelerator': accelerator,
            '@infra/tauriBridge/ipc': {
                async tauriListen(event, cb) {
                    assert.equal(event, 'global-shortcut-status');
                    onNativeStatus = cb;
                    return () => {};
                },
                async tauriInvoke(command, args) {
                    calls.push({ command, args });
                    if (options.invoke) return options.invoke(command, args);
                    return snapshot(calls.length, [], {
                        enabled: false,
                        suspended: args?.suspended ?? false,
                    });
                },
            },
            '@infra/tauriBridge/bridges/data/pathUtils': {
                isMacHost: () => options.isMac ?? false,
            },
        },
        { window: {} },
    ).default;
    renderer.setup({
        appConfig: {
            getConfigByKey: (key) => config[key],
            onConfigUpdated: (cb) => {
                updateConfig = cb;
            },
        },
        appSync: { sendCommand: (command) => commands.push(command) },
    });
    return {
        renderer,
        commands,
        calls,
        get bindings() {
            return bindings;
        },
        get unsubscriptions() {
            return unsubscriptions;
        },
        update(patch) {
            config = { ...config, ...patch };
            updateConfig(patch);
        },
        native(status) {
            onNativeStatus(status);
        },
        press(keys, extra = {}) {
            let prevented = false;
            const event = {
                target: null,
                repeat: false,
                defaultPrevented: false,
                isComposing: false,
                preventDefault() {
                    prevented = true;
                },
                ...extra,
            };
            const handler = bindings[accelerator.acceleratorToTinykeys(keys)];
            assert.equal(typeof handler, 'function', `Missing binding: ${keys}`);
            handler(event);
            return prevented;
        },
    };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('快捷键身份兼容大小写、修饰键顺序、旧键名与宿主平台', () => {
    const { shortcutIdentity: id, acceleratorToTinykeys: convert } = accelerator;
    assert.equal(id('CmdOrCtrl+Shift+P'), id('shift+CTRL+KeyP'));
    assert.equal(id('CommandOrControl+P', true), id('Meta+p', true));
    assert.notEqual(id('Control+P', true), id('CmdOrCtrl+P', true));
    assert.notEqual(id('Meta+P'), id('CmdOrCtrl+P'));
    assert.equal(id('Alt+Up'), id('Alt+ArrowUp'));
    assert.equal(id('Ctrl+ '), id('Control+Space'));
    assert.equal(id('Control++'), id('Ctrl+Plus'));
    assert.notEqual(id('Ctrl+Plus'), id('Ctrl'));
    assert.equal(convert('CmdOrCtrl+Shift+P'), '$mod+Shift+p');
    assert.equal(convert(' '), 'Space');
    assert.equal(convert('Ctrl + P'), 'Control+p');
    assert.equal(convert('MediaNextTrack'), 'MediaTrackNext');
});

test('原有本地绑定仍派发一次，配置关闭后清除监听', async () => {
    const h = harness({ 'shortCut.shortcuts': { 'play/pause': { local: ['Ctrl', 'P'] } } });
    await flush();
    assert.equal(h.press('Ctrl+P'), true);
    assert.deepEqual(h.commands, ['play/pause']);
    h.update({ 'shortCut.enableLocal': false });
    assert.equal(h.unsubscriptions, 1);
    assert.equal(Object.keys(h.bindings).length, 0);
});

test('同键的全局注册成功时不再执行本地动作，失败或暂停时仍可本地使用', async () => {
    const h = harness({ 'shortCut.shortcuts': { 'play/pause': { local: ['CmdOrCtrl', 'P'] } } });
    await flush();
    h.native(snapshot(10, [registration('skip-next', 'Control+P')]));
    assert.equal(h.press('CmdOrCtrl+P'), true);
    assert.deepEqual(h.commands, []);
    h.native(snapshot(11, [registration('skip-next', 'Control+P', false)]));
    h.press('CmdOrCtrl+P');
    h.native(snapshot(12, [registration('skip-next', 'Control+P')], { suspended: true }));
    h.press('CmdOrCtrl+P');
    h.native(snapshot(13, [registration('skip-next', 'Control+P')], { enabled: false }));
    h.press('CmdOrCtrl+P');
    assert.deepEqual(h.commands, ['play/pause', 'play/pause', 'play/pause']);
});

test('macOS 的 Control 和 Command 不混用，另一个组合键不被误抑制', async () => {
    const h = harness(
        { 'shortCut.shortcuts': { 'play/pause': { local: ['Control', 'P'] } } },
        { isMac: true },
    );
    await flush();
    h.native(snapshot(10, [registration('skip-next', 'CmdOrCtrl+P')]));
    assert.equal(h.press('Control+P'), true);
    assert.deepEqual(h.commands, ['play/pause']);
});

test('输入、IME、已消费事件和长按重复不误触发动作', async () => {
    const h = harness({ 'shortCut.shortcuts': { 'play/pause': { local: ['Space'] } } });
    await flush();
    for (const extra of [
        { target: { tagName: 'INPUT' } },
        { target: { tagName: 'TEXTAREA' } },
        { target: { tagName: 'SELECT' } },
        { target: { tagName: 'DIV', isContentEditable: true } },
        { isComposing: true },
        { repeat: true },
        { defaultPrevented: true },
    ])
        assert.equal(h.press('Space', extra), false);
    assert.deepEqual(h.commands, []);
    h.press('Space');
    assert.deepEqual(h.commands, ['play/pause']);
});

test('原生状态按 revision 接收，迟到查询不能覆盖新事件，订阅可以移除', async () => {
    let finishQuery;
    const h = harness(
        {},
        {
            invoke() {
                return new Promise((resolve) => {
                    finishQuery = resolve;
                });
            },
        },
    );
    await flush();
    const seen = [];
    const off = h.renderer.onGlobalStatusChanged((status) => seen.push(status.revision));
    h.native(snapshot(20));
    finishQuery(snapshot(5));
    await flush();
    assert.equal(h.renderer.getGlobalStatus().revision, 20);
    assert.deepEqual(seen, [20]);
    off();
    h.native(snapshot(21));
    assert.deepEqual(seen, [20]);
});

test('录制立即抑制本地动作，暂停/恢复 IPC 按调用顺序执行', async () => {
    const h = harness({ 'shortCut.shortcuts': { 'play/pause': { local: ['Ctrl', 'P'] } } });
    await flush();
    const pending = h.renderer.setCaptureActive(true);
    assert.equal(h.press('Ctrl+P'), false);
    await pending;
    const release = h.renderer.setCaptureActive(false);
    const nextCapture = h.renderer.setCaptureActive(true);
    await Promise.all([release, nextCapture]);
    assert.deepEqual(
        h.calls
            .filter((c) => c.command === 'global_shortcut_set_capture')
            .map((c) => c.args.suspended),
        [true, false, true],
    );
    assert.equal(h.press('Ctrl+P'), false);
    await h.renderer.setCaptureActive(false);
    assert.equal(h.press('Ctrl+P'), true);
});

test('暂停失败不会卡住后续恢复请求，非Tauri宿主不伪造成功', async () => {
    let fail = true;
    const h = harness(
        {},
        {
            invoke(command, args) {
                if (command === 'global_shortcut_set_capture' && args.suspended && fail) {
                    fail = false;
                    throw new Error('原生失败');
                }
                return snapshot(10, [], { enabled: false });
            },
        },
    );
    await flush();
    await assert.rejects(h.renderer.setCaptureActive(true), /原生失败/);
    await h.renderer.setCaptureActive(false);
    assert.equal(h.calls.at(-1).args.suspended, false);
    const browser = harness(
        {},
        {
            invoke() {
                return null;
            },
        },
    );
    await flush();
    await assert.rejects(browser.renderer.refreshGlobalStatus(), /原生宿主/);
    await assert.rejects(browser.renderer.setCaptureActive(true), /暂停/);
    assert.equal(browser.renderer.getGlobalStatus(), null);
});

test('录制必须确认已释放系统组合键，不能把注销失败当作录制就绪', async () => {
    const h = harness(
        {},
        {
            invoke(command) {
                if (command === 'global_shortcut_status') return snapshot(1);
                return snapshot(
                    2,
                    [{ ...registration('play/pause', 'Ctrl+P'), error: 'unregister_failed' }],
                    { suspended: true },
                );
            },
        },
    );
    await flush();
    await assert.rejects(h.renderer.setCaptureActive(true), /释放系统快捷键/);
    assert.equal(h.renderer.getGlobalStatus().registrations[0].error, 'unregister_failed');
});

test('较新的原生恢复状态不能被迟到的录制确认覆盖', async () => {
    let finishCapture;
    const h = harness(
        {},
        {
            invoke(command) {
                if (command === 'global_shortcut_status') return snapshot(1);
                return new Promise((resolve) => {
                    finishCapture = resolve;
                });
            },
        },
    );
    await flush();
    const pending = h.renderer.setCaptureActive(true);
    await flush();
    h.native(snapshot(20));
    finishCapture(snapshot(19, [], { suspended: true }));
    await assert.rejects(pending, /释放系统快捷键/);
    assert.equal(h.renderer.getGlobalStatus().revision, 20);
});
