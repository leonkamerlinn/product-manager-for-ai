// What is kept of the chats, in <home>/chats/<id>/: chat.json (its state), feed.jsonl (the
// conversation, one entry a line) and images/. A closed chat's folder moves to chats/closed/.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { feedLine, type FeedEntry } from '../feed.ts';
import type { Chat } from './chats.ts';
import type { Image } from './protocol.ts';

const EXTENSION: Record<Image['media_type'], string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

export interface ChatStore {
  /** A chat's folder. */
  folder(id: number): string;
  /** A number no chat has had. */
  nextId(): number;
  load(): Chat[];
  save(chat: Chat): void;
  feed(id: number): FeedEntry[];
  append(id: number, entry: FeedEntry): void;
  /** Writes a message's pictures and gives their names. */
  saveImages(id: number, message: string, images: Image[]): string[];
  image(id: number, name: string): Buffer | null;
  readImages(id: number, names: string[]): Image[];
  close(id: number): void;
}

export function chatStore(home: string): ChatStore {
  const root = join(home, 'chats');
  const folder = (id: number) => join(root, String(id));
  const make = (dir: string) => mkdirSync(dir, { recursive: true, mode: 0o700 });
  /** Written aside and moved in, so a reader sees the old one or the new one, whole. */
  const write = (path: string, text: string) => {
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
  };
  const numbers = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => /^\d+$/.test(n)).map(Number) : []);
  const image = (id: number, name: string) => {
    // Only a name this store gave.
    if (!/^[A-Za-z0-9-]+\.(?:png|jpg|gif|webp)$/.test(name)) return null;
    try {
      return readFileSync(join(folder(id), 'images', name));
    } catch {
      return null;
    }
  };

  return {
    folder,
    nextId() {
      make(root);
      const file = join(root, 'last-id');
      const last = existsSync(file) ? Number.parseInt(readFileSync(file, 'utf8'), 10) || 0 : 0;
      const id = Math.max(last, 0, ...numbers(root), ...numbers(join(root, 'closed'))) + 1;
      write(file, `${id}\n`);
      return id;
    },
    load() {
      const chats: Chat[] = [];
      for (const id of numbers(root).sort((a, b) => a - b)) {
        try {
          const chat = JSON.parse(readFileSync(join(folder(id), 'chat.json'), 'utf8')) as Chat;
          if (chat.id === id && typeof chat.project === 'string' && Array.isArray(chat.checkpoints) && Array.isArray(chat.queued)) chats.push(chat);
        } catch {
          // a broken file: that chat is not shown, and its folder stays for whoever looks
        }
      }
      return chats;
    },
    save(chat) {
      make(folder(chat.id));
      write(join(folder(chat.id), 'chat.json'), `${JSON.stringify(chat, null, 2)}\n`);
    },
    feed(id) {
      let text: string;
      try {
        text = readFileSync(join(folder(id), 'feed.jsonl'), 'utf8');
      } catch {
        return [];
      }
      return text.split('\n').flatMap((line) => {
        try {
          return line ? [JSON.parse(line) as FeedEntry] : [];
        } catch {
          // a line cut short by a crash
          return [];
        }
      });
    },
    append(id, entry) {
      make(folder(id));
      appendFileSync(join(folder(id), 'feed.jsonl'), feedLine(entry));
    },
    saveImages(id, message, images) {
      if (!images.length) return [];
      const dir = join(folder(id), 'images');
      make(dir);
      return images.map((im, i) => {
        const name = `${message}-${i + 1}.${EXTENSION[im.media_type]}`;
        writeFileSync(join(dir, name), Buffer.from(im.data, 'base64'));
        return name;
      });
    },
    image,
    readImages(id, names) {
      return names.flatMap((name) => {
        const data = image(id, name);
        const type = (Object.keys(EXTENSION) as Image['media_type'][]).find((t) => name.endsWith(`.${EXTENSION[t]}`));
        return data && type ? [{ media_type: type, data: data.toString('base64') }] : [];
      });
    },
    close(id) {
      make(join(root, 'closed'));
      if (existsSync(folder(id))) renameSync(folder(id), join(root, 'closed', String(id)));
    },
  };
}
