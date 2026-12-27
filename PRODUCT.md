# Board Check (`trello-trigger`)

## Users

- **Host owners** who run [T3 Code](https://t3.codes) Trello coordinators on a dedicated Linux server or Mac and want to share a single safe Start button without sharing T3 Code credentials.
- **Authorized teammates or clients** who need to kick off a Trello board check on demand, watch live stage progress, and receive an email alert when the run finishes.

## Problem

Sharing direct access to T3 Code exposes every repository, thread, and secret on the host machine, while running coordinators on a fixed recurring timer wastes tokens whenever the board is idle.

## Product Purpose

A small web app behind a Cloudflare Worker that exposes one safe action per enabled Trello board: start a single manual coordinator check, follow it live until the work is finished, and email the chosen recipients when Trello is ready to check.

## Boundaries

- [README.md](README.md) has the setup, the security rules and the settings.
- **Out of scope:** Multi-tenant SaaS hosting, exposing raw T3 thread IDs or filesystem paths to clients, arbitrary prompt execution, or third-party runtime npm dependencies.
