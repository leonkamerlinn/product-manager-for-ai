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

/** Toggle chips for the fixed tag set. Each one says what it means. */
export function TagPicker({ value, onChange, disabled }: { value: Tag[]; onChange: (tags: Tag[]) => void; disabled?: boolean }) {
  function toggle(t: Tag) {
    onChange(TAGS.filter((x) => (x === t ? !value.includes(t) : value.includes(x))));
  }
  return (
    <div className="tag-picker" role="group" aria-label="Tags">
      {TAGS.map((t) => (
        <button
          key={t}
          type="button"
          className={value.includes(t) ? `tag-toggle tag-${t} on` : `tag-toggle tag-${t}`}
          aria-pressed={value.includes(t)}
          disabled={disabled}
          onClick={() => toggle(t)}
        >
          <strong>{TAG_INFO[t].label}</strong>
          <span>{TAG_INFO[t].meaning}</span>
        </button>
      ))}
    </div>
  );
}
