import { useState } from 'react';
import { LoaderCircle, Search, Sparkles } from 'lucide-react';
import { defaultGroupName, limitGroupName } from '../../plugins/session-tree/src/ui/codex/conversation-view.mjs';
import type { GroupOptions, Lang } from './types';

interface EditorProps {
  t: Lang;
  saving: boolean;
  error?: string;
  cancel(): void;
  save(values: Record<string, unknown>): void;
}

function Buttons({ t, saving, cancel, disabled, label }: Pick<EditorProps, 't' | 'saving' | 'cancel'> & {
  disabled: boolean; label?: string;
}) {
  return <div className="dialog-buttons">
    <button type="button" disabled={saving} onClick={cancel}>{t('Anuluj', 'Cancel')}</button>
    <button type="submit" className="primary" disabled={saving || disabled}>
      {saving && <LoaderCircle className="spin" size={15}/>}{label ?? t('Zapisz', 'Save')}
    </button>
  </div>;
}

export function TitleEditor({ original, suggestion, pending, ...props }: EditorProps & {
  original: string; suggestion?: string; pending: boolean;
}) {
  const { t, save, error } = props;
  // A late reply must never replace a manual edit.
  const [typed, setTyped] = useState<string>();
  const value = typed ?? suggestion ?? original;
  const title = value.trim();
  const invalid = !title || title === original || title.length > 160;
  return <form className="editor" onSubmit={event => {
    event.preventDefault();
    if (!invalid) save({ title, expected_title: original });
  }}>
    <label>{t('Nowy tytuł', 'New title')}
      <input autoFocus dir="auto" maxLength={160} value={value} onFocus={e => e.target.select()}
        onChange={event => setTyped(event.target.value)} />
    </label>
    {pending && <p role="status"><LoaderCircle className="spin" size={14}/>{t('Codex proponuje tytuł…', 'Codex is suggesting a title…')}</p>}
    {suggestion && (typed === undefined
      ? <p role="status"><Sparkles size={14}/>{t('Propozycję Codexa możesz edytować.', 'You can edit this Codex suggestion.')}</p>
      : typed !== suggestion && <button className="suggestion" type="button" onClick={() => setTyped(undefined)}>
          <Sparkles size={15}/><span>{t('Użyj propozycji', 'Use suggestion')} · {suggestion}</span>
        </button>)}
    {error && <p role="alert">{error}</p>}
    <Buttons {...props} disabled={invalid}/>
  </form>;
}

export function GroupEditor({ options, ...props }: EditorProps & { options: GroupOptions }) {
  const { t, save, error, saving } = props;
  const { root, choices, group, version } = options;
  const defaultName = defaultGroupName(options);
  const [name, setName] = useState(group?.name ?? '');
  const [selected, setSelected] = useState(() => new Set(choices.filter(c => c.id === root || group?.roots.includes(c.id)).map(c => c.id)));
  const [query, setQuery] = useState('');
  const [dissolve, setDissolve] = useState(false);
  const needle = query.trim().toLocaleLowerCase();
  const visible = choices.filter(c => selected.has(c.id) || [c.title, c.workspace, c.id].join(' ').toLocaleLowerCase().includes(needle))
    .sort((a, b) => Number(b.id === root) - Number(a.id === root) ||
      Number(selected.has(b.id)) - Number(selected.has(a.id)) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const limit = selected.size + 40;
  const ungroup = t('Rozwiąż grupę', 'Ungroup trees');
  const invalid = selected.size < 2;
  if (dissolve) return <>
    <p>{t('Rozwiązać grupę? Wszystkie rozmowy i ich rozgałęzienia pozostaną bez zmian.',
      'Ungroup these trees? All conversations and branches will stay intact.')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="dialog-buttons">
      <button disabled={saving} onClick={() => setDissolve(false)}>{t('Wróć', 'Back')}</button>
      <button className="primary" disabled={saving} onClick={() => save({ name: '', roots: [], version })}>
        {ungroup}
      </button>
    </div>
  </>;
  return <form className="editor" onSubmit={event => {
    event.preventDefault();
    if (!invalid) save({ name: name.trim() || defaultName, roots: [...selected], version });
  }}>
    <label>{t('Nazwa grupy (opcjonalna)', 'Group name (optional)')}
      <input autoFocus={!!group} dir="auto" value={name} placeholder={defaultName}
        onChange={event => setName(limitGroupName(event.target.value))}/>
    </label>
    <p>{t('Wybierz co najmniej dwa drzewa. Grupa będzie widoczna tylko w SessionTree.',
      'Select at least two trees. This group is local to SessionTree.')}</p>
    <label className="tree-search"><Search size={15}/>
      <input autoFocus={!group} type="search" value={query} aria-label={t('Szukaj drzew', 'Search trees')}
        placeholder={t('Szukaj po tytule lub projekcie', 'Search by title or project')} onChange={e => setQuery(e.target.value)}/>
    </label>
    <div className="tree-choices">
      {visible.slice(0, limit).map(choice => <label key={choice.id}>
        <input type="checkbox" checked={selected.has(choice.id)} disabled={choice.id === root || saving}
          onChange={() => {
            const next = new Set(selected);
            if (next.has(choice.id)) next.delete(choice.id);
            else next.add(choice.id);
            setSelected(next);
          }}/>
        <span dir="auto">{choice.unavailable ? t('Niedostępne drzewo', 'Unavailable tree') : choice.title}
          <small>{choice.id === root ? t('Bieżące drzewo', 'Current tree') : choice.workspace || choice.id}</small>
        </span>
      </label>)}
      {visible.length === selected.size && <p>{t('Brak innych pasujących drzew.', 'No other matching trees.')}</p>}
      {visible.length > limit && <p>{t('Zawęź wyszukiwanie, aby znaleźć pozostałe drzewa.', 'Refine your search to find other trees.')}</p>}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="group-footer">
      {group && <button type="button" disabled={saving} onClick={() => setDissolve(true)}>{ungroup}</button>}
      <Buttons {...props} disabled={invalid} label={t('Zapisz', 'Save') + ' · ' + selected.size}/>
    </div>
  </form>;
}
