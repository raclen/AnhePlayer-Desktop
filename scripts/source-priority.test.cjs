const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const exportsObject = {};
runInNewContext(
    ts.transpileModule(
        readFileSync(resolve(__dirname, '../src/infra/pluginManager/common/mediaUtil.ts'), 'utf8'),
        {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        },
    ).outputText,
    { exports: exportsObject },
);
const { matchesPluginPlatform, canReuseMusicId } = exportsObject;

/** 复刻 TrackPlayer#getPreferredPlugin 的筛选不变式，用于锁定「同平台优先」不被回退。 */
function pickPreferred(candidates, preferredHash, platform) {
    const samePlatform = candidates.filter((c) => matchesPluginPlatform(c, platform));
    return samePlatform.find((c) => c.hash === preferredHash) ?? samePlatform[0];
}

test('平台匹配：显示名相同或洛雪源标识相同均视为同平台', () => {
    assert.equal(matchesPluginPlatform({ platform: 'QQ音乐' }, 'QQ音乐'), true);
    assert.equal(
        matchesPluginPlatform({ platform: 'QQ音乐自定义名', lxSourceKey: 'tx' }, 'tx'),
        true,
    );
    assert.equal(matchesPluginPlatform({ platform: 'QQ音乐', lxSourceKey: 'tx' }, '酷狗'), false);
    assert.equal(matchesPluginPlatform({ platform: '酷狗', lxSourceKey: 'kg' }, 'tx'), false);
});

test('平台匹配：标识缺失时不得靠 undefined 相等误判为同平台', () => {
    // 插件未填 lxSourceKey 且歌曲 platform 为空 —— 实战中出现在本地文件/自定义源条目上
    assert.equal(matchesPluginPlatform({ platform: '本地' }, ''), false);
    assert.equal(matchesPluginPlatform({ platform: '本地', lxSourceKey: undefined }, ''), false);
    // 双方都缺标识但显示名一致，仍应按显示名判为同平台
    assert.equal(matchesPluginPlatform({ platform: '本地' }, '本地'), true);
});

test('歌曲 ID 复用：双方都有源标识时以标识为准，显示名不作数', () => {
    const original = { platform: 'QQ音乐', lxSourceKey: 'tx' };
    const targetSameSource = { platform: 'QQ音乐(备用)', lxSourceKey: 'tx' };
    const targetSameName = { platform: 'QQ音乐', lxSourceKey: 'kg' };

    assert.equal(canReuseMusicId('QQ音乐', targetSameSource, original), true);
    // 显示名相同但源不同：不能复用 ID，否则会拿酷狗 ID 去查 QQ 音乐接口
    assert.equal(canReuseMusicId('QQ音乐', targetSameName, original), false);
});

test('歌曲 ID 复用：任一方缺源标识时回落到平台匹配', () => {
    assert.equal(canReuseMusicId('酷狗', { platform: '酷狗' }, { platform: 'QQ音乐' }), true);
    assert.equal(canReuseMusicId('酷狗', { platform: 'QQ音乐' }, { platform: 'QQ音乐' }), false);
    assert.equal(canReuseMusicId('酷狗', { platform: '酷狗' }), true);
});

test('首选插件：存在同平台入口时必须选中同平台，绝不落到跨平台', () => {
    const candidates = [
        { hash: 'kg-1', platform: '酷狗', lxSourceKey: 'kg' },
        { hash: 'tx-1', platform: 'QQ音乐', lxSourceKey: 'tx' },
        { hash: 'wy-1', platform: '网易云', lxSourceKey: 'wy' },
    ];

    // 首选插件在列表里 → 直接用首选
    assert.equal(pickPreferred(candidates, 'tx-1', 'QQ音乐').hash, 'tx-1');
    // 首选插件不是同平台的（例如用户手动切过音源）→ 仍须落到同平台的第一个
    assert.equal(pickPreferred(candidates, 'kg-1', 'QQ音乐').hash, 'tx-1');
    assert.equal(pickPreferred(candidates, 'tx-1', 'tx').hash, 'tx-1');
});

test('首选插件：只有跨平台入口时返回 undefined，由上层走搜索换源而不是硬用跨平台', () => {
    const candidates = [
        { hash: 'kg-1', platform: '酷狗', lxSourceKey: 'kg' },
        { hash: 'wy-1', platform: '网易云', lxSourceKey: 'wy' },
    ];
    assert.equal(pickPreferred(candidates, 'kg-1', 'QQ音乐'), undefined);
});
