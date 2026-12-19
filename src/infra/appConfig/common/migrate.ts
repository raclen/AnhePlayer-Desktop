/**
 * appConfig — 一次性偏好升级
 *
 * QQ 音乐 / 汽水音乐入口默认隐藏。老用户的 hiddenNavItems 数组已经存在时，
 * 仅靠默认值不会补上新入口，因此用独立标记做一次性合并：
 * - 只补 QQ / 汽水，不覆盖用户对网易云、电台的既有选择；
 * - 标记写入后不再执行，用户后续手动显示入口不会被再次隐藏。
 *
 * 汽水账号专区重新开放后，早期已完成 hiddenNavDefaultsApplied 升级的老用户
 * 仍需要一次「汽水入口默认隐藏」的合并，因此另设 hiddenQishuiNavApplied 标记。
 */
import type { HiddenNavItem, IAppConfig } from '@appTypes/infra/appConfig';

export const DEFAULT_HIDDEN_NAV_ITEMS: HiddenNavItem[] = ['qq-music', 'qishui-music'];

export interface HiddenNavMigrationResult {
    config: IAppConfig;
    changed: boolean;
}

export function migrateHiddenNavItems(config: IAppConfig): HiddenNavMigrationResult {
    let nextConfig = config;
    let changed = false;

    if (config['customize.hiddenNavDefaultsApplied'] !== true) {
        const current = Array.isArray(config['customize.hiddenNavItems'])
            ? config['customize.hiddenNavItems']
            : [];
        nextConfig = {
            ...nextConfig,
            'customize.hiddenNavItems': Array.from(
                new Set([...current, ...DEFAULT_HIDDEN_NAV_ITEMS]),
            ),
            'customize.hiddenNavDefaultsApplied': true,
        };
        changed = true;
    }

    if (config['customize.hiddenQishuiNavApplied'] !== true) {
        const current = Array.isArray(nextConfig['customize.hiddenNavItems'])
            ? nextConfig['customize.hiddenNavItems']
            : [];
        nextConfig = {
            ...nextConfig,
            'customize.hiddenNavItems': Array.from(new Set([...current, 'qishui-music'])),
            'customize.hiddenQishuiNavApplied': true,
        };
        changed = true;
    }

    return { config: nextConfig, changed };
}
