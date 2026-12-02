import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkTaskLinks } from '../taskLinks.ts';

export function Markdown({ children }: { children: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkTaskLinks]}>{children}</ReactMarkdown>
    </div>
  );
}

export { when } from '../time.ts';
