import type { GitContext } from '../../../server/domain/types.ts';

/** Only plain http(s) URLs become links. The server enforces this too. */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** "PR #12" for GitHub, GitLab, Bitbucket and Gitea style URLs; "Pull request" otherwise. */
export function prLabel(url: string): string {
  const m = /\/(?:pull|pulls|pull-requests|merge_requests)\/(\d+)(?:\/|$)/.exec(new URL(url).pathname);
  return m ? `PR #${m[1]}` : 'Pull request';
}

/** The commit's page, when the pull request is on GitHub. */
export function commitUrl(prUrl: string | null, sha: string): string | null {
  const m = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/pull\/\d+/.exec(safeUrl(prUrl) ?? '');
  return m ? `${m[1]}/commit/${sha}` : null;
}

export function BranchTag({ branch }: { branch: string }) {
  return (
    <code className="git-branch" title={`Branch ${branch}`}>
      {branch}
    </code>
  );
}

export function PrLink({ url }: { url: string }) {
  const href = safeUrl(url);
  if (!href) return null;
  return (
    <a className="git-pr" href={href} target="_blank" rel="noreferrer noopener" title={href}>
      {prLabel(href)} ↗
    </a>
  );
}

/** Branch, pull request, commit and worktree, as Claude last reported them. */
export function GitLine({ git }: { git: GitContext }) {
  const sha = git.commit_sha;
  const shaLink = sha ? commitUrl(git.pr_url, sha) : null;
  return (
    <div className="git-line">
      {git.branch && <BranchTag branch={git.branch} />}
      {git.pr_url && <PrLink url={git.pr_url} />}
      {sha &&
        (shaLink ? (
          <a className="git-sha" href={shaLink} target="_blank" rel="noreferrer noopener" title={sha}>
            {sha.slice(0, 7)}
          </a>
        ) : (
          <code className="git-sha" title={sha}>
            {sha.slice(0, 7)}
          </code>
        ))}
      {git.worktree_path && (
        <span className="git-worktree small muted">
          Worktree <code title={git.worktree_path}>{git.worktree_path}</code>
        </span>
      )}
    </div>
  );
}
