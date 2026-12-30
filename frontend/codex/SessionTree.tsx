import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { Archive, ArchiveX, ChevronDown, ChevronRight, LoaderCircle, LocateFixed, MessageCircle, Minus, Plus, RefreshCw, Scan, Search, X } from 'lucide-react';
import { selectTree } from '../../plugins/session-tree/src/core/tree.mjs';
import { horizontalTree, horizontalEdgePath } from '../../plugins/session-tree/src/core/layout.mjs';
import { panelChoices, panelNodeUrl } from '../../plugins/session-tree/src/ui/codex/panel-model.mjs';
import { messagePreviewLines, panelProgress, withoutArchived } from '../../plugins/session-tree/src/ui/codex/conversation-view.mjs';
import { createI18n } from '../../plugins/session-tree/src/ui/codex/i18n.mjs';
import icon from '../../plugins/session-tree/assets/session-tree.svg?raw';
import { GroupButton, ThreadActions, ThreadButtons, useThreadMenu } from './ThreadActions';
import { useSessionTree } from './useSessionTree';
import type { Geometry, Panel, PositionedNode, SessionNode, View } from './types';

type UI = ReturnType<typeof createI18n>;
const clamp = (scale: number) => Math.max(.2, Math.min(2, scale));
const sidebar = window.matchMedia('(max-width: 720px)');
function watchSidebar(change: () => void) {
  sidebar.addEventListener('change', change);
  return () => sidebar.removeEventListener('change', change);
}
const isSidebar = () => sidebar.matches;

const archiveKey = 'session-tree.hideArchived';
function useArchiveFilter() {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(archiveKey) === 'true'; }
    catch { return false; }
  });
  return [hidden, () => {
    setHidden(!hidden);
    try { localStorage.setItem(archiveKey, String(!hidden)); }
    catch { /* Storage can be disabled in an embedded panel. */ }
  }] as const;
}

function PreviewSkeleton() {
  return <span className="node-meta skeleton-lines" aria-hidden="true"><i/><i/></span>;
}

function TreeSkeleton() {
  return <div className="skeleton-tree" aria-hidden="true">
    {[0, 1, 2, 1].map((depth, i) => <div key={i} className="skeleton-card" style={{ '--depth': depth } as CSSProperties}>
      <i/><PreviewSkeleton/>
    </div>)}
  </div>;
}

function Heading({ node, active, mode, ui }: { node: SessionNode; active?: boolean; mode: Panel['mode']; ui: UI }) {
  return <span className="node-heading">
    {node.previewPending && <LoaderCircle className="spin preview-spinner" size={13} aria-label={ui.t('loading')}/>}
    <span className="node-title" dir="auto">{node.missing ? ui.t('none') : node.title}</span>
    {(active || node.archived) && <span className="node-badges">
      {active && <span className="current-badge">{ui.t(mode === 'current' ? 'current' : 'selected')}</span>}
      {node.archived && <span className="archive-badge">{ui.t('archived')}</span>}
    </span>}
  </span>;
}
function Previews({ node, ui }: { node: SessionNode; ui: UI }) {
  if (node.summary) return <span className="node-meta summary" dir="auto" title={node.summary}>{node.summary}</span>;
  if (node.previewPending && !node.latestMessages?.user && !node.latestMessages?.assistant && !node.latestMessage) {
    return <PreviewSkeleton/>;
  }
  const lines = messagePreviewLines(node, ui.t);
  return <span className="node-meta" title={lines.join('\n')}>
    {lines.map((line: string, index: number) => <span className="message-line" key={index}>{line}</span>)}
  </span>;
}
const Card = memo(function Card({ item, active, ancestor, compact, mode, ui, open, toggle }: {
  item: PositionedNode; active: boolean; ancestor: boolean; compact: boolean; mode: Panel['mode']; ui: UI;
  open(node: SessionNode): void; toggle(id: string): void;
}) {
  const { node, depth, hasChildren, folded } = item;
  const contextMenu = useThreadMenu(node);
  const title = node.missing ? ui.t('none') : node.title;
  const preview = node.previewPending ? ui.t('loading') : node.summary || messagePreviewLines(node, ui.t).join('\n');
  const Toggle = compact ? (folded ? ChevronRight : ChevronDown) : (folded ? Plus : Minus);
  const position: CSSProperties = compact ? { '--depth': Math.min(depth, 8) } as CSSProperties :
    { left: item.x, top: item.y, width: item.width, height: item.height };
  const className = 'node' + (active ? ' current' : ancestor ? ' ancestor' : '') +
    (node.contextOnly ? ' context' : '') + (node.archived ? ' archived' : '');
  return <div className="graph-card" role="treeitem" aria-busy={node.previewPending} aria-level={depth + 1}
    aria-expanded={hasChildren ? !folded : undefined}
    style={position} onContextMenu={contextMenu}>
    <button type="button" className={className} disabled={!panelNodeUrl(node)} aria-current={active ? 'page' : undefined}
      title={title + '\n' + preview} onClick={() => open(node)}>
      {compact && !hasChildren && <MessageCircle className="leaf" aria-hidden="true" size={15}/>}
      <span className="node-text"><Heading node={node} active={active} mode={mode} ui={ui}/><Previews node={node} ui={ui}/></span>
    </button>
    <ThreadButtons node={node}/>
    {hasChildren && <button type="button" className="collapse" data-node-id={node.id}
      aria-label={ui.t(folded ? 'expand' : 'collapse') + ' ' + title} onClick={() => toggle(node.id)}>
      <Toggle aria-hidden="true" size={compact ? 16 : 13}/>
    </button>}
  </div>;
});

const Graph = memo(function Graph({ geometry, ancestors, panel, ui, query, centerRequest, toolbar, onLocate, open, toggle }: {
  geometry: Geometry; ancestors: ReadonlySet<string>; panel: Panel; ui: UI; query: string; centerRequest: number;
  toolbar: ReactNode; onLocate?: () => void;
  open(node: SessionNode): void; toggle(id: string): void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const compact = useSyncExternalStore(watchSidebar, isSidebar);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const currentView = useRef(view); currentView.current = view;
  const geometryRef = useRef(geometry); geometryRef.current = geometry;
  const currentId = useRef(panel.index.currentId); currentId.current = panel.index.currentId;
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; startX: number; startY: number } | null>(null);
  const centered = useRef(false), lastRequest = useRef(centerRequest), lastQuery = useRef(query);
  function center(item: PositionedNode | undefined, scale = currentView.current.scale) {
    const el = viewport.current;
    if (!el || !item || !el.clientWidth || !el.clientHeight) return;
    scale = clamp(scale);
    setView({ scale, x: el.clientWidth / 2 - (item.x + item.width / 2) * scale, y: el.clientHeight / 2 - (item.y + item.height / 2) * scale });
    centered.current = true;
  }
  function locate() {
    const el = viewport.current, graph = geometryRef.current;
    if (el) center(graph.nodes.find(item => item.node.id === currentId.current) || graph.nodes[0], Math.min(1, (el.clientWidth - 36) / 248));
  }
  function fit(graph = geometryRef.current) {
    const el = viewport.current;
    if (!el?.clientWidth || !el.clientHeight || !graph.nodes.length) return;
    const scale = Math.max(.2, Math.min(1.2, (el.clientWidth - 16) / graph.width, (el.clientHeight - 16) / graph.height));
    setView({ scale, x: (el.clientWidth - graph.width * scale) / 2, y: (el.clientHeight - graph.height * scale) / 2 });
    centered.current = true;
  }
  function initialView() {
    const el = viewport.current, graph = geometryRef.current;
    if (!el || !el.clientHeight || !el.clientWidth) return;
    // Keep the current chat readable even when its entire family would be tiny.
    if (panel.group || (el.clientWidth >= 920 && Math.min(el.clientWidth / graph.width, el.clientHeight / graph.height) >= .7)) fit(graph);
    else locate();
  }
  function zoom(factor: number, x?: number, y?: number) {
    const el = viewport.current;
    if (!el) return;
    const old = currentView.current, scale = clamp(old.scale * factor), ratio = scale / old.scale;
    x ??= el.clientWidth / 2; y ??= el.clientHeight / 2;
    setView({ scale, x: x - (x - old.x) * ratio, y: y - (y - old.y) * ratio });
  }
  useLayoutEffect(() => {
    if (compact) {
      centered.current = false;
      lastRequest.current = centerRequest;
      lastQuery.current = query;
      return;
    }
    if (query.trim() && (!centered.current || query !== lastQuery.current)) {
      center(geometry.nodes.find(item => !item.node.contextOnly), Math.min(1, currentView.current.scale));
    } else if (!centered.current || centerRequest !== lastRequest.current) {
      if (!centered.current) initialView();
      else locate();
      if (!query.trim() || geometry.nodes.some(item => item.node.id === panel.index.currentId)) lastRequest.current = centerRequest;
    }
    lastQuery.current = query;
  }, [geometry, centerRequest, query, compact]);
  useLayoutEffect(() => {
    if (!compact || !viewport.current) return;
    const target = query.trim() ? '.node:not(.context)' : '.node.current';
    viewport.current.querySelector(target)?.scrollIntoView({ block: 'nearest' });
  }, [compact, panel.index.currentId, centerRequest, query]);
  useEffect(() => {
    const el = viewport.current;
    if (!el || compact) return;
    let size: { width: number; height: number } | undefined;
    const resize = new ResizeObserver(() => {
      const next = { width: el.clientWidth, height: el.clientHeight };
      if (!next.width || !next.height) return;
      if (!centered.current && geometryRef.current.nodes.length) initialView();
      else if (size) {
        const previous = size;
        setView(old => ({ ...old, x: old.x + (next.width - previous.width) / 2, y: old.y + (next.height - previous.height) / 2 }));
      }
      size = next;
    });
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) { const rect = el.getBoundingClientRect(); zoom(Math.exp(-event.deltaY * .006), event.clientX - rect.left, event.clientY - rect.top); }
      else setView(old => ({ ...old, x: old.x - event.deltaX, y: old.y - event.deltaY }));
    };
    resize.observe(el); el.addEventListener('wheel', wheel, { passive: false });
    return () => { resize.disconnect(); el.removeEventListener('wheel', wheel); };
  }, [compact]);
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: view.x, startY: view.y };
    event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (start?.id === event.pointerId) setView(old => ({ ...old, x: start.startX + event.clientX - start.x, y: start.startY + event.clientY - start.y }));
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (['+', '=', '-', '0', 'Home', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) event.preventDefault();
    if (event.key === '+' || event.key === '=') zoom(1.2);
    if (event.key === '-') zoom(1 / 1.2);
    if (event.key === '0') fit();
    if (event.key === 'Home') onLocate?.();
    if (event.key.startsWith('Arrow')) setView(old => ({ ...old, x: old.x + (event.key === 'ArrowLeft' ? 40 : event.key === 'ArrowRight' ? -40 : 0), y: old.y + (event.key === 'ArrowUp' ? 40 : event.key === 'ArrowDown' ? -40 : 0) }));
  }
  return <>
    <div className="graph-toolbar"><GroupButton panel={panel}/>{toolbar}{!compact && <div className="graph-actions">
      <button id="zoom-out" title={ui.t('zoom') + ' −'} aria-label={ui.t('zoom') + ' −'} onClick={() => zoom(1 / 1.2)}><Minus size={17}/></button>
      <span id="zoom-value" dir="ltr">{ui.percent(view.scale)}</span>
      <button id="zoom-in" title={ui.t('zoom') + ' +'} aria-label={ui.t('zoom') + ' +'} onClick={() => zoom(1.2)}><Plus size={17}/></button>
      <button id="fit" title={ui.t('fit')} aria-label={ui.t('fit')} onClick={() => fit()}><Scan size={17}/></button>
      <button id="locate" title={ui.t('locate')} aria-label={ui.t('locate')} disabled={!onLocate} onClick={onLocate}><LocateFixed size={17}/></button>
    </div>}</div>
    <div ref={viewport} id="viewport" tabIndex={0} aria-label={ui.t('title')} hidden={!geometry.nodes.length}
      className={'viewport' + (compact ? ' sidebar' : dragging ? ' dragging' : '')}
      onPointerDown={compact ? undefined : pointerDown} onPointerMove={compact ? undefined : pointerMove}
      onPointerUp={() => { drag.current = null; setDragging(false); }} onPointerCancel={() => { drag.current = null; setDragging(false); }} onKeyDown={compact ? undefined : keyboard}>
      <div id="world" className="world" style={compact ? undefined : { width: geometry.width, height: geometry.height, transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')' }}>
        {!compact && <svg id="edges" className="edges" width={geometry.width} height={geometry.height} aria-hidden="true">
          <defs>{[['arrow', 'var(--edge)'], ['arrow-active', 'var(--accent)']].map(([id, color]) =>
            <marker key={id} id={id} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M 2 1.5 L 6 4 L 2 6.5" fill="none" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/>
            </marker>)}</defs>
          {geometry.edges.map(edge => {
            const active = ancestors.has(edge.from) && ancestors.has(edge.to);
            return <path key={edge.from + ':' + edge.to} className={'edge' + (active ? ' active' : '')} d={horizontalEdgePath(edge)} markerEnd={'url(#' + (active ? 'arrow-active' : 'arrow') + ')'}/>;
          })}
        </svg>}
        <div id="tree" role="tree" aria-label={ui.t('title')}>
          {geometry.nodes.map(item => <Card key={item.node.id} item={item} compact={compact} active={item.node.id === panel.index.currentId} ancestor={ancestors.has(item.node.id)} mode={panel.mode} ui={ui} open={open} toggle={toggle}/>)}
        </div>
      </div>
    </div>
  </>;
});

export function SessionTreeApp() {
  const state = useSessionTree(), ui = useMemo(() => createI18n(state.locale), [state.locale]);
  const [hideArchived, toggleArchived] = useArchiveFilter();
  const [query, setQuery] = useState(''), deferredQuery = useDeferredValue(query);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 6500);
    return () => clearTimeout(timer);
  }, [notice]);
  const [centerRequest, setCenterRequest] = useState(0);
  const { panel } = state;
  // Only the display and its counts are filtered. Actions and preview polling use the full family.
  const filtered = useMemo(() => {
    if (!panel || !hideArchived) return;
    const index = withoutArchived(panel.index);
    if (index !== panel.index) return { index, ...panelProgress({ mode: panel.mode, index }) };
  }, [panel, hideArchived]);
  const index = filtered?.index ?? panel?.index;
  const { count = 0, pending = 0 } = filtered ?? state;
  const empty = ui.t(!count && state.count ? 'archivesHidden' : 'none');
  const tree = useMemo(() => index && panel?.mode !== 'choose'
    ? selectTree(index, { query: deferredQuery, archived: true }) : null, [index, panel?.mode, deferredQuery]);
  const geometry = useMemo(() => tree && horizontalTree(tree, { collapsed, query: deferredQuery, height: 141 }) as Geometry,
    [tree, deferredQuery, collapsed]);
  useEffect(() => { setCollapsed(new Set()); setQuery(''); }, [state.familyEpoch]);
  useEffect(() => {
    document.documentElement.lang = ui.lang; document.documentElement.dir = ui.dir; document.title = ui.t('title');
  }, [ui]);
  useEffect(() => { if (state.theme) document.documentElement.dataset.theme = state.theme; }, [state.theme]);
  const toggle = useCallback((id: string) => setCollapsed(previous => { const next = new Set(previous); next.has(id) ? next.delete(id) : next.add(id); return next; }), []);
  const locate = useCallback(() => {
    if (!tree) return;
    setCollapsed(previous => new Set([...previous].filter(id => !tree.currentPath.has(id))));
    setQuery('');
    setCenterRequest(value => value + 1);
  }, [tree]);
  const choices = index && panel?.mode === 'choose' ? panelChoices(index, deferredQuery) as SessionNode[] : [];
  const status = state.status.key ? state.status : state.navigation;
  const failed = state.status.key === 'error';
  const starting = state.transitioning && !failed;
  const progress = pending && !failed ? count - pending : null;
  const toolbar = useMemo(() => {
    const loading = ui.t('loadingPreviews');
    const caption = progress === null ? ui.count(count) :
      <span className="preview-progress" role="status" aria-atomic="true" title={loading}>
        <span>{loading}</span><span dir="ltr">{progress} / {count}</span>
        <progress value={progress} max={count} aria-label={loading}/>
      </span>;
    return panel?.mode === 'selected'
      ? <button id="choose-again" className="caption choose-again" title={ui.t('choose')} aria-label={ui.t('choose')} onClick={() => { setQuery(''); state.select(); }}>{caption} ⌄</button>
      : <span id="count" className="caption" title={ui.count(count)}>{caption}</span>;
  }, [panel?.mode, count, progress, ui, state.select]);
  return <>
    <header className="panel-heading">
      <span className="tree-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon }}/>
      <h1 id="heading" title={ui.t('title')}>{ui.t('title')}</h1>
      <label className="search"><Search size={17} aria-hidden="true"/><input id="search" type="search" dir="auto" value={query}
        placeholder={ui.t('search')} aria-label={ui.t('search')} onChange={event => setQuery(event.target.value)}/></label>
      <button id="hide-archived" className="icon-button" aria-pressed={hideArchived} aria-label={ui.t('hideArchived')}
        title={ui.t(hideArchived ? 'showArchived' : 'hideArchived')} onClick={toggleArchived}>
        {hideArchived ? <ArchiveX size={17}/> : <Archive size={17}/>}
      </button>
      <button id="refresh" className="icon-button" title={ui.t('refresh')} aria-label={ui.t('refresh')} disabled={state.loading} onClick={state.refresh}><RefreshCw size={17}/></button>
    </header>
    <div id="status" className={'status' + ((failed || status.key === 'openError') ? ' error' : starting ? ' starting' : '')} role="status" aria-live="polite"
      hidden={!status.key && !starting} title={status.detail}>
      {starting ? <><LoaderCircle className="spin" size={15}/>{ui.t('loadingTree')}</> : status.key && ui.t(status.key)}
    </div>
    {notice && <button className="desktop-notice" onClick={() => setNotice('')}><span role="status">{notice}</span><X size={15}/></button>}
    <main aria-busy={starting || progress !== null} className={failed ? 'load-failed' : undefined}>
      {starting && <TreeSkeleton/>}
      {panel?.mode === 'choose' && <section id="picker" hidden={state.transitioning}>
        <p id="picker-note" className="note">{choices.length ? ui.t('choose') : empty}</p>
        <p id="choice-count" className="caption">{choices.length > 50 ? '50 / ' + ui.count(choices.length) : ui.count(choices.length)}</p>
        <div id="choices" className="choices" aria-label={ui.t('choose')}>{choices.slice(0, 50).map(node =>
          <button key={node.id} type="button" className={'choice' + (node.archived ? ' archived' : '')} onClick={() => state.select(node.nativeId)}>
            <Heading node={node} mode="choose" ui={ui}/><Previews node={node} ui={ui}/>
          </button>)}</div>
      </section>}
      {panel && tree && geometry && <section id="family" className={panel.group ? 'grouped' : undefined} aria-label={panel.group?.name ?? ui.t('title')} hidden={state.transitioning}>
        <ThreadActions key={panel.nativeId + '/' + panel.index.rootId} panel={panel} visible={state.visible && !state.transitioning} locale={ui.locale} request={state.desktop} refresh={state.refresh} setNotice={setNotice}>
          <Graph key={state.familyEpoch + '/' + !!filtered} geometry={geometry} ancestors={tree.currentPath} panel={panel} ui={ui} query={deferredQuery} centerRequest={centerRequest} open={state.open} toggle={toggle}
            onLocate={index?.currentId ? locate : undefined} toolbar={toolbar}/>
          {!geometry.nodes.length && <p id="empty" className="note">{empty}</p>}
        </ThreadActions>
      </section>}
    </main>
  </>;
}
