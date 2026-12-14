/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function loadTsModule(relPath, customRequire) {
    const exportsObject = {};
    const source = readFileSync(resolve(__dirname, relPath), 'utf8');
    const output = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    runInNewContext(output, {
        exports: exportsObject,
        module: { exports: exportsObject },
        require: customRequire || (() => ({})),
        performance,
        setInterval,
        clearInterval,
    });
    return exportsObject;
}

const audioFade = loadTsModule('../src/renderer/mainWindow/core/trackPlayer/audioFade.ts');
const tagHistory = loadTsModule(
    '../src/renderer/mainWindow/pages/RecommendSheetsPage/tagFilterHistory.ts',
    (id) => {
        if (id === '@renderer/common/kvStore') {
            return { syncKV: { get: () => null, set: () => {}, remove: () => {} } };
        }
        return {};
    },
);

test('audioFade 曲线与时长计算与移动端保持一致', () => {
    assert.equal(audioFade.AUDIO_FADE_DEFAULT_ENABLED, true);
    assert.equal(audioFade.AUDIO_FADE_DEFAULT_DURATION_MS, 500);
    assert.deepEqual([...audioFade.AUDIO_FADE_DURATION_OPTIONS_MS], [300, 500, 1000, 2000]);

    assert.equal(audioFade.sanitizeFadeDurationMs(0), 500);
    assert.equal(audioFade.sanitizeFadeDurationMs(-50), 500);
    assert.equal(audioFade.sanitizeFadeDurationMs(20), 100);
    assert.equal(audioFade.sanitizeFadeDurationMs(10000), 5000);

    assert.equal(audioFade.skipFadeOutDurationMs(500), 220);
    assert.equal(audioFade.skipFadeOutDurationMs(2000), 220);
    assert.equal(audioFade.skipFadeOutDurationMs(150), 150);

    assert.equal(audioFade.proportionalFadeDurationMs(500, 0.5), 250);
    assert.equal(audioFade.proportionalFadeDurationMs(500, 0), 1);

    assert.equal(audioFade.fadeInGain(0, 0), 0);
    assert.ok(audioFade.fadeInGain(0, 0.5) > 0.2 && audioFade.fadeInGain(0, 0.5) < 0.3);
    assert.equal(audioFade.fadeInGain(0, 1), 1);

    assert.ok(Math.abs(audioFade.fadeOutGain(0.8, 0) - 0.8) < 1e-6);
    assert.ok(Math.abs(audioFade.fadeOutGain(0.8, 0.5) - 0.2) < 1e-6);
    assert.equal(audioFade.fadeOutGain(0.8, 1), 0);
});

test('AudioFadeEnvelope 分离基础音量与淡入淡出包络', () => {
    let currentNow = 0;
    let tickCallback = null;
    const volumes = [];
    const clock = {
        now: () => currentNow,
        setInterval: (fn) => {
            tickCallback = fn;
            return 1;
        },
        clearInterval: () => {
            tickCallback = null;
        },
    };

    const env = new audioFade.AudioFadeEnvelope((v) => volumes.push(v), {
        enabled: true,
        durationMs: 400,
        baseVolume: 0.5,
        clock,
    });
    assert.equal(volumes.at(-1), 0);

    let done = false;
    env.startFadeIn(false, () => {
        done = true;
    });
    currentNow = 200;
    tickCallback();
    assert.ok(Math.abs(volumes.at(-1) - 0.5 * 0.25) < 1e-6);
    currentNow = 400;
    tickCallback();
    assert.equal(done, true);
    assert.equal(volumes.at(-1), 0.5);

    env.updateConfig(false, 500);
    assert.equal(env.multiplier, 1);
    assert.equal(volumes.at(-1), 0.5);
});

test('tagFilterHistory 去重、置顶、忽略空标签并限制上限', () => {
    let list = [];
    list = tagHistory.appendTagHistoryList(list, { id: '', title: '默认' });
    assert.equal(list.length, 0);

    for (let i = 1; i <= 15; i++) {
        list = tagHistory.appendTagHistoryList(list, { id: `id_${i}`, title: `标签${i}` });
    }
    assert.equal(list.length, tagHistory.MAX_RECOMMEND_TAG_HISTORY);
    assert.equal(list[0].id, 'id_15');

    list = tagHistory.appendTagHistoryList(list, { id: 'id_10', title: '标签10' });
    assert.equal(list.length, tagHistory.MAX_RECOMMEND_TAG_HISTORY);
    assert.equal(list[0].id, 'id_10');
});
