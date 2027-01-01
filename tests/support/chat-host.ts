// A runner's chats in a process of their own, so that a test can kill it. Its argument is JSON:
// `{ home, config, env, text }`. Starts one chat with that text and stays.
import { createChats } from '../../runner/chat/chats.ts';

const o = JSON.parse(process.argv[2]);
const chats = createChats({ home: o.home, config: () => o.config, limits: { until: () => 0, note: () => {} }, closeTasks: async () => [], socket: `${o.home}/runner.sock`, onEvent: () => {}, env: o.env });
chats.create({ project: 'alpha', text: o.text });
setInterval(() => {}, 1000);
