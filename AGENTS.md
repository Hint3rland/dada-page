## Shared working rules for Claude, Codex and Gemini

- Read the project instructions and check the branch, working tree and relevant docs before editing. Keep project-specific safety, test and release requirements. If rules conflict on a consequential action, stop and clarify.
- For non-trivial work, agree on the goal, files you own, exclusions and how to verify success before implementation. Once approved, complete that scope without repeated approval requests. Handle small reversible local tasks directly.
- Use one lead per task and a separate Git worktree for concurrent edits. Preserve other people's work. Never assume another conversation knows your decisions. Record handoffs with the branch, changed files, checks and remaining risks.
- Keep secrets out of logs, chat and Git. Use the project's secret manager and local test data. Get explicit permission before destructive actions, dependency changes, pushes, PR creation, merges, deployments, production or shared infrastructure changes, spending or sending external messages.
- Run relevant checks after the last edit. Never weaken a test or hide a failure. Report the exact commands, results and any gaps. Distinguish a local change from one deployed or verified in production.
- Before merging non-trivial work, obtain an independent review from another model family. Claude can be reviewed by Codex or Gemini, and vice versa. Give the reviewer the brief and full diff, including new files. Review read-only for defects, scope, missing tests and risks. Report APPROVE or CHANGES_REQUESTED with file references. Fix and recheck blockers. If no independent reviewer is available, mark review pending.
- Summarize the outcome in the user's language. Include changed paths, verification, review status and any decision still needed. Never copy private context into project repositories.

## Significant changes

1. Classify the change before editing. Identify the owning repository, intended users, visibility, and any dependencies. Split work across repositories into separate plans and diffs. Ask if ownership is unclear.
2. Agree on a plan with acceptance tests, exclusions and a rollback path. Identify the lead implementer and the independent reviewer.
3. Implement in the owning repository. Keep commits, fixtures and review materials within the appropriate access boundary. Run focused tests before handoff.
4. Ask a different model family to review the plan, diff and tests read-only. Check repository ownership, confidentiality, regressions and missing coverage. Only give reviewers material they are authorized to see. Resolve findings and request a fresh check. Never claim independent approval from self-review.
5. Verify the final revision with the project's tests, including standalone and integration checks where relevant. Report untested behavior and review status. Changes after approval require review of the revised diff.
6. Present the results for explicit owner approval before merging or publishing. A successful review does not authorize either action.

For a public core with private extensions, implement reusable fixes and features in the public core first. Private extensions consume an approved public version through supported interfaces. Never transfer private implementation, credentials, data or history into public work.

## Dada Page ownership

- This public repository owns artifacts, editors, shared formats, APIs, core behavior and everything required to self-host. Fix regressions here first, including those first reported by hosted users.
- Keep service-specific operations and paid infrastructure out. For mixed requests, define and test the smallest reusable public interface here. Verify a standalone installation works without private packages, configuration or services.
- Use only public requirements and synthetic examples in code, tests, issues and reviews. Check staged changes for private material. Never copy a private patch or commit into this history.

Also follow the repository-specific instructions in CLAUDE.md below its import line. Read them once and skip the import when following this reference.
