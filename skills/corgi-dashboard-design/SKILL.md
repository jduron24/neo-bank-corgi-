---
name: corgi-dashboard-design
description: Apply the Corgi Banking orange theme and dashboard layout reference to this project's owner-facing UI while keeping live banking data and workflows intact.
---

# Corgi dashboard design

Use [the dashboard reference](assets/dashboard-reference.png) when creating or revising owner-facing banking screens in this repository. The reference establishes layout, not colors, banking data or product requirements; colors follow the palette below.

## Design language

The app uses the Corgi brand palette from corgi.insure, presented as the Corgi Banking product. Colors are defined as variables at the top of `src/app/globals.css`; use them instead of new hex values.

- Accent: Corgi orange `--accent` `#ff5c00`, hover `--accent-hover` `#ff7d33`, pressed `--accent-active` `#ff9d66`. Use solid orange for primary buttons, selected states, focus rings, and the active navigation item. For orange text on white, use `--accent-strong` `#cc4a00` so it stays readable.
- Tints: `--accent-tint` `#ffdecc` for pills and tags, `--accent-wash` `#fff4ed` for selected rows and cards.
- Neutrals: warm page background `--page` `#f5f2ee`, white canvas, ink `--ink` `#191919`, body text `#4a4a4a`, muted `#7b7b7b`, lines `#e1e1e1`, `#e8e8e8` and `#ededed`, fields `#f9f9f9`.
- Frame the white dashboard canvas on the warm page background, beside a narrow near-black (`#191919`) navigation rail.
- Lead with a personal greeting and a large available balance. Place an orange virtual-card illustration and compact account summaries below it.
- Use a quieter right column for the owner's profile and a small data-backed spending summary.
- Show recent transactions in a compact list with clear amounts, timestamps, and status. Keep the layout useful on narrow screens by turning the rail into a horizontal navigation row and stacking columns.
- Operations and reconciliation pages use the same palette as the owner screens.
- Keep status colors semantic and distinct from the accent: green for completed, amber for pending, crimson for failed or returned.
- Do not copy Corgi's logo artwork unless the official asset is provided. Use the "Corgi Banking" wordmark text.

## Banking invariants

- Read balances, holds, cards, payments, and transactions from existing services. Never copy the screenshot's names, amounts, card number, chart values, or dates into the product.
- Show only a virtual card's safe metadata, such as brand and last four digits. Never display or store full credentials.
- Keep recorded, available, pending inbound, pending outbound, and authorization holds distinct. Preserve the existing sign-in, deposit, Plaid, Stripe, and operations actions and their permission boundaries.
- Label sandbox actions plainly. Make pending, completed, returned, and failed states distinguishable through text as well as color.
- Reuse the current Next.js components and styling approach. Before editing Next.js code, read the relevant installed docs in `node_modules/next/dist/docs/` as required by `AGENTS.md`.

## Review

Compare the rendered owner dashboard with the reference at desktop and mobile widths. Confirm that real values are shown, forms and navigation still work, and the project passes lint, TypeScript, and build checks.
