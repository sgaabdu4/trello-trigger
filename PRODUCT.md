# Board Check (`trello-trigger`)

## Users

- **Host owners** who run [T3 Code](https://t3.codes) Trello coordinators on a dedicated Linux server or Mac and want to share a single safe Start button without sharing T3 Code credentials.
- **Authorized teammates or clients** who need to kick off a Trello board check on demand, watch live stage progress, and receive an email alert when the run finishes.

## Problem

Sharing direct access to T3 Code exposes every repository, thread, and secret on the host machine, while running coordinators on a fixed recurring timer wastes tokens whenever the board is idle.

## Product Purpose

Provide a zero-dependency, locked-down Progressive Web App (PWA) and Cloudflare Workers VPC proxy that exposes only one safe action per enabled Trello board: starting a single manual coordinator check (`enabled: false`), tracking multi-turn worker completion in real time, and emailing authorized recipients when Trello is ready to check.

## Boundaries

- **In scope:** Local HTTP origin bound to `127.0.0.1`, adaptive 0%-idle-CPU polling, Server-Sent Events live status, salted single-use 6-digit Email OTP, Cloudflare Worker HMAC `__Host-` sessions, Resend/SMTP finish emails, owner-only `Manage` board discovery/toggle, and 1-command CLI setup/registration.
- **Out of scope:** Multi-tenant SaaS hosting, exposing raw T3 thread IDs or filesystem paths to clients, arbitrary prompt execution, or third-party runtime npm dependencies.
