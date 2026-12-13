import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import systemUtil from '@infra/systemUtil/renderer';
import Modal from '@renderer/mainWindow/components/ui/Modal';
import { Button } from '@renderer/mainWindow/components/ui/Button';
import './index.scss';

interface PluginDescriptionModalProps {
    close: () => void;
    plugin: IPlugin.IPluginDelegate;
}

/**
 * Markdown 渲染器按需创建。
 *
 * marked + dompurify 合计占主包一百多 KB，而这里只在用户打开「插件说明」时才会用到，
 * 因此改为动态导入：不打开说明弹窗的会话完全不会加载这两个库。
 * 渲染器在首次使用后缓存，重复打开不会重复初始化。
 */
let markdownRenderer: Promise<(text: string) => string> | null = null;

function loadMarkdownRenderer(): Promise<(text: string) => string> {
    if (!markdownRenderer) {
        markdownRenderer = Promise.all([import('marked'), import('dompurify')])
            .then(([markedModule, purifyModule]) => {
                // 局部 marked 实例，避免污染全局单例
                const localMarked = new markedModule.Marked();
                const renderer = new localMarked.Renderer();
                renderer.link = ({ href, text }) =>
                    `<a href="${href}" rel="noopener noreferrer">${text}</a>`;
                localMarked.setOptions({ renderer, breaks: true, gfm: true });
                const purify = purifyModule.default;
                return (text: string) => purify.sanitize(localMarked.parse(text) as string);
            })
            .catch((error: unknown) => {
                markdownRenderer = null;
                throw error;
            });
    }
    return markdownRenderer;
}

type RenderState = { ok: true; html: string } | { ok: false } | null;

/**
 * PluginDescriptionModal — 插件说明弹窗
 *
 * 使用 marked 解析 Markdown，DOMPurify 消毒 HTML，防止 XSS。
 * 两者均为按需加载，加载完成前不渲染正文。
 */
export default function PluginDescriptionModal({ close, plugin }: PluginDescriptionModalProps) {
    const { t } = useTranslation();
    const description = plugin.description;

    const [rendered, setRendered] = useState<RenderState>(null);

    useEffect(() => {
        if (!description) {
            setRendered({ ok: true, html: '' });
            return;
        }
        let cancelled = false;
        void loadMarkdownRenderer()
            .then((render) => {
                if (!cancelled) setRendered({ ok: true, html: render(description) });
            })
            .catch(() => {
                // 渲染库不可用时降级为纯文本，至少保证说明内容可读。
                if (!cancelled) setRendered({ ok: false });
            });
        return () => {
            cancelled = true;
        };
    }, [description]);

    /** 事件委托：拦截 markdown 内所有 <a> 点击，用系统浏览器打开 */
    const handleMarkdownClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        const anchor = (e.target as HTMLElement).closest('a');
        if (!anchor) return;
        e.preventDefault();
        const href = anchor.getAttribute('href');
        if (href) {
            systemUtil.openExternal(href);
        }
    }, []);

    const renderBody = () => {
        if (!description) {
            return <p className="plugin-modal__muted-text">{t('plugin.no_description')}</p>;
        }
        if (rendered === null) return null;
        if (!rendered.ok) {
            // React 文本节点自动转义，无需额外消毒。
            return <p className="plugin-modal__muted-text">{description}</p>;
        }
        return (
            <div
                className="plugin-modal__markdown"
                onClick={handleMarkdownClick}
                dangerouslySetInnerHTML={{ __html: rendered.html }}
            />
        );
    };

    return (
        <Modal
            open
            onClose={close}
            title={`${t('plugin.plugin_description')} · ${plugin.platform}`}
            size="lg"
            footer={
                <Button variant="secondary" onClick={close}>
                    {t('common.confirm')}
                </Button>
            }
        >
            {renderBody()}
        </Modal>
    );
}
