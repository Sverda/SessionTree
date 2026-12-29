import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, MouseEvent } from 'react';
import { Archive, ArchiveRestore, Check, ChevronRight, Ellipsis, FolderInput, LoaderCircle, Pin, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import type { DesktopRequest, DesktopResult, Panel, SessionNode } from './types';
import './actions.css';

type Action = 'archive' | 'restore' | 'delete';
type Popup = { node: SessionNode; view: 'menu' | 'summary' | 'sections' | Action; x?: number; y?: number; result?: DesktopResult };
type Lang = (pl: string, en: string) => string;
type Controls = {
  t: Lang; busy?: string;
  show(popup: Popup): void;
  generate(node: SessionNode): void;
};
const Context = createContext<Controls | null>(null);
const polish: Lang = pl => pl;
const english: Lang = (_, en) => en;

function errorText(error: unknown, t: Lang) {
  const reason = error instanceof Error ? error.message : '';
  switch (reason) {
    case 'login': return t('Zaloguj się do Codexa przez ChatGPT, aby utworzyć podsumowanie.', 'Sign in to Codex with ChatGPT to generate summaries.');
    case 'scope': return t('Drzewo się zmieniło. Odśwież widok.', 'The tree changed. Refresh the panel.');
    case 'busy': return t('Poczekaj na zakończenie podsumowania.', 'Wait for the summary to finish.');
    case 'no_text': return t('Brak dostępnych wiadomości do podsumowania.', 'No readable messages to summarize.');
    case 'locked': return t('Rozmowa jest w użyciu. Spróbuj po zakończeniu pracy.', 'The conversation is busy. Try again when it finishes.');
    case 'confirm': return t('Potwierdzenie wygasło. Otwórz menu ponownie.', 'Confirmation expired. Reopen the menu.');
    case 'cli': case 'unsupported': return t('Potrzebna jest zgodna wersja Codexa. Sprawdź instalację.', 'This action requires a compatible Codex installation.');
    case 'generation': return t('Codex nie wygenerował podsumowania. Sprawdź połączenie i limit.', 'No summary returned. Check your connection and usage limit.');
    case 'storage': return t('Nie udało się zmienić lokalnego podsumowania.', 'Could not update the local summary.');
    default: return t('Nie udało się potwierdzić operacji. Odśwież drzewo, aby sprawdzić wynik.', 'Could not confirm the action. Refresh to check the result.');
  }
}

export function useThreadMenu(node: SessionNode) {
  const controls = useContext(Context);
  if (!controls || !node.nativeId || node.missing) return;
  return (event: MouseEvent) => {
    event.preventDefault();
    controls.show({ node, view: 'menu', x: event.clientX, y: event.clientY });
  };
}

export function ThreadButtons({node}: {node: SessionNode}) {
  const controls = useContext(Context);
  if (!controls || !node.nativeId || node.missing) return null;
  const { t, busy, show, generate } = controls;
  const loading = busy === node.nativeId;
  const label = loading ? t('Podsumowuję…','Summarizing…') : node.summary
    ? node.summaryStale ? t('Nowe wiadomości','New messages') : t('Podsumowanie','Summary')
    : t('Podsumuj','Summarize');
  const more = t('Opcje wątku','Thread options');
  return <div className="thread-buttons">
    <button className={node.summaryStale ? 'outdated' : ''} disabled={loading || (!!busy && !node.summary)}
      title={node.summary ? t('Pokaż pełne podsumowanie','Show full summary') : t('Podsumuj przez Codexa. Korzysta z limitu ChatGPT.','Summarize with Codex. Uses your ChatGPT allowance.')}
      aria-label={label + ' · ' + node.title} onClick={() => node.summary ? show({node,view:'summary'}) : generate(node)}>
      {loading ? <LoaderCircle size={13} className="spin"/> : <Sparkles size={13}/>}<span>{label}</span>
    </button>
    <button aria-haspopup="dialog" title={more} aria-label={more + ' · ' + node.title}
      onClick={event => {
        const rect=event.currentTarget.getBoundingClientRect();
        show({node,view:'menu',x:rect.left,y:rect.bottom});
      }}><Ellipsis size={17}/></button>
  </div>;
}

export function ThreadActions({ panel, locale, request, refresh, children }: {
  panel: Panel; locale: string; request: DesktopRequest; refresh(): void; children: ReactNode;
}) {
  const t = locale.startsWith('pl') ? polish : english;
  const [popup, setPopup] = useState<Popup>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | undefined>(() => panel.index.nodes.find(n => n.summarizing)?.nativeId);
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = panel.nativeId;
  const invoke = useCallback((operation: string, target: string, extra = {}) =>
    request(operation, {current_thread_id: current, target_id: target, ...extra}), [current,request]);

  useEffect(() => {
    if (!notice) return;
    const timer=window.setTimeout(() => setNotice(''),6500);
    return () => clearTimeout(timer);
  },[notice]);
  useEffect(() => {
    if (!busy) return;
    let live = true;
    let timer: number;
    const poll = async () => {
      try {
        const result = await invoke('summary_status',busy);
        if (!live) return;
        if (result.running) { timer=window.setTimeout(poll,1500); return; }
        setBusy(undefined);
        refresh();
      } catch (error) {
        if (live) { setBusy(undefined); setNotice(errorText(error,t)); }
      }
    };
    timer=window.setTimeout(poll,1200);
    return () => { live=false; clearTimeout(timer); };
  },[busy,invoke,refresh,t]);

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

  async function generate(node: SessionNode) {
    if (!node.nativeId || busy || saving) return;
    setSaving(true); setPopup(undefined); setNotice('');
    try {
      await invoke('summarize',node.nativeId,{polish:t===polish});
      setBusy(node.nativeId);
    } catch (error) { setNotice(errorText(error,t)); }
    finally { setSaving(false); }
  }
  async function show(next: Popup) {
    if (saving || !next.node.nativeId) return;
    setPopup(next);
    if (next.view === 'menu' || next.view === 'summary') return;
    try {
      const result = next.view==='sections' ? await invoke('sections',next.node.nativeId)
        : await invoke('prepare',next.node.nativeId,{action:next.view});
      setPopup(existing => existing===next ? {...next,result} : existing);
    } catch (error) {
      setPopup(existing => existing===next ? undefined : existing);
      setNotice(errorText(error,t));
    }
  }
  async function apply(operation: Action | 'move' | 'clear_summary', section?: string) {
    if (!popup?.node.nativeId || saving) return;
    const target = popup.node.nativeId;
    setSaving(true);
    try {
      const extra=operation==='move' ? {section} : operation==='clear_summary' ? {} : {ticket:popup.result?.ticket};
      const result=await invoke(operation,target,extra);
      const messages = {
        archive:t('Zarchiwizowano wątek.','Thread archived.'),restore:t('Przywrócono wątek.','Thread restored.'),
        delete:t('Usunięto wątek.','Thread deleted.'),move:t('Zmieniono sekcję w Codexie.','Codex section updated.'),
        clear_summary:t('Usunięto lokalne podsumowanie.','Local summary removed.')
      };
      setNotice(result.cleanupFailed ? t('Usunięto wątek, ale pozostał lokalny skrót.','Thread deleted. The local summary could not be removed.') : messages[operation]);
      if (operation!=='move') refresh();
    } catch (error) { setNotice(errorText(error,t)); }
    finally { setSaving(false); setPopup(undefined); }
  }

  const node=popup?.node;
  const view=popup?.view;
  const action=view==='archive'||view==='restore'||view==='delete' ? view : undefined;
  const verb={archive:t('Zarchiwizuj','Archive'),restore:t('Przywróć','Restore'),delete:t('Usuń','Delete')};
  const move=t('Przenieś do sekcji','Move to section');
  const close=()=>{if (!saving) setPopup(undefined);};
  const locked=!!node && node.nativeId===busy;
  return <Context.Provider value={{t,busy,show,generate}}>
    {children}
    {notice && <button className="desktop-notice" onClick={()=>setNotice('')}><span role="status">{notice}</span><X size={15}/></button>}
    {popup && node && <dialog key={view} ref={dialog} className={'desktop-dialog '+ (view==='menu'?'context-list':'detail')}
      aria-labelledby="dialog-heading" onCancel={e=>{e.preventDefault();close();}}
      onClick={event=>{ if(event.target===event.currentTarget) close(); }}>
      <div className="dialog-content">
        <div className="dialog-top">
          <h2 id="dialog-heading">{view==='menu'?node.title:view==='sections'?move:view==='summary'?t('Podsumowanie','Summary'):
            action==='delete'?t('Usunąć wątek?','Delete thread?'):action==='archive'?t('Zarchiwizować wątek?','Archive thread?'):t('Przywrócić wątek?','Restore thread?')}</h2>
          {view!=='menu' && <button className="x" disabled={saving} onClick={close} aria-label={t('Zamknij','Close')}><X size={17}/></button>}
        </div>
        {view!=='menu' && <div className="target-name" dir="auto">{node.title}</div>}
        {view==='menu' && <>
          <button disabled={!node.summary && !!busy} onClick={()=>node.summary ? show({node,view:'summary'}) : generate(node)}>
            <Sparkles size={16}/>{node.summary ? t('Pokaż podsumowanie','View summary') : t('Podsumuj przez Codexa','Summarize with Codex')}</button>
          {!node.archived && <button onClick={()=>show({node,view:'sections'})}><FolderInput size={16}/>{move}<ChevronRight className="end" size={15}/></button>}
          <div className="rule"/>
          <button disabled={locked} onClick={()=>show({node,view:node.archived?'restore':'archive'})}>
            {node.archived?<ArchiveRestore size={16}/>:<Archive size={16}/>}{node.archived?verb.restore:verb.archive}</button>
          <button disabled={locked} className="danger" onClick={()=>show({node,view:'delete'})}><Trash2 size={16}/>{verb.delete}</button>
        </>}
        {view==='summary' && <>
          <p dir="auto" className="full-summary">{node.summary}</p>
          {node.summaryStale && <p>{t('Po utworzeniu skrótu pojawiły się nowe wiadomości.','New messages arrived after this summary was generated.')}</p>}
          <p>{t('Odświeżenie zużywa część limitu ChatGPT.','Refreshing uses your ChatGPT allowance.')}</p>
          <div className="dialog-buttons">
            <button disabled={saving||locked} onClick={()=>apply('clear_summary')}>{t('Usuń skrót','Remove summary')}</button>
            <button className="primary" disabled={saving||!!busy} onClick={()=>generate(node)}><RefreshCw size={14}/>{t('Odśwież','Refresh')}</button>
          </div>
        </>}
        {view==='sections' && <div className="section-list">
          {!popup.result && <p role="status">{t('Wczytuję sekcje…','Loading sections…')}</p>}
          {popup.result?.sections?.map(section=>{
            const pinned=section.name==='Pinned';
            const selected=popup.result?.selected===section.id;
            return <button key={section.id} disabled={saving||selected} onClick={()=>apply('move',section.id)}>
              {pinned ? <Pin size={16}/> : <FolderInput size={16}/>}<span>{pinned?t('Przypięte','Pinned'):section.name}</span>
              {selected && <Check size={16} className="end"/>}
            </button>;
          })}
          {popup.result?.selected && <button disabled={saving} onClick={()=>apply('move','')}><X size={16}/>{t('Usuń z sekcji','Remove from section')}</button>}
          {popup.result?.sections?.length===0 && <p>{t('Utwórz pierwszą sekcję w Codexie.','Create a section in Codex first.')}</p>}
        </div>}
        {action && <>
          <p>{action==='delete'?t('Codex trwale usunie tę rozmowę i wątki utworzone przez jej agentów. Tej operacji nie można cofnąć.','Codex will permanently delete the conversation and its spawned agent threads. This cannot be undone.'):
            action==='archive'?t('Codex przeniesie rozmowę do archiwum. Może też zarchiwizować wątki jej agentów.','Codex will move this conversation to the archive and may archive its spawned agent threads.'):
            t('Rozmowa wróci z archiwum do aktywnych czatów.','This conversation will return to active chats.')}</p>
          <div className="dialog-buttons">
            <button disabled={saving} onClick={close}>{t('Anuluj','Cancel')}</button>
            <button className={action==='delete'?'destructive':'primary'} disabled={saving||!popup.result?.ticket} onClick={()=>apply(action)}>
              {saving?<LoaderCircle className="spin" size={15}/>:verb[action]}</button>
          </div>
        </>}
      </div>
    </dialog>}
  </Context.Provider>;
}
