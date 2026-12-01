import { TAG_INFO, TAGS, type Tag } from '../../../server/domain/types.ts';

export function TagChip({ tag }: { tag: Tag }) {
  return (
    <span className={`tag tag-${tag}`} title={TAG_INFO[tag].meaning}>
      {TAG_INFO[tag].label}
    </span>
  );
}

export function TagList({ tags }: { tags: Tag[] }) {
  if (!tags.length) return null;
  return (
    <span className="tag-list">
      {tags.map((t) => (
        <TagChip key={t} tag={t} />
      ))}
    </span>
  );
}

/** The list with `tag` switched on or off, in TAGS order. */
export function toggleTag(list: Tag[], tag: Tag): Tag[] {
  return TAGS.filter((x) => (x === tag ? !list.includes(tag) : list.includes(x)));
}

/**
 * Toggle chips for the fixed tag set. Each one says what it means. It reports the tag that was
 * toggled, so the owner can apply it to its latest list (quick clicks never use a stale one).
 */
export function TagPicker({ value, onToggle, disabled }: { value: Tag[]; onToggle: (tag: Tag) => void; disabled?: boolean }) {
  return (
    <div className="tag-picker" role="group" aria-label="Tags">
      {TAGS.map((t) => (
        <button
          key={t}
          type="button"
          className={value.includes(t) ? `tag-toggle tag-${t} on` : `tag-toggle tag-${t}`}
          aria-pressed={value.includes(t)}
          disabled={disabled}
          onClick={() => onToggle(t)}
        >
          <strong>{TAG_INFO[t].label}</strong>
          <span>{TAG_INFO[t].meaning}</span>
        </button>
      ))}
    </div>
  );
}
