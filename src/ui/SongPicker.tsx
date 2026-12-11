// Compact song selector: shows a single clean track pill when the demo has
// one completed song, or compact selectable track cards when multiple songs exist.
import type { SongMap } from '../catalog/schema';
import { type SongOption, songNotes } from './data';

/** The credit line a licence requires. Shown wherever the song is offered or playing. */
export function Attribution({ song }: { song: SongMap }) {
  const a = song.attribution;
  if (!a) return null;
  return (
    <p class="attribution">
      “{song.title}” by {song.artist}
      {song.source_url && (
        <>
          {' '}(<a href={song.source_url}>source page</a>)
        </>
      )}
      , licensed under{' '}
      <a href={a.licence_url} rel="license">
        {song.licence}
      </a>
      . {a.changes}
    </p>
  );
}

export function SongStatus({ song }: { song: SongMap }) {
  const notes = songNotes(song);
  if (notes.length === 0) return null;
  return (
    <ul class="song-notes">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

export interface SongPickerProps {
  options: readonly SongOption[];
  selected: string | null;
  onSelect(id: string): void;
  disabled?: boolean;
}

export function SongPicker({ options, selected, onSelect, disabled = false }: SongPickerProps) {
  const offered = options.filter((o): o is SongOption & { song: SongMap } => o.song !== null);
  const refused = options.filter((o) => o.song === null);

  if (offered.length === 1 && refused.length === 0) {
    const only = offered[0]!;
    return (
      <div class="song-single">
        <span class="song-single-label">Music</span>
        <span class="song-single-name">
          <strong>{only.song.title}</strong> by {only.song.artist}
        </span>
        <SongStatus song={only.song} />
        <Attribution song={only.song} />
      </div>
    );
  }

  return (
    <fieldset class="songs" disabled={disabled}>
      <legend>Music</legend>
      {offered.length === 0 && <p>No song map passed its checks, so no excerpt can be offered.</p>}
      <div class="songs-list">
        {offered.map(({ id, song }) => (
          <div class="song" key={id}>
            <input
              type="radio"
              name="song"
              id={`song-${id}`}
              value={id}
              checked={selected === id}
              onChange={() => onSelect(id)}
            />
            <label for={`song-${id}`}>
              <span class="song-title">{song.title}</span> <span class="song-artist">by {song.artist}</span>
            </label>
            <SongStatus song={song} />
            <Attribution song={song} />
          </div>
        ))}
      </div>
      {refused.map((o) => (
        <p class="note" key={o.id}>
          Not offered: {o.title} by {o.artist}. {o.problem}
        </p>
      ))}
    </fieldset>
  );
}
