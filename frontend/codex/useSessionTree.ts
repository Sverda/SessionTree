import { useCallback, useEffect, useRef, useState } from 'react';
import { AppBridge, dataLoadError } from '../../plugins/session-tree/src/ui/codex/transport.mjs';
import { canonicalUiLocale } from '../../plugins/session-tree/src/ui/codex/i18n.mjs';
import { panelProgress } from '../../plugins/session-tree/src/ui/codex/conversation-view.mjs';
import { panelNodeUrl } from '../../plugins/session-tree/src/ui/codex/panel-model.mjs';
import type { Bridge, DesktopRequest, HostContext, LoadOptions, Panel, SessionNode } from './types';

const idleMs = 12_000;
const batchMs = 120;
const idle = { key: '', detail: '' };
const loadingStatus = { key: 'loading', detail: '' };

interface Controller {
  desktop: DesktopRequest;
  load(options?: LoadOptions): Promise<void>;
  select(id?: string): void;
  open(node: SessionNode): Promise<void>;
}

export function useSessionTree() {
  const [snapshot, setSnapshot] = useState<{ panel: Panel; count: number; pending: number }>();
  const [visible, setVisible] = useState(() => !document.hidden);
  const [loading, setLoading] = useState(false);
  const [transitioning, setTransitioning] = useState(true);
  const [familyEpoch, setFamilyEpoch] = useState(0);
  const [locale, setLocale] = useState(() => canonicalUiLocale(window.openai?.locale || navigator.language) || 'en');
  const [theme, setTheme] = useState<string>();
  const [status, setStatus] = useState(loadingStatus);
  const [navigation, setNavigation] = useState(idle);
  const controller = useRef<Controller | null>(null);

  useEffect(() => {
    const bridge = new AppBridge(window, { displayModes: ['fullscreen'] }) as unknown as Bridge;
    let lastPanel: Panel | null = null, selected: string | undefined, clientLocale: string | undefined;
    let epoch = 0, stopped = false, busy = false, navigating = false, inView = true, delay = idleMs;
    let timer: number | undefined, queued: LoadOptions | undefined;
    let needsOpenCheck = true, lastCheckedAt = 0, contextDirty = false;

    function applyContext(context: HostContext = {}) {
      if (context.theme === 'light' || context.theme === 'dark') setTheme(context.theme);
      clientLocale = canonicalUiLocale(context.locale) || clientLocale;
      setLocale(canonicalUiLocale(clientLocale || window.openai?.locale || bridge.locale || navigator.language) || 'en');
    }
    const isVisible = () => !document.hidden && inView;
    function schedule() {
      window.clearTimeout(timer);
      if (!stopped && !bridge.closed && isVisible()) {
        timer = window.setTimeout(() => void load({ background: true }), delay);
      }
    }
    async function load({ refresh = false, background = false, context = false, opening = false }: LoadOptions = {}) {
      if (stopped || bridge.closed) return;
      if (context) {
        epoch++;
        navigating = false; setNavigation(idle); setTransitioning(true);
      }
      if (!isVisible()) {
        needsOpenCheck = true;
        contextDirty ||= context;
        return;
      }
      context ||= contextDirty;
      if (busy) {
        if (opening || context || refresh) {
          queued = { refresh: refresh || queued?.refresh, context: context || queued?.context, opening: true };
        }
        return;
      }
      opening ||= needsOpenCheck;
      window.clearTimeout(timer);
      const ticket = epoch, previous = lastPanel;
      busy = true; setLoading(true);
      if (context || !previous || !background) setStatus(loadingStatus);
      if (refresh && !navigating) setNavigation(idle);
      try {
        const next = await bridge.loadPanel({ refresh, currentThreadId: selected, check: context || opening });
        if (stopped || ticket !== epoch) return;
        lastCheckedAt = Date.now(); needsOpenCheck = false; contextDirty = false;
        applyContext();
        setTransitioning(false); setStatus(idle);
        if (next === previous) {
          delay = Math.min(30_000, Math.max(idleMs, delay * 1.5));
          return;
        }
        if (previous?.nativeId !== next.nativeId || previous?.index.rootId !== next.index.rootId ||
          previous?.group?.roots.join() !== next.group?.roots.join()) setFamilyEpoch(value => value + 1);
        const progress = panelProgress(next);
        lastPanel = next;
        setSnapshot({ panel: next, ...progress });
        delay = progress.pending ? batchMs : idleMs;
      } catch (error) {
        if (!stopped && ticket === epoch) {
          setStatus({ key: 'error', detail: dataLoadError(error as Error) });
          delay = Math.min(60_000, Math.max(idleMs, delay * 2));
        }
      } finally {
        if (!stopped) {
          busy = false; setLoading(false);
          if (queued) { const next = queued; queued = undefined; void load(next); }
          else schedule();
        }
      }
    }
    controller.current = {
      async desktop(operation, args) {
        const result = await bridge.desktop(operation, args);
        // The next refresh must return to the picker if its selected conversation was deleted.
        if (operation === 'delete' && selected === args.target_id) selected = undefined;
        return result;
      },
      load,
      select(id) { selected = id; void load({ context: true }); },
      async open(node) {
        const url = panelNodeUrl(node);
        if (!url || stopped || navigating) return;
        navigating = true; const ticket = epoch;
        setNavigation(loadingStatus);
        try {
          await bridge.openThread(url);
          if (ticket === epoch) setNavigation(idle);
        } catch (error) {
          if (ticket === epoch) setNavigation({ key: 'openError', detail: (error as Error).message });
        } finally {
          if (ticket === epoch) navigating = false;
        }
      },
    };
    const offContext = bridge.on('ui/notifications/host-context-changed', context => {
      applyContext(context);
      const cosmetic = ['theme', 'styles', 'locale', 'timeZone', 'containerDimensions', 'displayMode', 'safeAreaInsets'];
      if (Object.keys(context || {}).length && Object.keys(context).every(key => cosmetic.includes(key))) return;
      selected = undefined; void load({ context: true });
    });
    const onVisibility = () => {
      setVisible(isVisible());
      window.clearTimeout(timer);
      if (isVisible()) void load({ opening: true, background: true });
      else needsOpenCheck = true;
    };
    const onFocus = () => { if (isVisible() && !busy && Date.now() - lastCheckedAt >= 5000) void load({ background: true }); };
    const onGlobals = (event: Event) => {
      const next = (event as CustomEvent<{ globals?: { locale?: string } }>).detail?.globals?.locale;
      if (next) applyContext({ locale: next });
    };
    const visibility = new IntersectionObserver(entries => {
      const previous = inView;
      inView = entries.some(entry => entry.isIntersecting);
      if (inView !== previous) onVisibility();
    });
    visibility.observe(document.documentElement);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('openai:set_globals', onGlobals);
    const stop = () => {
      stopped = true; epoch++; window.clearTimeout(timer);
      visibility.disconnect(); offContext(); bridge.close(); controller.current = null;
    };
    window.addEventListener('pagehide', stop, { once: true });
    void bridge.initialize().then(context => {
      if (!stopped) { applyContext(context.hostContext); void load(); }
    }).catch(error => { if (!stopped) setStatus({ key: 'error', detail: error.message }); });
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('openai:set_globals', onGlobals);
      window.removeEventListener('pagehide', stop);
    };
  }, []);

  return {
    ...snapshot, loading, transitioning, visible, familyEpoch, locale, theme, status, navigation,
    desktop: useCallback<DesktopRequest>((operation, args) => controller.current?.desktop(operation, args) ?? Promise.reject(new Error('closed')), []),
    refresh: useCallback(() => void controller.current?.load({ refresh: true }), []),
    select: useCallback((id?: string) => controller.current?.select(id), []),
    open: useCallback((node: SessionNode) => void controller.current?.open(node), []),
  };
}
