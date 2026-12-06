import { useRef, useState } from 'react';
import { api, replyImageUrl } from '../api.ts';
import type { ReplyImage } from '../../../server/domain/types.ts';
import { useImageViewer } from './ImageViewer.tsx';

export const ACCEPTED_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Splits picked files into ones the server accepts and a message about the rest. */
export function checkImages(files: File[]): { ok: File[]; problem: string | null } {
  const ok = files.filter((f) => ACCEPTED_IMAGES.includes(f.type) && f.size > 0 && f.size <= MAX_IMAGE_BYTES);
  if (ok.length === files.length) return { ok, problem: null };
  return { ok, problem: 'Only PNG, JPEG, GIF and WebP images up to 10 MB can be added.' };
}

interface Props {
  images: ReplyImage[];
  /** Adding and removing; images already sent can never be removed. */
  editable: boolean;
  onAdd?: (files: File[]) => Promise<void>;
}

/** Screenshots on a test step or a comment. On a phone, "Add screenshot" opens the photo library or the camera. */
export function ImageStrip({ images, editable, onAdd }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { link, viewer } = useImageViewer(images.map((i) => ({ src: replyImageUrl(i.id), name: i.filename })));

  async function pick(list: FileList) {
    const { ok, problem } = checkImages([...list]);
    setError(problem);
    if (!ok.length || !onAdd) return;
    setBusy(true);
    try {
      await onAdd(ok);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  if (!editable && !images.length) return null;
  return (
    <div className="image-strip">
      {images.length > 0 && (
        <ul className="thumbs">
          {images.map((i, at) => (
            <li key={i.id}>
              <a {...link(at)}>
                <img src={replyImageUrl(i.id)} alt={i.filename} />
              </a>
              {editable && !i.sent_message_id && (
                <button type="button" onClick={() => api.deleteReplyImage(i.id).catch((e: Error) => setError(e.message))} aria-label={`Remove ${i.filename}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && onAdd && (
        <>
          <button type="button" className="button small" disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? 'Uploading…' : 'Add screenshot'}
          </button>
          <input ref={inputRef} type="file" accept={ACCEPTED_IMAGES.join(',')} multiple hidden onChange={(e) => e.target.files && pick(e.target.files)} />
        </>
      )}
      {error && <p className="error">{error}</p>}
      {viewer}
    </div>
  );
}
