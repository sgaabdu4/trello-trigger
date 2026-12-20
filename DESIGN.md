---

colors: { bg: "#f8f7f4", surface: "#ffffff", subtle: "#f3f2ee", track: "#e6e3db", border: "#e7e5de", borderStrong: "#d5d2c8", ink: "#141413", inkSecondary: "#62605b", inkMuted: "#96938b", checkingFg: "#1d4ed8", checkingBg: "#eef3ff", checkingRing: "#d6e2ff", checkingBorder: "#c5d6fc", workingFg: "#b45309", workingBg: "#fef7e6", workingRing: "#fde6b1", workingBorder: "#f7da95", waitingFg: "#6d28d9", waitingBg: "#f4f0ff", waitingBorder: "#dcd0fe", doneFg: "#15803d", doneBg: "#edfbf2", doneBorder: "#b6ebc8", errorFg: "#b91c1c", errorBg: "#fef2f2", errorBorder: "#f8c8c8" }
rounded: { md: 12px, lg: 20px }
spacing: { sm: 8px, md: 12px, lg: 18px, xl: 20px }
layout: { content_max: 540px, list: card, detail: dialog, form: dialog }
---

# Design (`trello-trigger`)

## Overview

Board Check uses a calm, strictly flat, light-mode aesthetic inspired by clean utility tools—warm paper background (`#F8F7F4`), crisp white cards (`#FFFFFF`), muted warm borders (`#E7E5DE`), and dark ink (`#141413`). Design tokens live in `public/ui/tokens.css`, and the shared inventory is tracked in [UI-LIBRARY.md](UI-LIBRARY.md). Every asset conforms to strict CSP (`style-src 'self'`) with zero inline `style=` attributes and zero CSS or SVG gradients.

## Components

- **Top bar:** Static brand mark (`Board Check`) and an optional PWA **Install app** pill button shown only when the browser exposes `beforeinstallprompt`.
- **Project card:** Static project logo (`38×38`, rounded), project title, live elapsed timer (tabular numerals, blinking colon only while busy), status pill (`Idle`, `Checking`, `Working`, `Waiting on …`, `Done`, `Offline`), optional 3-step connected flow (`Check → Work → Done`) shown only during active/finished states, and primary/secondary tactile action buttons (**Start Check** / **Open Trello**).
- **Quiet footer:** Single low-contrast borderless line showing SSE connection dot, email status, optional **Test email**, **Browser alert**, owner-only **Manage**, and **Sign out** links.
- **Owner Manage sheet:** Flat modal listing host projects discovered from `SCAN_DIRS` with a single-click **Enable / Enabled** pill toggle.
- **Login & Offline screens:** Centered flat white card with email input, 6-box numeric OTP input supporting auto-paste, and clear status banner.

## Do's and Don'ts

- **Do:** Use solid flat surface tokens (`--bg`, `--surface`, `--subtle`, semantic tone pairs), crisp spring transitions, and respect `prefers-reduced-motion`.
- **Do:** Hydrate first paint immediately from server-embedded `__BOOT_STATE__` so the app never flashes blank.
- **Don't:** Use linear, radial, or conic gradients anywhere in CSS or SVG.
- **Don't:** Add inline `style=` attributes, filler subtitles, moving project logos, or top card progress ribbons.
