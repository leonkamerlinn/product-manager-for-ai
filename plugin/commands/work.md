---
description: Plan and implement this repository's Plan desk tasks, waiting for your approval
disable-model-invocation: true
---

Work through this repository's tasks in the product-management app, using its MCP tools (register_project, wait_for_activity and the rest).

Use the git repository's root folder name (run `basename "$(git rev-parse --show-toplevel)"`) as the project name.

1. Call register_project with the project name.
2. Loop:
   a. Call wait_for_activity(project). It returns at once when something needs you, in priority order.
   b. Handle the first item:
      - Feedback from the user: get_task, then submit_plan with the revised plan and a `changes` summary.
      - Plan accepted: start_implementation with your `branch` (and `worktree_path` if you use a git worktree), then implement exactly that plan. Call report_progress at milestones, with `commit_sha` once you have commits (it also tells you about other tasks that need you). When finished and verified, submit_for_review with what changed and how to test it, plus `pr_url` if you opened a pull request.
      - Queued draft: claim_task, read the task and its screenshots, investigate the code without editing anything, then submit_plan. Ask only questions you cannot safely decide yourself; give options and your recommendation for each.
   c. After submitting a plan, do not wait on it. Go back to (a) and plan other tasks while the user reviews.
3. Never implement anything before start_implementation succeeds. Never change a plan that is waiting for the user.
4. If an accepted plan must change mid-way, submit_plan a new revision and stop work on that task until it is accepted.
5. If wait_for_activity returns nothing 15 times in a row (about 25 minutes), stop and tell the user: "Nothing to do right now. Run /pm:work to resume."
