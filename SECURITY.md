# Security Policy

## Reporting a vulnerability

Please don't report vulnerabilities in public issues. Use **Security → Report a vulnerability** (GitHub private vulnerability reporting) on this repo, and include:

- what the issue is and its impact;
- steps to reproduce;
- the affected version or commit.

You'll get a response as soon as possible. Fixes ship before details are disclosed.

## Scope

In scope:
- the FastAPI backend (`backend/app`): authentication, uploads, file access;
- the Expo app (`mobile/`): credential storage, WebView isolation.
- the browser extension (`extension/`): API key storage in the background, isolation from site pages.

Out of scope:
- bugs in the `backend/engine` submodule (report those to [manga-image-translator](https://github.com/zyddnys/manga-image-translator));
- LLM providers;
- third-party sites;
- backends exposed without HTTPS or with a weak `API_KEY`.

## Supported versions

Only the latest commit on `main`.
