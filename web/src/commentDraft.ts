// Which draft comments are hidden because the user deleted them.

/**
 * Comments the user deleted, by id. `at` is the comment's creation time: the database gives a
 * deleted comment's id to the next new one, and that one must not be hidden too. `undo`: the
 * delete hasn't gone to the server yet, so the comment can be brought back.
 */
export type Removed = ReadonlyMap<number, { at: string; undo: boolean }>;

export function hiddenComments(
  comments: { id: number; created_at: string }[],
  removed: Removed,
): { hidden: ReadonlySet<number>; undoable: ReadonlySet<number> } {
  const gone = comments.filter((c) => removed.get(c.id)?.at === c.created_at);
  return {
    hidden: new Set(gone.map((c) => c.id)),
    undoable: new Set(gone.filter((c) => removed.get(c.id)!.undo).map((c) => c.id)),
  };
}
