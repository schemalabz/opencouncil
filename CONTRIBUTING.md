# Contributing to OpenCouncil

OpenCouncil operates an open contributor model where anyone is welcome to contribute towards development in the form of peer review, testing and patches. This document explains the practical process and guidelines for contributing

## Getting Started

To get started with development, you'll need to set up the project on your local machine. The main `README.md` file contains detailed, up-to-date instructions for this process. We recommend you follow that guide before proceeding.

> [!TIP]
> Please follow the [Development Setup guide in our README.md](./README.md#development-setup) to get your environment up and running.

The team shares Claude Code skills via the [`schemalabz/claude-plugins`](https://github.com/schemalabz/claude-plugins) marketplace — when you open the repo you'll be prompted to install them, or run `/plugin install workflow@schemalabz`.

### Database & Development Tools

The database is automatically seeded with sample data and test users during setup. The seed data provides a realistic development environment while excluding sensitive information.

On the first run, every setup (Nix, Docker, or `npm run db:deploy:seed` by hand) loads the latest published seed artifact: the public content of production, refreshed by the team. When it cannot load the artifact, it stops and says what to do.

For detailed information about database seeding and test user management, see [Database Seeding Guide](./docs/database-seeding.md).

### Working with Multiple Features Simultaneously

When collaborating with AI co-pilots on multiple features or bug fixes in parallel, git worktrees provide an efficient workflow. Each worktree is a separate working directory linked to the same repository, allowing you to work on multiple branches without switching contexts.

```bash
# Create a new branch from main and set up a worktree for it
git worktree add -b feature-branch-name ../opencouncil-feature-name main

# Open a new terminal/IDE window in the worktree directory
# Then start the development environment
cd ../opencouncil-feature-name
./run.sh  # Automatically uses available ports (e.g., 3001, 5556, 5433)
```

Our Docker setup automatically detects if ports are in use and allocates the next available ports, making it seamless to run multiple instances simultaneously. Open each worktree in a separate terminal or IDE window to work on multiple features in parallel. This allows you to:
- Keep your main development environment running while testing features in isolation
- Work with AI co-pilots on multiple issues concurrently in different windows
- Quickly switch between different features without stopping and restarting services

#### Cleaning Up After Feature Completion

Once your feature is complete and merged, clean up the worktree to free up disk space and keep your workspace organized. Each worktree creates its own set of Docker containers, so you need to clean those up first.

```bash
# 1. Clean up Docker resources from inside the worktree
cd ../opencouncil-feature-name
./run.sh --clean

# 2. Navigate back and remove the worktree
cd ../opencouncil
git worktree remove ../opencouncil-feature-name

# 3. Delete the branch if it's been merged
git branch -d feature-branch-name
```

The `./run.sh --clean` command automatically detects and cleans up all Docker resources (containers, volumes, networks) specific to that worktree, ensuring nothing is left behind. The command works safely even if containers aren't currently running.

For more details on Docker configuration, see [`docs/docker-usage.md`](./docs/docker-usage.md).

## Contributor Workflow

Our development methodology is founded on a **co-creation partnership** between human contributors and AI. The human provides the creative leadership and strategic direction; the AI acts as a thinking partner and a powerful co-creator, automating the heavy lifting of planning and coding.

This workflow is designed to be flexible. A single contributor can take a task from start to finish, or different contributors can collaborate on separate steps. Anyone is welcome to initiate any part of the process.

### How We Plan Work

All work is tracked in GitHub Issues. Each issue has three issue fields:

- **Stage** tells you if we want the issue and if you can start it.
  - **Proposal**: somebody filed it. Nobody decided yet. This is the default.
  - **Roadmap**: a maintainer accepted it. It is not specified enough to start.
  - **Ready**: a maintainer says to start it. Pick your work from here.
- **Priority**: P1 (highest) to P4. Only Roadmap and Ready issues have a priority.
- **Pillar**: the goal that the issue serves: Safety + i18n readiness, User Facing Product + Growth, Backoffice Stickiness, Fast Operations, or Infra + Dev.

Only the product leads (Christos and Andreas) set an issue to Roadmap or Ready, or set its priority.

**The roadmap** is the set of issues with Stage Roadmap or Ready, ordered by priority. A large goal is a short, general parent issue. Its sub-issues hold the specific work.

**Triage** happens in the weekly team meeting. We move new Proposal issues to Roadmap, to Ready, or close them. Then we pick the next work from the Ready issues with the highest priority.

### How to Contribute: From Idea to Issue

- **To pick up work**: choose a Ready issue. Comment on it before you start, so that two people do not do the same work.
- **To propose something new**: open an issue. It starts as Proposal. A product lead triages it.

Write the issue with an AI assistant. The assistant helps you clarify the idea, link it to the relevant architectural guide, and write a clear description.

### Collaborative Planning: The PRD

This step is most useful for complex features or changes. A well-defined GitHub Issue is expanded into a detailed, actionable plan called a Product Requirements Document (PRD). This is a co-creation process where a contributor acts as the creative lead and an AI co-pilot serves as a co-creator.

1.  A contributor selects a GitHub Issue.
2.  Working with an AI assistant and providing the Issue content, they begin drafting the PRD.
3.  The AI reads the Issue, the linked Architectural Guide, and proactively gathers context from the codebase.
4.  The AI drafts a complete PRD, and the human-AI team iterates on it until the plan is solid.

### Implementation: AI Pair Programming

With a plan from a PRD or a simple Issue, the next step is to translate it into production-ready code and documentation. This is done collaboratively, with a human developer acting as the lead/reviewer and an AI pair programmer assisting with implementation.

1.  With a finalized plan, the developer pairs with their AI assistant to implement it.
2.  The AI proposes a technical strategy, and together they tackle the implementation file-by-file.
3.  The AI writes the code, the human reviews, provides direction, and tests.
4.  As the final step, they collaboratively update any relevant Architectural Guide.
5.  The final Pull Request contains both the new code and the updated documentation.

### Committing Patches

To maintain a clean and understandable project history, we follow best practices for creating commits. While our AI pair programmer assists in this process, the human contributor is the final reviewer responsible for the quality of each commit.

-   **Follow [Conventional Commits](https://www.conventionalcommits.org/):** All commit messages must use the Conventional Commits format. Scope is optional but encouraged (e.g., `feat(search):`, `fix(map):`).

-   **Keep Commits Atomic:** In general, commits should be atomic and diffs should be easy to read. For this reason, do not mix any formatting fixes or code moves with actual code changes.

-   **Ensure Commits are Hygienic:** Make sure each individual commit is hygienic: that it builds successfully on its own without warnings, errors, regressions, or test failures. This means tests must be updated in the same commit that changes the behavior.

-   **Write Clear Commit Messages:** The subject line should be under 72 characters, imperative mood, lowercase, no period. The body should explain **why** the change was made — the diff shows what. A single subject line is sufficient only if it is completely self-explanatory (e.g., `docs: fix typo in CONTRIBUTING.md`). Reference issues in the footer: `Closes #123`.

-   **No @mentions:** Please do not include any `@mentions` in commit messages.

### Squashing Commits

If your pull request contains small, incremental, or "fixup" commits (commits that change the same line of code repeatedly), you may be asked to [squash](https://git-scm.com/docs/git-rebase#_interactive_mode) your commits. This makes the history easier to read and understand. The basic squashing workflow is shown below.

```bash
git checkout your_branch_name
git rebase -i HEAD~n
# n is normally the number of commits in the pull request.
# Set commits from 'pick' to 'squash' (or other actions as needed), save and quit.
# On the next screen, edit/refine commit messages.
# Save and quit.
git push -f # (force push to GitHub)
```

Please update the resulting commit message, if needed. It should read as a coherent message. In most cases, this means not just listing the interim commits.

If your change contains a merge commit, the above workflow may not work and you will need to remove the merge commit first. See the next section for details on how to rebase.


### Rebasing Changes

Before your pull request can be merged, it needs to be up-to-date with the `main` branch. Instead of merging the `main` branch into your feature branch, we prefer that you [rebase](https://git-scm.com/docs/git-rebase) your branch on top of `main`. This creates a clean git history, where code changes are only made in non-merge commits. This simplifies auditability because merge commits can be assumed to not contain arbitrary code changes. The basic rebasing workflow is shown below.

```bash
git checkout your_branch_name
git fetch origin
git rebase origin/main
# If conflicts arise, resolve them, stage the resolved files, and continue with:
# git rebase --continue
# Repeat until rebase is complete.
git push -f # (force push to GitHub)
```

### Creating the Pull Request

Once your code and documentation changes are complete, you are ready to submit a Pull Request. Please follow these guidelines to ensure a smooth review process.

1.  **Branch Naming:** Create a descriptive branch name.
    -   Examples: `feature/transcript-tags`, `fix/login-bug`.
    -   If your Pull Request is based on a PRD, name your branch after the PRD file (e.g., `add-review-flag-to-utterances`) for a clear link between the plan and implementation.
2.  **PR Title:** Write a clear and concise title that summarizes the change.
3.  **Link to the Issue:** In the PR description, include the phrase `Closes #[issue_number]` to automatically link your PR to the GitHub Issue that it resolves.
4.  **PR Description:** A good description is vital for reviewers. Write a comprehensive one — your AI assistant can help. If your change starts new processing of personal data, add a `## Privacy` section: the comment at the top of `src/app/[locale]/(other)/privacy/page.tsx` says when and what to write.
5.  **Draft PRs:** If your work is still in progress but you'd like to get early feedback, please open a "Draft" Pull Request.
