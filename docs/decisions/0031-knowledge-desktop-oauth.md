# ADR 0031 — Knowledge processing with desktop Codex

When Windows cannot start the Codex command, Knowledge may use the existing
ChatGPT OAuth Responses transport with the same bounded prompt and strict
proposal schema. Require a ChatGPT session, disable storage, and validate
proposals before saving. Never retry an executed turn through another transport.
Desktop catalog hints alone do not authorize sending a note.
