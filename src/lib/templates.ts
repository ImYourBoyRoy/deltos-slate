/**
 * Starting points for new documents. Plain Markdown that renders the same on
 * GitHub; `{{date}}` is the only placeholder and is filled in when the
 * document is created. Loaded with the New Document dialog, not at startup.
 */
export interface DocumentTemplate {
  id: string;
  title: string;
  detail: string;
  /** Suggested file name, without the extension. */
  fileName: string;
  source: string;
}

const TEMPLATES: readonly DocumentTemplate[] = [
  { id: 'blank', title: 'Blank', detail: 'An empty document', fileName: 'Untitled', source: '' },
  {
    id: 'readme', title: 'README', detail: 'Introduce a project', fileName: 'README',
    source: `# Project name

One sentence on what this does and who it is for.

## Features

- First thing it does well
- Second thing it does well

## Getting started

\`\`\`bash
git clone https://github.com/owner/project.git
cd project
\`\`\`

> [!NOTE]
> List anything that must be installed first.

## Usage

\`\`\`js
import { example } from 'project';
\`\`\`

## Contributing

Issues and pull requests are welcome.

## License

Name the license and link to the file.
`,
  },
  {
    id: 'meeting', title: 'Meeting notes', detail: 'Agenda, decisions and actions', fileName: 'Meeting {{date}}',
    source: `# Meeting: topic

**Date:** {{date}}
**Present:**

## Agenda

1.
2.

## Notes

## Decisions

-

## Actions

- [ ] Task (owner, due date)
`,
  },
  {
    id: 'daily', title: 'Daily note', detail: 'Plan and log one day', fileName: '{{date}}',
    source: `# {{date}}

## Today

- [ ]

## Notes

## Tomorrow

- [ ]
`,
  },
  {
    id: 'brief', title: 'Project brief', detail: 'Problem, goals, scope and risks', fileName: 'Project brief',
    source: `# Project brief: name

| Owner | Status | Updated |
| --- | --- | --- |
|  | Draft | {{date}} |

## Problem

What is wrong today, and for whom?

## Goals

- [ ] A result you can measure

## Not included

-

## Approach

\`\`\`mermaid
flowchart LR
  A[Today] --> B[First release] --> C[Goal]
\`\`\`

## Milestones

| Milestone | Date | Done when |
| --- | --- | --- |
|  |  |  |

## Risks

| Risk | Likelihood | What we will do |
| --- | --- | --- |
|  |  |  |
`,
  },
  {
    id: 'decision', title: 'Decision record', detail: 'Why something was chosen', fileName: 'Decision',
    source: `# Decision: title

- **Status:** Proposed
- **Date:** {{date}}

## Context

What makes this decision necessary?

## Options

| Option | For | Against |
| --- | --- | --- |
|  |  |  |

## Decision

We will …

## Consequences

What becomes easier, and what becomes harder?
`,
  },
  {
    id: 'howto', title: 'How-to guide', detail: 'Steps someone else can follow', fileName: 'How to',
    source: `# How to do the thing

What this gets you, and how long it takes.

## Before you start

- [ ] Access or tools you need

## Steps

1. Do the first thing.

   \`\`\`bash
   command --here
   \`\`\`

2. Check that it worked.

> [!WARNING]
> Say which step cannot be undone.

## If something goes wrong

<details>
<summary>The error you are most likely to see</summary>

What it means and how to fix it.

</details>
`,
  },
  {
    id: 'post', title: 'Blog post', detail: 'Front matter and an outline', fileName: 'Post',
    source: `---
title: Post title
date: {{date}}
description: One sentence for previews and search results
tags: []
draft: true
---

# Post title

Open with why the reader should care.

## The main idea

## An example

## What to do next
`,
  },
  {
    id: 'changelog', title: 'Changelog', detail: 'What changed in each release', fileName: 'CHANGELOG',
    source: `# Changelog

## [Unreleased]

### Added

-

### Changed

-

### Fixed

-

## [1.0.0] - {{date}}

First release.
`,
  },
  {
    id: 'bug', title: 'Bug report', detail: 'Steps, expected and actual', fileName: 'Bug report',
    source: `# Bug: short summary

## Steps to reproduce

1.
2.

## Expected

## Actual

\`\`\`text
Paste the error or log here
\`\`\`

## Environment

| | |
| --- | --- |
| Version |  |
| System |  |
`,
  },
  {
    id: 'status', title: 'Status update', detail: 'Done, next and blocked', fileName: 'Status {{date}}',
    source: `# Status: {{date}}

> [!TIP]
> Put the one thing people must know here.

## Done

-

## Next

-

## Blocked

- None
`,
  },
];

/** Local calendar date, sortable. */
export function isoDate(now: Date): string {
  const part = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`;
}

/** Every template with today's date filled in. */
export function documentTemplates(now = new Date()): DocumentTemplate[] {
  const fill = (text: string) => text.replaceAll('{{date}}', isoDate(now));
  return TEMPLATES.map((template) => ({ ...template, fileName: fill(template.fileName), source: fill(template.source) }));
}
