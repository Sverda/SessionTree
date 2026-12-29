import { createContext, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, MouseEvent } from 'react';
import { Archive, ArchiveRestore, Check, ChevronRight, CircleHelp, Ellipsis, FolderInput, FolderTree, LoaderCircle, Pencil, Pin, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import type { Activity, DesktopRequest, DesktopResult, GroupOptions, Lang, Panel, SessionNode } from './types';
import { GroupEditor, TitleEditor } from './Editors';
import './actions.css';

type Action = keyof ReturnType<typeof confirmations>;
type Popup = { node: SessionNode; view: 'menu' | 'summary' | 'sections' | 'rename' | 'groups' | Action; x?: number; y?: number; result?: DesktopResult; error?: string };
type Controls = {
  t: Lang; busy?: string; activity?: Activity | null;
  show(popup: Popup): void;
  openSummary(node: SessionNode): void;
};
const Context = createContext<Controls | null>(null);
const polish: Lang = pl => pl;
const english: Lang = (_, en) => en;

function confirmations(t: Lang) {
  return {
    archive: {
      label: t('Zarchiwizuj', 'Archive'),
      title: t('Zarchiwizować wątek?', 'Archive thread?'),
      body: t('Codex przeniesie rozmowę do archiwum. Może też zarchiwizować wątki jej agentów.',
        'Codex will move this conversation to the archive and may archive its spawned agent threads.'),
      success: t('Zarchiwizowano wątek.', 'Thread archived.'),
    },
    restore: {
      label: t('Przywróć', 'Restore'),
      title: t('Przywrócić wątek?', 'Restore thread?'),
      body: t('Rozmowa wróci z archiwum do aktywnych czatów.', 'This conversation will return to active chats.'),
      success: t('Przywrócono wątek.', 'Thread restored.'),
    },
    delete: {
      label: t('Usuń', 'Delete'),
      title: t('Usunąć wątek?', 'Delete thread?'),
      body: t('Codex trwale usunie tę rozmowę i wątki utworzone przez jej agentów. Tej operacji nie można cofnąć.',
        'Codex will permanently delete the conversation and its spawned agent threads. This cannot be undone.'),
      success: t('Usunięto wątek.', 'Thread deleted.'),
    },
  };
}

function errorText(error: unknown, t: Lang) {
  const reason = error instanceof Error ? error.message : '';
  switch (reason) {
    case 'login': return t('Zaloguj się do Codexa przez ChatGPT.', 'Sign in to Codex with ChatGPT.');
    case 'scope': return t('Drzewo się zmieniło. Odśwież widok.', 'The tree changed. Refresh the panel.');
    case 'busy': return t('Poczekaj, aż Codex zakończy poprzednią operację.', 'Wait for Codex to finish the previous operation.');
    case 'no_text': return t('Brak dostępnych wiadomości.', 'No readable messages.');
    case 'locked': return t('Rozmowa jest w użyciu. Spróbuj po zakończeniu pracy.', 'The conversation is busy. Try again when it finishes.');
    case 'confirm': return t('Potwierdzenie wygasło. Otwórz menu ponownie.', 'Confirmation expired. Reopen the menu.');
    case 'cli': case 'unsupported': return t('Potrzebna jest zgodna wersja Codexa. Sprawdź instalację.', 'This action requires a compatible Codex installation.');
    case 'generation': return t('Codex nie zwrócił odpowiedzi. Sprawdź połączenie i limit.', 'No response from Codex. Check your connection and usage limit.');
    case 'storage': return t('Nie udało się odczytać lub zapisać danych lokalnych.', 'Cannot read or save local data.');
    case 'title_conflict': return t('Tytuł zmienił się w innym oknie. Skopiuj swój tekst i otwórz edytor ponownie.', 'The title changed in another window. Copy your text and reopen the editor.');
    case 'conflict': return t('Grupa zmieniła się w innym panelu. Otwórz ją ponownie.', 'Group membership changed. Reopen the group.');
    default: return t('Nie udało się potwierdzić operacji. Odśwież drzewo, aby sprawdzić wynik.', 'Could not confirm the action. Refresh to check the result.');
  }
}

function useThreadControls(node: SessionNode) {
  const controls = useContext(Context);
  return node.nativeId && !node.missing && !node.subagent ? controls : null;
}

export function useThreadMenu(node: SessionNode) {
  const controls = useThreadControls(node);
  if (!controls) return;
  return (event: MouseEvent) => {
    event.preventDefault();
    controls.show({ node, view: 'menu', x: event.clientX, y: event.clientY });
  };
}

function summaryDisabled(node: SessionNode, busy?: string) {
  return !node.summary && (!!busy || !!node.previewPending);
}

export function ThreadButtons({node}: {node: SessionNode}) {
  const controls = useThreadControls(node);
  if (!controls || !node.nativeId) return null;
  const { t, busy, show, openSummary } = controls;
  const loading = busy === node.nativeId;
  const state = controls.activity?.[node.nativeId];
  const working = state === 'working';
  const label = loading ? t('Podsumowuję…','Summarizing…') : node.summary
    ? node.summaryStale ? t('Nowe wiadomości','New messages') : t('Podsumowanie','Summary')
    : t('Podsumuj','Summarize');
  const more = t('Opcje wątku','Thread options');
  return <div className="thread-buttons">
    <button className={node.summaryStale ? 'outdated' : ''} disabled={loading || summaryDisabled(node, busy)}
      title={node.summary ? t('Pokaż pełne podsumowanie','Show full summary') : t('Podsumuj przez Codexa. Korzysta z limitu ChatGPT.','Summarize with Codex. Uses your ChatGPT allowance.')}
      aria-label={label + ' · ' + node.title} onClick={() => openSummary(node)}>
      {loading ? <LoaderCircle size={13} className="spin"/> : <Sparkles size={13}/>}<span>{label}</span>
    </button>
    {state && <span className={'work-state ' + state} role="status"
      title={working ? t('Codex pracuje w tym wątku', 'Codex is working in this thread')
        : t('Otwarte zadanie bez oznak aktywności od 15 min. Stan niepewny.', 'Open turn with no activity for 15 minutes. Status uncertain.')}>
      {working ? t('Pracuje', 'Working') : t('Brak sygnału', 'No signal')}
    </span>}
    <button aria-haspopup="dialog" title={more} aria-label={more + ' · ' + node.title}
      onClick={event => {
        const rect=event.currentTarget.getBoundingClientRect();
        show({node,view:'menu',x:rect.left,y:rect.bottom});
      }}><Ellipsis size={17}/></button>
  </div>;
}

function groupLabel(panel: Panel, t: Lang) {
  return panel.group ? t('Edytuj grupę', 'Edit group') : t('Grupuj drzewa', 'Group trees');
}

export function GroupButton({ panel }: { panel: Panel }) {
  const controls = useContext(Context);
  const node = panel.index.nodes.find(n => n.nativeId === panel.nativeId);
  if (!controls || !node || node.missing) return null;
  const hasRoot = panel.index.nodes.some(n => n.id === panel.index.rootId && n.nativeId && !n.missing && !n.subagent);
  const { t, show } = controls;
  const label = groupLabel(panel, t);
  const unavailable = t('Status pracy jest niedostępny.', 'Work status is unavailable.');
  return <>{hasRoot && <button className="group-button" aria-haspopup="dialog" title={label}
    aria-label={panel.group ? label + ' · ' + panel.group.name : label}
    onClick={() => show({ node, view: 'groups' })}>
    <FolderTree size={15}/><span dir="auto">{panel.group?.name ?? label}</span>
    {panel.group && <small>{panel.group.roots.length}</small>}
  </button>}
  {controls.activity === null && <span className="work-unavailable" role="img" aria-label={unavailable} title={unavailable}><CircleHelp size={13}/></span>}
  </>;
}

export function ThreadActions({ panel, visible, locale, request, refresh, setNotice, children }: {
  panel: Panel; visible: boolean; locale: string; request: DesktopRequest; refresh(): void; setNotice(text: string): void; children: ReactNode;
}) {
  const t = locale.startsWith('pl') ? polish : english;
  const actions = confirmations(t);
  const [popup, setPopup] = useState<Popup>();
  const [busy, setBusy] = useState<string | undefined>(() => panel.index.nodes.find(n => n.summarizing)?.nativeId);
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = panel.nativeId;
  const [activity, setActivity] = useState<Activity | null>();
  const invoke = useCallback((operation: string, target: string, extra = {}) =>
    request(operation, {current_thread_id: current, target_id: target, ...extra}), [current,request]);

  useEffect(() => {
    if (!current || !visible) return;
    let live = true, timer: number;
    const poll = async () => {
      const result = await invoke('activity', current).catch(() => null);
      if (!live) return;
      const next = result?.activity ?? null;
      setActivity(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
      timer = window.setTimeout(poll, next ? 4000 : 15000);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [current, visible, invoke]);

  // Menus follow incoming previews. Editors retain their original title for conflict checks.
  const currentNode = popup && panel.index.nodes.find(n => n.nativeId === popup.node.nativeId && !n.missing);
  useEffect(() => {
    if (popup && !currentNode) {
      setPopup(undefined);
      setNotice(errorText(new Error('scope'), t));
    }
  }, [popup, currentNode, setNotice, t]);

  const titleTarget = popup?.view === 'rename' && popup.result?.running ? popup.node.nativeId : undefined;
  const onDraft = useEffectEvent((isTitle: boolean, result?: DesktopResult, error?: unknown) => {
    const message = error ? errorText(error, t) : undefined;
    if (isTitle) {
      setPopup(previous => previous?.view === 'rename' && previous.node.nativeId === titleTarget
        ? { ...previous, result, error: previous.error ?? message } : previous);
    } else {
      setBusy(undefined);
      if (message) setNotice(message);
      else refresh();
    }
  });
  useEffect(() => {
    const target = titleTarget || busy;
    if (!target) return;
    let live = true;
    const poll = async () => {
      try {
        const result = await invoke(titleTarget ? 'title_status' : 'summary_status', target);
        if (!live) return;
        if (result.running) timer = window.setTimeout(poll, 1200);
        else onDraft(!!titleTarget, result);
      } catch (error) {
        if (live) onDraft(!!titleTarget, undefined, error);
      }
    };
    let timer = window.setTimeout(poll, 850);
    return () => { live = false; clearTimeout(timer); };
  }, [busy, titleTarget, invoke]);

  useLayoutEffect(() => {
    const box=dialog.current;
    if (!popup || !box) return;
    if (!box.open) box.showModal();
    const position = () => {
      if (popup.view !== 'menu') return;
      box.style.left = Math.max(8,Math.min(popup.x ?? 8,innerWidth-box.offsetWidth-8)) + 'px';
      box.style.top = Math.max(8,Math.min(popup.y ?? 8,innerHeight-box.offsetHeight-8)) + 'px';
    };
    position();
    window.addEventListener('resize',position);
    return () => window.removeEventListener('resize',position);
  },[popup]);

  const language = { polish: t === polish };
  function openSummary(node: SessionNode) {
    if (node.summary) void show({ node, view: 'summary' });
    else if (!busy) void apply('summarize', node, language);
  }

  async function show(next: Popup) {
    if (saving || !next.node.nativeId) return;
    setPopup(next);
    if (next.view === 'menu' || next.view === 'summary') return;
    try {
      const id = next.node.nativeId;
      let result: DesktopResult;
      switch (next.view) {
        case 'sections': result = await invoke('sections', id); break;
        case 'groups': result = await invoke('group_options', id); break;
        case 'rename': result = await invoke('suggest_title', id, language); break;
        default: result = await invoke('prepare', id, { action: next.view });
      }
      setPopup(existing => existing===next ? {...next,result} : existing);
    } catch (error) {
      if (next.view === 'rename') {
        setPopup(existing => existing === next ? { ...next, error: errorText(error, t) } : existing);
      } else {
        setPopup(existing => existing === next ? undefined : existing);
        setNotice(errorText(error, t));
      }
    }
  }

  async function apply(
    operation: Action | 'move' | 'clear_summary' | 'summarize' | 'rename' | 'save_group',
    node: SessionNode, args: Record<string, unknown> = {},
  ) {
    if (!node.nativeId || saving) return;
    setSaving(true);
    setNotice('');
    if (operation === 'summarize') setPopup(undefined);
    try {
      const result = await invoke(operation, node.nativeId, args);
      setPopup(undefined);
      switch (operation) {
        case 'summarize': setBusy(node.nativeId); return;
        case 'move': setNotice(t('Zmieniono sekcję w Codexie.', 'Codex section updated.')); return;
        case 'clear_summary': setNotice(t('Usunięto lokalne podsumowanie.', 'Local summary removed.')); break;
        case 'rename': setNotice(t('Zmieniono tytuł w Codexie.', 'Thread renamed in Codex.')); break;
        case 'save_group':
          setNotice(args.name ? t('Zapisano grupę.', 'Group saved.') : t('Rozwiązano grupę.', 'Trees ungrouped.'));
          break;
        default:
          setNotice(result.cleanupFailed
            ? t('Usunięto wątek, ale nie udało się wyczyścić wszystkich lokalnych danych.', 'Thread deleted. Some local data could not be removed.')
            : actions[operation].success);
      }
      refresh();
    } catch (error) {
      const message = errorText(error, t);
      if (operation === 'rename' || operation === 'save_group') {
        setPopup(previous => previous && { ...previous, error: message });
        if (error instanceof Error && error.message === 'title_conflict') refresh();
      } else {
        setPopup(undefined);
        setNotice(message);
      }
    } finally { setSaving(false); }
  }

  const view = popup?.view;
  const node = view === 'menu' || view === 'summary' ? currentNode : popup?.node;
  const action = view && Object.hasOwn(actions, view) ? view as Action : undefined;
  const archive = node?.archived ? 'restore' : 'archive';
  const move = t('Przenieś do sekcji', 'Move to section');
  const rename = t('Zmień tytuł', 'Rename thread');
  const titles = {
    menu: node?.title, sections: move, summary: t('Podsumowanie', 'Summary'), rename,
    groups: groupLabel(panel, t),
    archive: actions.archive.title, restore: actions.restore.title, delete: actions.delete.title,
  };
  const close = () => { if (!saving) setPopup(undefined); };
  const editor = { t, saving, cancel: close, error: popup?.error,
    save: (values: Record<string, unknown>) => node && apply(view === 'rename' ? 'rename' : 'save_group', node, values),
  };
  const locked = !!node && node.nativeId === busy;
  return <Context.Provider value={{ t, busy, activity, show, openSummary }}>
    {children}
    {popup && node && <dialog key={view} ref={dialog} className={'desktop-dialog ' + (view === 'menu' ? 'context-list' : 'detail') + (view === 'groups' ? ' group-dialog' : '')}
      aria-labelledby="dialog-heading" onCancel={e=>{e.preventDefault();close();}}
      onClick={event=>{ if(event.target===event.currentTarget) close(); }}>
      <div className="dialog-content">
        <div className="dialog-top">
          <h2 id="dialog-heading">{titles[popup.view]}</h2>
          {view!=='menu' && <button className="x" disabled={saving} onClick={close} aria-label={t('Zamknij','Close')}><X size={17}/></button>}
        </div>
        {view!=='menu' && view!=='groups' && <div className="target-name" dir="auto">{node.title}</div>}
        {view==='menu' && <>
          <button disabled={summaryDisabled(node, busy)} onClick={()=>openSummary(node)}>
            <Sparkles size={16}/>{node.summary ? t('Pokaż podsumowanie','View summary') : t('Podsumuj przez Codexa','Summarize with Codex')}</button>
          <button onClick={() => show({ node, view: 'rename' })} title={t('Propozycja korzysta z limitu ChatGPT.', 'Suggestions use your ChatGPT allowance.')}>
            <Pencil size={16}/><span>{rename}<small>{t('Propozycja zużyje część limitu ChatGPT', 'Suggestion uses your ChatGPT allowance')}</small></span>
          </button>
          {!node.archived && <button onClick={()=>show({node,view:'sections'})}><FolderInput size={16}/>{move}<ChevronRight className="end" size={15}/></button>}
          <div className="rule"/>
          <button disabled={locked} onClick={()=>show({node,view:archive})}>
            {node.archived?<ArchiveRestore size={16}/>:<Archive size={16}/>}{actions[archive].label}</button>
          <button disabled={locked} className="danger" onClick={()=>show({node,view:'delete'})}><Trash2 size={16}/>{actions.delete.label}</button>
        </>}
        {view === 'rename' && <TitleEditor {...editor} original={node.title}
          pending={!popup.error && (!popup.result || !!popup.result.running)} suggestion={popup.result?.title}/>}
        {view === 'groups' && (popup.result?.choices
          ? <GroupEditor {...editor} options={popup.result as GroupOptions}/>
          : <p role="status">{t('Wczytuję drzewa…', 'Loading trees…')}</p>)}
        {view==='summary' && <>
          <p dir="auto" className="full-summary">{node.summary}</p>
          {node.summaryStale && <p>{t('Po utworzeniu skrótu pojawiły się nowe wiadomości.','New messages arrived after this summary was generated.')}</p>}
          <p>{t('Odświeżenie zużywa część limitu ChatGPT.','Refreshing uses your ChatGPT allowance.')}</p>
          <div className="dialog-buttons">
            <button disabled={saving||locked} onClick={()=>apply('clear_summary', node)}>{t('Usuń skrót','Remove summary')}</button>
            <button className="primary" disabled={saving || !!busy || node.previewPending} onClick={()=>apply('summarize', node, language)}><RefreshCw size={14}/>{t('Odśwież','Refresh')}</button>
          </div>
        </>}
        {view==='sections' && <div className="section-list">
          {!popup.result && <p role="status">{t('Wczytuję sekcje…','Loading sections…')}</p>}
          {popup.result?.sections?.map(section=>{
            const pinned=section.name==='Pinned';
            const selected=popup.result?.selected===section.id;
            return <button key={section.id} disabled={saving||selected} onClick={()=>apply('move', node, { section: section.id })}>
              {pinned ? <Pin size={16}/> : <FolderInput size={16}/>}<span>{pinned?t('Przypięte','Pinned'):section.name}</span>
              {selected && <Check size={16} className="end"/>}
            </button>;
          })}
          {popup.result?.selected && <button disabled={saving} onClick={()=>apply('move', node, { section: '' })}><X size={16}/>{t('Usuń z sekcji','Remove from section')}</button>}
          {popup.result?.sections?.length===0 && <p>{t('Utwórz pierwszą sekcję w Codexie.','Create a section in Codex first.')}</p>}
        </div>}
        {action && <>
          <p>{actions[action].body}</p>
          <div className="dialog-buttons">
            <button disabled={saving} onClick={close}>{t('Anuluj','Cancel')}</button>
            <button className={action==='delete'?'destructive':'primary'} disabled={saving||!popup.result?.ticket} onClick={()=>apply(action, node, { ticket: popup.result?.ticket })}>
              {saving?<LoaderCircle className="spin" size={15}/>:actions[action].label}</button>
          </div>
        </>}
      </div>
    </dialog>}
  </Context.Provider>;
}
