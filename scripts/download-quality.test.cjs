// 非 UI 回归：只验证纯元数据选质模块，不访问网络、不读取真实曲目或下载文件。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { runInThisContext } = require('node:vm');
const ts = require('typescript');

const src = path.resolve(__dirname, '../src');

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

const { readDownloadQualityOptions, filterDownloadQualityOptions } = createLoader()(
    'infra/downloadManager/common/downloadQuality',
);

const song = (extra = {}) => ({
    id: 'fixture-song',
    platform: 'tx',
    title: '测试歌曲',
    artist: '测试歌手',
    ...extra,
});

test('洛雪 types/_types 与 meta.qualitys/_qualitys 按固定顺序合并去重', () => {
    const item = song({
        types: [
            { type: 'flac', size: '28.5MB' },
            { type: '128k', size: '3.2MB' },
            { type: '320k' },
            { type: '128k', size: '4.2MB' },
            { type: 'hires' },
        ],
        _types: {
            '320k': { size: '9.8 MB' },
            flac24bit: { size: '68.2MB' },
            '128k': { size: '99MB' },
            unknown: { size: '1MB' },
        },
        meta: {
            qualitys: [{ type: '128k' }, { type: '320k', size: '0' }],
            _qualitys: {
                flac: { size: '29MB' },
            },
        },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'low', size: '3.2MB' },
        { quality: 'standard', size: '9.8 MB' },
        { quality: 'high', size: '28.5MB' },
        { quality: 'super', size: '68.2MB' },
    ]);
});

test('仅 meta.qualitys/_qualitys 的洛雪 v2 曲目也能解析', () => {
    const item = song({
        meta: {
            qualitys: [
                { type: '320k', size: '8MB' },
                { type: '128k', size: '2MB' },
            ],
            _qualitys: {
                flac: { size: '25MB' },
            },
        },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'low', size: '2MB' },
        { quality: 'standard', size: '8MB' },
        { quality: 'high', size: '25MB' },
    ]);
});

test('曲目本体直接携带 qualitys/_qualitys 时解析并接受大小写', () => {
    const item = song({
        platform: 'wy',
        qualitys: [{ type: '320K', size: '8.5MB' }],
        _qualitys: { FLAC24BIT: { size: 68000000 } },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'standard', size: '8.5MB' },
        { quality: 'super', size: 68000000 },
    ]);
});

test('无详情的单 128k 视为占位并返回未知', () => {
    const placeholders = [
        song({ types: [{ type: '128k' }] }),
        song({ types: ['128k'], _types: { '128k': {} } }),
        song({ meta: { qualitys: [{ type: '128k' }], _qualitys: { '128k': {} } } }),
        song({ _types: { '128k': { size: '0' } } }),
        song({ _types: { '128k': { size: 'abc' } } }),
        song({ types: [{ type: '128k', hash: 0 }] }),
        song({ types: [{ type: '128k', hash: '0' }] }),
        song({ _types: { '128k': { hash: '0000' } } }),
        song({ _types: { '128k': { hash: '0x0' } } }),
        song({ _types: { '128k': { hash: -1 } } }),
        song({ _types: { '128k': { hash: '   ' } } }),
        song({ _types: { '128k': { hash: false } } }),
        song({ _types: { '128k': { hash: 'undefined' } } }),
        song({ _types: { '128k': { hash: Number.NaN } } }),
        song({ _types: { '128k': { hash: Number.POSITIVE_INFINITY } } }),
        song({ _types: { '128k': { hash: '-Infinity' } } }),
        song({ _types: { '128k': { hash: '1e999' } } }),
        song({ _types: { '128k': { hash: {} } } }),
    ];
    for (const item of placeholders) {
        assert.deepEqual(readDownloadQualityOptions(item), []);
    }
});

test('单明确其他档可显示，单 128k 带有效详情也可显示', () => {
    assert.deepEqual(readDownloadQualityOptions(song({ types: [{ type: '320k' }] })), [
        { quality: 'standard' },
    ]);
    assert.deepEqual(readDownloadQualityOptions(song({ _types: { flac: {} } })), [
        { quality: 'high' },
    ]);
    assert.deepEqual(
        readDownloadQualityOptions(song({ meta: { qualitys: [{ type: 'flac24bit' }] } })),
        [{ quality: 'super' }],
    );
    assert.deepEqual(
        readDownloadQualityOptions(song({ types: [{ type: '128k', size: '3.2MB', hash: 0 }] })),
        [{ quality: 'low', size: '3.2MB' }],
    );
    assert.deepEqual(readDownloadQualityOptions(song({ _types: { '128k': { hash: 'abc123' } } })), [
        { quality: 'low' },
    ]);
    assert.deepEqual(readDownloadQualityOptions(song({ _types: { '128k': { hash: 12345 } } })), [
        { quality: 'low' },
    ]);
});

test('空对象、非对象与无效元数据返回未知或忽略无效项', () => {
    assert.deepEqual(readDownloadQualityOptions(song()), []);
    assert.deepEqual(
        readDownloadQualityOptions(song({ types: '128k', _types: [], meta: null })),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({
                types: [null, 1, {}, { type: '192k' }, { type: '' }, { type: '320k' }],
                _types: { '': {}, '128k': null },
            }),
        ),
        [{ quality: 'standard' }],
    );
    assert.deepEqual(readDownloadQualityOptions(null), []);
});

test('只接受可信正数或有效人类尺寸文本', () => {
    const cases = [
        [123456, 123456],
        [' 123456 ', 123456],
        ['4.2Mb', '4.2Mb'],
        [' 10.5 MB ', '10.5 MB'],
        ['1.5GiB', '1.5GiB'],
        ['512B', '512B'],
        [0, undefined],
        [-5, undefined],
        [12.5, undefined],
        [Number.POSITIVE_INFINITY, undefined],
        [Number.NaN, undefined],
        [30 * 1024 * 1024 * 1024, undefined],
        ['999999999999999999999', undefined],
        ['0 MB', undefined],
        ['-1MB', undefined],
        ['abc', undefined],
        ['12abc', undefined],
        ['1.2.3MB', undefined],
        ['1e3MB', undefined],
        ['4.2M', undefined],
        ['21 GB', undefined],
        ['x'.repeat(40), undefined],
        [null, undefined],
        [true, undefined],
        [{}, undefined],
    ];
    for (const [input, expected] of cases) {
        const options = readDownloadQualityOptions(
            song({ types: [{ type: '320k', size: input }] }),
        );
        assert.deepEqual(
            options,
            expected === undefined
                ? [{ quality: 'standard' }]
                : [{ quality: 'standard', size: expected }],
            `大小输入：${String(input)}`,
        );
    }
});

test('QQ raw 搜索字段与 file 字段的正数大小解析为对应档位', () => {
    const searchRaw = song({
        platform: 'tx',
        raw: {
            size128: 4_200_000,
            size320: '10500000',
            sizeflac: 0,
            sizehires: 68_000_000,
        },
    });
    assert.deepEqual(readDownloadQualityOptions(searchRaw), [
        { quality: 'low', size: 4200000 },
        { quality: 'standard', size: 10500000 },
        { quality: 'super', size: 68000000 },
    ]);

    const detailRaw = song({
        platform: 'QQ音乐',
        raw: {
            file: {
                size_128mp3: 3200000,
                size_320mp3: 8500000,
                size_flac: 28000000,
                size_hires: 62000000,
            },
        },
    });
    assert.deepEqual(readDownloadQualityOptions(detailRaw), [
        { quality: 'low', size: 3200000 },
        { quality: 'standard', size: 8500000 },
        { quality: 'high', size: 28000000 },
        { quality: 'super', size: 62000000 },
    ]);
});

test('QQ raw 单明确高档可显示，全无效或全零返回未知', () => {
    assert.deepEqual(
        readDownloadQualityOptions(song({ platform: 'tx', raw: { file: { size_flac: 120 } } })),
        [{ quality: 'high', size: 120 }],
    );
    assert.deepEqual(
        readDownloadQualityOptions(song({ platform: 'tx', raw: { sizehires: '68MB' } })),
        [{ quality: 'super', size: '68MB' }],
    );
    assert.deepEqual(readDownloadQualityOptions(song({ platform: 'tx', raw: { size128: 120 } })), [
        { quality: 'low', size: 120 },
    ]);
    assert.deepEqual(
        readDownloadQualityOptions(
            song({
                platform: 'tx',
                raw: { size128: 0, size320: -1, sizeflac: 'bad', sizehires: null },
            }),
        ),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(song({ platform: 'tx', raw: { size128: '0' } })),
        [],
    );
});

test('QQ 曲目本体字段和 file 字段也可解析', () => {
    const item = song({
        platform: 'tx',
        size320: 8500000,
        file: { size_flac: 28000000 },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'standard', size: 8500000 },
        { quality: 'high', size: 28000000 },
    ]);
});

test('QQ raw 大小与洛雪元数据重复档位合并', () => {
    const item = song({
        platform: 'tx',
        types: [{ type: '128k' }, { type: '320k' }],
        raw: { size128: 4200000, size320: 10500000, size_flac: 28000000 },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'low', size: 4200000 },
        { quality: 'standard', size: 10500000 },
        { quality: 'high', size: 28000000 },
    ]);
});

test('酷我 MINFO 解析四档并保留有效大小文本', () => {
    const item = song({
        platform: 'kw',
        raw: {
            MINFO: 'bitrate:128,size:4.2Mb;bitrate:320,size:10.5Mb;bitrate:2000,size:28Mb;bitrate:4000,size:68Mb',
        },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'low', size: '4.2Mb' },
        { quality: 'standard', size: '10.5Mb' },
        { quality: 'high', size: '28Mb' },
        { quality: 'super', size: '68Mb' },
    ]);
});

test('酷我 N_MINFO/minfo 变体、Hi-Res 码率和非法片段', () => {
    assert.deepEqual(
        readDownloadQualityOptions(
            song({
                platform: '酷我音乐',
                raw: {
                    N_MINFO:
                        'format:mp3,bitrate:320,size:10.5 MB;bitrate:20900,size:70MB;bitrate:999,size:1MB;bad',
                },
            }),
        ),
        [
            { quality: 'standard', size: '10.5 MB' },
            { quality: 'super', size: '70MB' },
        ],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'kw', minfo: 'bitrate:128,size:2Mb;bitrate:22000,size:55Mb' }),
        ),
        [
            { quality: 'low', size: '2Mb' },
            { quality: 'super', size: '55Mb' },
        ],
    );
});

test('酷我单 128k 无大小为占位，单明确其他档或带大小 128k 可显示', () => {
    assert.deepEqual(
        readDownloadQualityOptions(song({ platform: 'kw', raw: { MINFO: 'bitrate:128' } })),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'kw', raw: { MINFO: 'bitrate:128,size:0Mb' } }),
        ),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'kw', raw: { MINFO: 'bitrate:128,size:4.2Mb' } }),
        ),
        [{ quality: 'low', size: '4.2Mb' }],
    );
    assert.deepEqual(
        readDownloadQualityOptions(song({ platform: 'kw', raw: { MINFO: 'bitrate:2000' } })),
        [{ quality: 'high' }],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'kw', raw: { MINFO: 'bitrate:320,size:abc' } }),
        ),
        [{ quality: 'standard' }],
    );
});

test('酷我重复码率与非法大小合并', () => {
    const item = song({
        platform: 'kw',
        raw: {
            MINFO: 'bitrate:320,size:bad;bitrate:320,size:10.5Mb;bitrate:128,size:4.2Mb;bitrate:128,size:9Mb',
        },
    });
    assert.deepEqual(readDownloadQualityOptions(item), [
        { quality: 'low', size: '4.2Mb' },
        { quality: 'standard', size: '10.5Mb' },
    ]);
});

test('非 QQ/酷我的 raw 字段不参与档位解析', () => {
    const wy = song({
        platform: 'wy',
        raw: {
            size128: 4200000,
            size320: 10500000,
            sizeflac: 28000000,
            sizehires: 68000000,
            MINFO: 'bitrate:128,size:4.2Mb;bitrate:320,size:10.5Mb',
            file: { size_128mp3: 4200000, size_flac: 28000000 },
            types: [{ type: '320k', size: '10MB' }],
            _types: { '320k': { size: '10MB' } },
        },
    });
    assert.deepEqual(readDownloadQualityOptions(wy), []);
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'tx', raw: { MINFO: 'bitrate:320,size:10.5Mb' } }),
        ),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'kw', raw: { size128: 4200000, file: { size_flac: 28000000 } } }),
        ),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: 'wy', size128: 4200000, MINFO: 'bitrate:320,size:10.5Mb' }),
        ),
        [],
    );
});

test('平台展示名被改写时仍按平台专属标识识别 raw', () => {
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: '自定义音源', strMediaMid: 'filemid', raw: { size320: 10500000 } }),
        ),
        [{ quality: 'standard', size: 10500000 }],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({ platform: '自定义音源', rid: '123', raw: { MINFO: 'bitrate:320,size:10.5Mb' } }),
        ),
        [{ quality: 'standard', size: '10.5Mb' }],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({
                platform: '自定义音源',
                rid: 0,
                raw: { MINFO: 'bitrate:320,size:10.5Mb' },
            }),
        ),
        [],
    );
    assert.deepEqual(
        readDownloadQualityOptions(
            song({
                platform: '自定义音源',
                rid: '123',
                strMediaMid: 'filemid',
                raw: { MINFO: 'bitrate:320,size:10.5Mb', size320: 10500000 },
            }),
        ),
        [],
    );
});

test('未知平台不按前缀或包含猜平台，已知非 QQ/酷我平台不被标识或 raw 覆盖', () => {
    for (const platform of ['kwcustom', 'kw-music', 'txp', 'myqq', 'qqfan', '酷我风格']) {
        assert.deepEqual(
            readDownloadQualityOptions(
                song({
                    platform,
                    raw: {
                        size128: 4200000,
                        size320: 10500000,
                        MINFO: 'bitrate:320,size:10.5Mb',
                    },
                }),
            ),
            [],
            `未知平台不应仅凭名称相似解析：${platform}`,
        );
    }
    for (const platform of ['kg', 'wy', 'mg', 'qs', '酷狗音乐', '网易云音乐']) {
        assert.deepEqual(
            readDownloadQualityOptions(
                song({
                    platform,
                    rid: '12345',
                    MUSICRID: 'MUSIC_12345',
                    DC_TARGETID: 12345,
                    strMediaMid: 'filemid',
                    media_mid: 'filemid',
                    raw: {
                        size128: 4200000,
                        size320: 10500000,
                        sizeflac: 28000000,
                        sizehires: 68000000,
                        MINFO: 'bitrate:128,size:4.2Mb;bitrate:320,size:10.5Mb;bitrate:2000,size:28Mb',
                        file: { size_128mp3: 4200000, size_flac: 28000000 },
                    },
                }),
            ),
            [],
            `已知其他平台应忽略 raw：${platform}`,
        );
    }
    assert.deepEqual(
        readDownloadQualityOptions(
            song({
                platform: 'kg',
                types: [{ type: '320k', size: '8MB' }],
                raw: { MINFO: 'bitrate:128,size:4.2Mb' },
            }),
        ),
        [{ quality: 'standard', size: '8MB' }],
    );
});

test('filterDownloadQualityOptions 严格按洛雪声明取交集', () => {
    const options = [
        { quality: 'low', size: 4200000 },
        { quality: 'standard', size: '10.5Mb' },
        { quality: 'high', size: '28Mb' },
        { quality: 'super', size: '68Mb' },
    ];
    const snapshot = JSON.stringify(options);
    assert.deepEqual(filterDownloadQualityOptions(options), options);
    assert.deepEqual(filterDownloadQualityOptions(options, undefined), options);
    assert.deepEqual(filterDownloadQualityOptions(options, ['128k', '320k']), [
        options[0],
        options[1],
    ]);
    assert.deepEqual(filterDownloadQualityOptions(options, ['flac24bit', 'unknown']), [options[3]]);
    assert.deepEqual(filterDownloadQualityOptions(options, [' 320K ']), [options[1]]);
    assert.deepEqual(filterDownloadQualityOptions(options, ['flac']), [options[2]]);
    assert.deepEqual(filterDownloadQualityOptions(options, []), []);
    assert.deepEqual(filterDownloadQualityOptions(options, ['unknown']), []);
    assert.deepEqual(filterDownloadQualityOptions([{ quality: 'high' }], ['128k', '320k']), []);
    assert.deepEqual(filterDownloadQualityOptions(options, [null, '', '  ', 'flac']), [options[2]]);
    assert.equal(JSON.stringify(options), snapshot);
});

test('读取结果与脚本声明零交集时返回空数组', () => {
    const item = song({ platform: 'tx', types: [{ type: '320k', size: '8.5MB' }] });
    const options = readDownloadQualityOptions(item);
    assert.deepEqual(options, [{ quality: 'standard', size: '8.5MB' }]);
    assert.deepEqual(filterDownloadQualityOptions(options, ['128k', 'flac', 'flac24bit']), []);
    assert.deepEqual(filterDownloadQualityOptions(options, []), []);
});
