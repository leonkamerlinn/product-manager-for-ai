import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CALLS, type DeskEvent } from '../shared/bridge.ts';

type Answer = { ok: true; value: unknown } | { ok: false; message: string };

const calls = Object.fromEntries(
  CALLS.map((name) => [
    name,
    async (...args: unknown[]) => {
      const answer = (await ipcRenderer.invoke('desk', name, args)) as Answer;
      if (answer.ok) return answer.value;
      throw new Error(answer.message);
    },
  ]),
);

contextBridge.exposeInMainWorld('desk', {
  ...calls,
  on(listener: (event: DeskEvent) => void) {
    const heard = (_: IpcRendererEvent, event: DeskEvent) => listener(event);
    ipcRenderer.on('desk', heard);
    return () => void ipcRenderer.off('desk', heard);
  },
});
