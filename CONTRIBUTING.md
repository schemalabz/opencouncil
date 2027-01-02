# Contributing to OpenCouncil

OpenCouncil operates an open contributor model where anyone is welcome to contribute towards development in the form of peer review, testing and patches. This document explains the practical process and guidelines for contributing

## Getting Started

Follow the [Development Setup guide in our README.md](./README.md#development-setup) to run the project on your machine. Every setup loads public data and test accounts: see the [Database Seeding Guide](./docs/database-seeding.md). To work on more than one branch at the same time, see [Git worktrees](./docs/docker-usage.md#git-worktrees).

The team shares Claude Code skills via the [`schemalabz/claude-plugins`](https://github.com/schemalabz/claude-plugins) marketplace — when you open the repo you'll be prompted to install them, or run `/plugin install workflow@schemalabz`.

## Contributor Workflow

Our development methodology is founded on a **co-creation partnership** between human contributors and AI. The human provides the creative leadership and strategic direction; the AI acts as a thinking partner and a powerful co-creator, automating the heavy lifting of planning and coding.

This workflow is designed to be flexible. A single contributor can take a task from start to finish, or different contributors can collaborate on separate steps. Anyone is welcome to initiate any part of the process.

### How We Plan Work

All work is tracked in GitHub Issues. Each issue has three issue fields: Stage, Priority and Pillar. The [`create-issue`](https://github.com/schemalabz/claude-plugins/blob/main/plugins/workflow/skills/create-issue/SKILL.md) skill of the team plugin defines the stages and what an issue contains at each stage. This document does not repeat it.

The PM triages each new issue. Only the PM sets an issue to Roadmap or Ready, or sets its priority.

**The roadmap** is the set of issues with Stage Roadmap or Ready, ordered by priority. A large goal is a short, general parent issue. Its sub-issues hold the specific work.

### How to Contribute: From Idea to Issue

- **To pick up work**: choose a Ready issue, and comment on it to have it assigned to you before you start. If a gate needs accounts or data that you do not have, say so in the comment.
- **When your plan or your code brings an [impact](#creating-the-pull-request) that the issue does not mention**: comment on the issue, and agree on it with us before you build that part.
- **To propose something new**: write the issue with the `create-issue` skill. It starts as Proposal.

### Planning

Write a plan with your AI assistant before you write code. Search for code that already does part of the work before you plan new code. Put the step with the largest unknown first. Each step of the plan names the gates that it answers. The plan is a working text: do not commit it. When the plan finds a gap in the issue, change the issue first.

### Implementation: AI Pair Programming

You build the change together with your AI assistant. You give the direction, review the code and test it. The pull request contains the code and the documentation that the change affects.

### Committing Patches

To maintain a clean and understandable project history, we follow best practices for creating commits. While our AI pair programmer assists in this process, the human contributor is the final reviewer responsible for the quality of each commit.

-   **Follow [Conventional Commits](https://www.conventionalcommits.org/):** All commit messages must use the Conventional Commits format. Scope is optional but encouraged (e.g., `feat(search):`, `fix(map):`).

-   **Keep Commits Atomic:** In general, commits should be atomic and diffs should be easy to read. For this reason, do not mix any formatting fixes or code moves with actual code changes.

-   **Ensure Commits are Hygienic:** Make sure each individual commit is hygienic: that it builds successfully on its own without warnings, errors, regressions, or test failures. This means tests must be updated in the same commit that changes the behavior.

-   **Write Clear Commit Messages:** The subject line should be under 72 characters, imperative mood, lowercase, no period. The body should explain **why** the change was made — the diff shows what. A single subject line is sufficient only if it is completely self-explanatory (e.g., `docs: fix typo in CONTRIBUTING.md`). Reference issues in the footer: `Closes #123`.

-   **No @mentions:** Please do not include any `@mentions` in commit messages.

### Updating a Branch

**New changes on a branch that has commits**:
When working on a branch with existing commits, new changes must be categorized:
- **Fixup commits** (`fixup! <original commit message>`): Changes that modify, improve, or clean up code introduced by an existing commit on the branch. Use the `fixup!` prefix with the exact original commit message so `git rebase -i --autosquash` can squash them automatically.
- **New commits**: Genuinely new functionality that doesn't belong to any existing commit.

Before creating commits, run `git log --oneline` to understand the branch's commit structure and decide which changes are fixups vs new commits. Stage files selectively to keep each commit focused.

**Before pushing**:
Never push `fixup!` commits to remote. Before any `git push`, check for fixup commits on the branch. If any exist, squash them into their targets using interactive rebase with `--autosquash`. Determine the correct base ref dynamically (e.g., `git merge-base HEAD @{upstream}`) — don't hardcode `main` or a specific remote name. After a squash, update the commit message, so that it reads as one coherent message and not as a list of the interim commits.

**Rebase, do not merge `main`**:
Rebase your branch on top of `main` before the merge. Do not merge `main` into your branch. Merge commits then contain no code changes, which makes the history easy to audit.

**Force pushes**:
A squash or a rebase of a pushed branch needs a force push. Use `git push --force-with-lease`, never `--force`: it stops when somebody else pushed to the branch after your last fetch. Never force-push `main`.

**How a pull request is merged**:
A branch with separate, atomic commits gets a merge commit, so that the history keeps them. A branch with one concern, or with incremental commits, is squashed into one commit.

### Creating the Pull Request

Once your code and documentation changes are complete, you are ready to submit a Pull Request. Please follow these guidelines to ensure a smooth review process.

1.  **Branch Naming:** Create a descriptive branch name.
    -   Examples: `feature/transcript-tags`, `fix/login-bug`.
2.  **PR Title:** Write a clear and concise title that summarizes the change.
3.  **Link to the Issue:** In the PR description, include the phrase `Closes #[issue_number]` to automatically link your PR to the GitHub Issue that it resolves.
4.  **PR Description:** A good description is vital for reviewers. Write a comprehensive one — your AI assistant can help. If your change starts new processing of personal data, add a `## Privacy` section: the comment at the top of `src/app/[locale]/(other)/privacy/page.tsx` says when and what to write.
5.  **Impact:** The PR description has an `## Impact` section. It names each of these that the change brings, with one line on what changes in the normal case. Write "None" if there are none.
    -   Cost or traffic on an outside service
    -   New credentials or settings
    -   A new dependency
    -   A database change, or deleted data
    -   Personal data, or a change to who can see or do something
    -   A change to a public API
    -   A job that runs in production
    -   A change that needs both repos (this one and [`opencouncil-tasks`](https://github.com/schemalabz/opencouncil-tasks)), and the order to deploy them
    -   A new screen or interaction
6.  **Gate evidence:** When the issue has a `## Gates` section, the PR description has a `## Gate evidence` section with one line for each gate: `- G1: <evidence>`. Write `pending` for a gate that has no evidence yet. A link to the preview is not evidence, because the preview goes away. Do not change a gate in the PR: when a gate is wrong or cannot be met, the issue changes first. These points apply to every PR, also when the issue has no gates:
    -   **Run it in the app**, on your machine. List each page, route, task or command that reaches the changed code, and say which ones you ran. A demo page or a mock can help to explain, but it does not show that the app works. The [seeding guide](./docs/database-seeding.md#fixtures) says how to get test accounts and data.
    -   **Test your evidence.** Ask: would this look different if the change were broken? If not, it is not evidence yet.
    -   **Say what is not proven**, and why: a gate that is still `pending`, a part that only a mock covers, or a place that you did not run.
7.  **Draft PRs:** If your work is still in progress but you'd like to get early feedback, please open a "Draft" Pull Request.

### Updating a Pull Request

**After every push**:
After every push to a branch with an open PR (except the initial push that creates the PR), add a comment explaining what changed. This helps reviewers track progress across revisions.

For force pushes, capture the old/new SHAs from the `git push` output and include a comparison link:
```
I [force-pushed](<https://github.com/{upstream-owner}/{repo}/compare/{OLD}..{NEW}>) to <reason>:

- <change 1>
- <change 2>
```
Use the upstream repo URL (where the PR lives, not the fork), two dots (`..`), and full 40-character SHAs. For regular pushes, reference the new commits directly.

Prefer describing changes from your working context when available. Fall back to diffing SHAs only when you lack context (e.g., pushing work from a previous session).

A rebase that leaves the diff of the PR unchanged still needs the comment. GitHub's force-push event records the new head only, so the thread holds no link from the old head to the new head. Report the compare link and the reason on one line. Omit the change list.

**Other comments on your own pull request**:
The push comment above is always necessary. This rule covers comments on a pull request that you opened. It does not restrict a review of another pull request, and it does not restrict a new issue. Post any other comment on your own pull request only when the comment does one of these things:
- The comment resolves a question that a reviewer asked.
- The comment reports a blocker.
- The comment explains why you did not apply a suggestion.

Do not narrate each step. Do not repeat what the diff already shows.
