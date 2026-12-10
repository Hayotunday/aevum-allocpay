---
name: "AllocPay — Terracotta Ledger"
description: "An institutional-grade, light-mode Web3 treasury design system pairing warm parchment surfaces with burnt terracotta authority and deep teal semantic clarity."
---

## Overview

AllocPay is a stablecoin treasury (`tUSD8`) with on-chain virtual spending budgets and policy-bound AI agent execution. The interface avoids dark-mode crypto clichés in favor of a warm, daylight-first financial ledger aesthetic: calm, verifiable, and authoritative. Every balance, policy cap, and agent permission is legible at a glance, with progressive disclosure for technical contract details.

- **Audience:** Treasury owners, finance leads, and Web3 operators managing multi-budget stablecoin vaults and autonomous AI payment agents.
- **Design Style:** Modern institutional ledger — tonal warm parchment surfaces, crisp 1px structural outlines, tabular numerals, and restrained terracotta & teal accents.

## Colors

The palette anchors on a warm parchment ground (`#FBF9F6`), deep terracotta primary (`#781F00` / `#9A3412`), and deep teal secondary (`#006A63`) for active/verified states. Semantic status colors are reserved strictly for on-chain states (active, paused, expired, pending review, or rejected).

- **Primary:** Terracotta — primary actions (Deposit, Create Budget, Authorize Agent, Execute Payment) and active navigation indicators.
- **Secondary:** Deep Teal — verified merchants, active agent authorization, and gasless/settled confirmations.
- **Neutral Surfaces:** Warm parchment tiers stepping outward from `#FFFFFF` (lowest/cards) to `#F5F3F0` (low) and `#EFEEEB` (container).

```yaml
colors:
  success: "#146C2E"
  on-success: "#FFFFFF"
  success-container: "#D3F2D8"
  on-success-container: "#0B461B"
  warning: "#8C4A00"
  on-warning: "#FFFFFF"
  warning-container: "#FFDFC0"
  on-warning-container: "#5C2E00"
  light:
    primary: "#781F00"
    on-primary: "#FFFFFF"
    primary-container: "#9A3412"
    on-primary-container: "#FFEDE8"
    secondary: "#006A63"
    on-secondary: "#FFFFFF"
    secondary-container: "#99EFE5"
    on-secondary-container: "#003733"
    tertiary: "#004172"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#D2E4FF"
    on-tertiary-container: "#001C37"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FBF9F6"
    on-background: "#1B1C1A"
    surface: "#FBF9F6"
    surface-dim: "#DBDAD7"
    surface-bright: "#FFFFFF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F5F3F0"
    surface-container: "#EFEEEB"
    surface-container-high: "#EAE8E5"
    surface-container-highest: "#E4E2DF"
    on-surface: "#1B1C1A"
    surface-variant: "#FCDCD3"
    on-surface-variant: "#57423C"
    outline: "#8B716A"
    outline-variant: "#E4E2DF"
    inverse-surface: "#30312F"
    inverse-on-surface: "#F2F0ED"
    inverse-primary: "#FFB59F"
  dark:
    primary: "#FFB59F"
    on-primary: "#5F1600"
    primary-container: "#9A3412"
    on-primary-container: "#FFBDA9"
    secondary: "#80D5CB"
    on-secondary: "#003733"
    secondary-container: "#007068"
    on-secondary-container: "#9AF0E5"
    tertiary: "#A0CAFF"
    on-tertiary: "#003259"
    tertiary-container: "#005999"
    on-tertiary-container: "#ABCFFF"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#131412"
    on-background: "#E4E2DF"
    surface: "#131412"
    surface-dim: "#131412"
    surface-bright: "#393938"
    surface-container-lowest: "#0E0E0D"
    surface-container-low: "#1B1C1A"
    surface-container: "#1F201E"
    surface-container-high: "#2A2A28"
    surface-container-highest: "#343533"
    on-surface: "#E4E2DF"
    surface-variant: "#57423C"
    on-surface-variant: "#DEC0B7"
    outline: "#A68B83"
    outline-variant: "#57423C"
    inverse-surface: "#E4E2DF"
    inverse-on-surface: "#30312F"
    inverse-primary: "#A53C19"
```

## Typography

**Outfit** provides geometric precision for display balances and page headings. **Geist** handles all body copy, form labels, and controls with clean neo-grotesque legibility. **Geist Mono** renders wallet addresses, vault contracts, transaction hashes, and tabular `tUSD8` amounts.

```yaml
typography:
  display-lg:
    fontFamily: "Outfit"
    fontSize: 40px
    fontWeight: 600
    lineHeight: 48px
    letterSpacing: -0.75px
  display-lg-mobile:
    fontFamily: "Outfit"
    fontSize: 30px
    fontWeight: 600
    lineHeight: 36px
    letterSpacing: -0.5px
  headline-lg:
    fontFamily: "Outfit"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.4px
  headline-md:
    fontFamily: "Outfit"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.25px
  headline-sm:
    fontFamily: "Outfit"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.15px
  title-md:
    fontFamily: "Geist"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Geist"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Geist"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Geist"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Geist"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0px
  label-md:
    fontFamily: "Geist"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Geist"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.25px
  mono-md:
    fontFamily: "Geist Mono"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Geist Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Desktop uses a **Fixed-Max-Width 12-column grid** (`max-w-7xl`, 1280px) with a persistent top utility bar (brand, primary/secondary nav, network selector, active vault pill, and connected wallet) and an asymmetric 2-column workspace split (`7:5` or `8:4`) for primary actions on the left and live ledger/inspector on the right. Mobile collapses to a single-column fluid layout (`16px` page margin) with a compact top header (vault + network badge) and a fixed bottom navigation bar for `Treasury`, `Budgets`, `AI Agent`, and `More`.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 40px
  page-margin: 24px
```

## Elevation & Depth

Hierarchy relies on **tonal surface stepping** and **1px hairline borders** (`outline-variant`) rather than drop shadows. Primary cards sit on `surface-container-lowest` (`#FFFFFF`) over the warm parchment `surface` (`#FBF9F6`). Soft ambient shadows are reserved exclusively for floating drawers, dropdown menus, and confirmation modals.

## Shapes

Cards and inspector panels use `12px` (`md`) or `16px` (`lg`) corners; interactive buttons, inputs, and segmented controls use `8px` (`DEFAULT`); status badges and vault pills use `9999px` (`full`).

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  xl: 24px
  full: 9999px
```

## Motion & Micro-interaction

Motion is crisp and ledger-like. Button and tab transitions land in `100ms`; inspector drawers and modal sheets enter in `220ms` with a decelerating curve and exit in `150ms`. Nothing loops or pulses unless representing an active on-chain transaction confirmation.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, verifiable, institutional. Avoid hype or vague Web3 slang.
- **Capitalisation:** Sentence case for headings, buttons, and labels.
- **Terminology:** Use **Treasury** (the main holder of user funds), **Vault** or **Spending vault** (virtual on-chain spending account), **Unallocated** (available treasury funds), **AI Agent** (policy-bound payment proposer/executor), and **tUSD8** (the stablecoin unit).
- **Action labels:** Verb + outcome (`Deposit tUSD8`, `Create budget`, `Authorize agent`, `Approve & execute`).
- **Numbers & addresses:** Always `tabular-nums` with 2 decimal places for `tUSD8` (`12,450.00 tUSD8`) and truncated `0x71C...9A4B` in `mono-md`.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`

# Pages

These are the figma design of allocpay frontend

- **home page** → `./Home — Desktop.png`
- **treasury page** → `./Treasury — Desktop.png`
- **vault page** → `./Spending Vaults — Desktop.png`
- **agent page** → `./AI Agent — Desktop.png`
- **merchant page** → `./Merchants — Desktop.png`
- **merchant approval page** → `./Merchant Approval (Admin) — Desktop.png`
- **activity page** → `./Activity — Desktop.png`
