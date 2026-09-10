# PROJECT_BRIEF — PageCapture

## Purpose

PageCapture is a Chrome (Manifest V3) browser extension for taking screenshots of webpages:
the visible viewport and full scrolling pages, stitched into a single high-resolution PNG.

## Problem

Chrome's built-in screenshot capabilities (and the DevTools "Capture node" flow) are buried
or limited. A basic viewport screenshot cannot capture a webpage that extends beyond the
screen. Users doing documentation, QA, bug reporting, design review, tutorials, archiving,
and client feedback need one reliable "capture the whole page" action that produces a
correct, complete image and leaves the page usable afterwards.

## Target users

- QA engineers and developers attaching reproducible page evidence to bugs
- Technical writers producing documentation and tutorials
- Designers and product managers doing reviews
- Students and teachers capturing reference material
- Anyone archiving page state locally and privately

## Value proposition

- One click from the toolbar to a full-page PNG
- Correct stitching of long pages at native device resolution
- Local processing only: no account, no uploads, no backend, no analytics
- Minimal permissions (activeTab; no broad host access)

## Free-first philosophy

The complete everyday screenshot workflow (capture → preview → export) stays free.
No artificial limitations are designed into capture for future monetization.
Possible future paid features are advanced productivity/automation/collaboration
capabilities, not the core capture pipeline.

## V1 scope (Phase A)

- Capture visible viewport
- Capture full scrolling webpage (scroll, segment, stitch, restore page state)
- Preview page with zoom / fit-to-screen and image info
- PNG download; copy to clipboard where the browser permits
- Device pixel ratio handling; safe failure and page-state restoration
- Automated unit tests + automated headless end-to-end tests + manual test matrix

## Out of scope for V1

Editor (Phase B), clean-capture refinements (Phase C), selected-area capture, PDF/JPEG
export, and everything listed in REQUIREMENTS.md "Deferred".

> Scope note (2026-09-10): this section intentionally preserves the ORIGINAL V1
> baseline. Later milestones expanded it: Capture Area (Stage 9), the full
> screenshot editor (Stages 1–11), the Export menu with JPEG High/Medium/Compact
> (M-EXP1), and the Guide Creator. See ROADMAP.md for the delivered milestones;
> REQUIREMENTS.md is the current requirement ledger.

## Major constraints

- Chrome, Manifest V3, service-worker-based background
- No build step, no third-party dependencies, no bundler
- No backend/network calls; screenshots never leave the machine
- Least-privilege permissions; no broad host permissions in the shipping build

## Success criteria

1. On a difficult page > 10,000 CSS px tall, one full-page capture yields one correctly
   stitched full-resolution PNG, and the page is restored to its original state afterwards.
2. No gaps, seams, missing final sections, duplicate rows, scaling errors, or corruption.
3. All automated tests pass; remaining gaps are documented, not hidden.
