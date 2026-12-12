// ============================================================================
// appearance — 平台标签与外观降级开关（性能模式）
// ============================================================================
//
// 1. 平台标签：把宿主平台写到 <html data-platform="darwin|win32|linux">，
//    样式层据此做平台差异（窗口圆角、滚动条、自绘窗口按钮等）。
//    主窗口在渲染启动占位层前调用，辅助窗口在配置初始化前调用；
//    配置就绪后再次同步，确保最终使用宿主平台的标识。
//
// 2. 减少模糊：global.scss 里早已备好一条降级路径——把 `no-blur` 挂到 <html> 上，
//    `:root.no-blur` 会把全部 `--blur-*` token 归零，并用
//    `backdrop-filter: none !important` 移除所有合成层。但此前没有任何代码启用它
//    （PROJECT_RULES 1.3）。这里按「设置 → 定制 → 减少模糊」驱动，并跟随实时修改；
//    主窗口与歌词 / 迷你模式窗口共用同一份配置，因此两处 bootstrap 都要调用。

import type { IAppConfigReader } from '@appTypes/infra/appConfig';
import { hostPlatform } from '@infra/tauriBridge/bridges/data/pathUtils';

const NO_BLUR_CLASS = 'no-blur';

function applyReduceBlur(reduceBlur: boolean): void {
    document.documentElement.classList.toggle(NO_BLUR_CLASS, reduceBlur);
}

/** 写入 `<html data-platform>`，供样式层做平台差异 */
export function applyPlatformTag(): void {
    document.documentElement.dataset.platform = hostPlatform();
}

/** 平台标签 + 订阅「减少模糊」配置 */
export function setupAppearance(deps: { appConfig: IAppConfigReader }): void {
    const { appConfig } = deps;

    applyPlatformTag();
    applyReduceBlur(appConfig.getConfigByKey('customize.reduceBlur') === true);

    appConfig.onConfigUpdated((patch) => {
        if ('customize.reduceBlur' in patch) {
            applyReduceBlur(patch['customize.reduceBlur'] === true);
        }
    });
}
