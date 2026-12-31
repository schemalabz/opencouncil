# Documentation

## System Understanding

Start here to build a mental model of how OpenCouncil works.

- **[infrastructure.md](./infrastructure.md)** — Deployment topology: which branch deploys where, how environments and databases connect and how they are backed up, known limitations. Includes a visual diagram of the full system.
- **[task-architecture.md](./task-architecture.md)** — How the async task system works: the callback flow between this app and the opencouncil-tasks server, task lifecycle, handler registry pattern, and how to add new task types.
- **[pricing-system.md](./pricing-system.md)** — Centralized pricing configuration, calculation logic, and immutability guarantees.
- **[auth.prd.md](./auth.prd.md)** — Who can edit what: the roles and the scopes of a grant, who invites whom, the Team tab, the lifecycle of an invite, and what the deletion of an account leaves.

## Local Development

How to get the app running on your machine.

- **[../README.md](../README.md)** — Quick start: prerequisites, Docker setup, manual setup
- **[nix-usage.md](./nix-usage.md)** — Nix/flakes dev environment with process-compose TUI, local DB modes (Nix, Docker, remote, external), mobile preview
- **[docker-usage.md](./docker-usage.md)** — Docker-based setup, multi-instance support, port allocation for worktrees
- **[environment-variables.md](./environment-variables.md)** — Complete reference for all environment variables, organized by category, with the `@t3-oss/env-nextjs` validation pattern
- **[database-seeding.md](./database-seeding.md)** — How seed data is generated and consumed, entity dependency ordering, test user setup

## Feature Guides

Deep dives into specific features — architecture, data flow, and implementation details.

- **[guides/meeting-lifecycle.md](./guides/meeting-lifecycle.md)** — The complete meeting pipeline from agenda PDF to searchable, summarized page. Processing stages, status tracking, and the task orchestration behind it.
- **[guides/decision-linking.md](./guides/decision-linking.md)** — How a decision gets linked to its agenda item: who can do what, and what the system does after each change
- **[guides/meeting-documents.md](./guides/meeting-documents.md)** — After the meeting: the πίνακας αποφάσεων, the transcript and the minutes. Who does what, in which order, and which source counts for each fact.
- **[guides/meeting-minutes.md](./guides/meeting-minutes.md)** — How attendance and votes are derived from the decision documents and from the entry of the council office, and the rules of the minutes send.
- **[../elasticsearch/README.md](../elasticsearch/README.md)** — Search: the hybrid query, and how PGSync copies PostgreSQL rows to Elasticsearch. It lists the changes that sync live, the rules for `schema.json` and `views.sql`, and the deployment of a schema change.
- **[guides/editing-interface.md](./guides/editing-interface.md)** — Transcript editing mode: lifecycle, keyboard shortcuts, speaker management, timestamp adjustment
- **[guides/consultations.md](./guides/consultations.md)** — Public consultation feature: regulation viewer, comments, geo-editor, JSON schema
- **[guides/meeting-highlights.md](./guides/meeting-highlights.md)** — Video highlight generation: multi-page flow, video formats (16:9, 9:16), rendering
- **Subject images** — One AI-generated illustration per subject. Start at [`src/lib/subjectImages.ts`](../src/lib/subjectImages.ts), which wires the library `packages/subject-images` to the app. The image route, the `processAgenda` and `summarize` result handlers, and `scripts/backfill-subject-images.ts` call it. The variables are in [environment-variables.md](./environment-variables.md).
- **[guides/og-images.md](./guides/og-images.md)** — Open Graph and story images: the shared frame, where each image renders, how pictures reach the renderer
- **[guides/qr-campaigns.md](./guides/qr-campaigns.md)** — QR code redirect system with UTM tracking and analytics
- **[guides/embed-widgets.md](./guides/embed-widgets.md)** — Iframe widgets for external sites: the meetings, hot subjects and meeting summary widgets, their params, theming, caching and the configurator
- **[guides/serbian-localization.md](./guides/serbian-localization.md)** — Serbian dual-script support: Cyrillic-canonical catalogs, generated Latin, render-time transliteration, glossary, and the native-review workflow gating the serbia realm launch
- **[notifications.prd.md](./notifications.prd.md)** — Notifications: matching subjects to preferences, email deliveries, admin approval, the signup flow, the profile switch
- **[../services/notis/README.md](../services/notis/README.md)** — Νότης, the WhatsApp agent: enrollment, wakes, templates, support requests to the team, and the subscriptions API the main app calls
- **[bird-setup.md](./bird-setup.md)** — Bird (WhatsApp + SMS): workspace, channels, webhook secret, and the Notis webhook subscription

## Operations & Infrastructure

Procedures for working with the deployed environments.

- **[guides/preview-deployments.md](./guides/preview-deployments.md)** — Automated per-PR preview environments: GitHub Actions flow, NixOS droplet, port mapping, Caddy config
- **[guides/cachix-setup.md](./guides/cachix-setup.md)** — Nix binary cache configuration for preview deployment builds
- **[admin-alerts.md](./admin-alerts.md)** — The categories of the Discord alerts, which channel each alert reaches, and the webhook setup
- **[guides/public-work-limits.md](./guides/public-work-limits.md)** — Limits on public entry points that reach paid services: the caps per client, the shared daily budgets, and the five questions for a new public entry point
- **[google-calendar-setup.md](./google-calendar-setup.md)** — OAuth 2.0 setup for Google Calendar integration

## Design & Frontend

Visual identity and component library.

- **[style.md](./style.md)** — Brand identity, color system, party colors, animation patterns (Framer Motion), text styling conventions
- **[ui-components-guide.md](./ui-components-guide.md)** — UI primitives from `src/components/ui/`: Card, Table, Button, Input, Select, Dialog, Toast, Sidebar

## Meta

- **[guides/framework.md](./guides/framework.md)** — Template for writing feature documentation: defines the expected structure (concept, overview, sequence diagrams, business rules)
