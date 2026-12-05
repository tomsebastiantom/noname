# Progress ledger

One file per agent. This is the durable memory that survives context loss, compaction and a fresh agent: if it is
not written here, it did not happen. The rules are in [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md).

## Files

| File | Owner |
|---|---|
| `coordinator.md` | the coordinator (lead/integrator) |
| `L1.md` … `L18.md` | that lane only |
| `TEMPLATE.md` | nobody — copy it |

## Rules

1. **One owner per file.** A lane writes only its own file; the coordinator writes only `coordinator.md`.
2. **Update before you return.** At the end of every step — not just at the end of the round — the file must say
   where you are, what is next and the exact command to resume.
3. **Decisions live here.** The *Decisions* table carries architecture + OSS precedent + alternatives + why the
   chosen one won + rollback. A boundary/public-shape decision also gets a dated doc and a link.
4. **Evidence is verbatim.** Commands, exit codes, counts, failing test names, URLs. "Tests pass" is not evidence.
5. **No secrets.** Tokens, keys and passwords never go in a progress file; name the variable or the Vault path.
6. **Keep it short.** The file is a handoff, not a diary: bullets over paragraphs, links over copies.

## Fields

`State` — `planned | building | review | gates | merged | blocked`
`Branch / SHA` — the private branch and the commit the file describes
`Done` — shipped, with the commit or test that proves it
`In flight` — the one thing being worked on now
`Next` — the literal next action and command
`Decisions` — the table described above
`Gates` — command → exit code → counts (and the stack generation for live)
`Evidence` — live URLs, what was seen, screenshots
`Blockers` — only genuine external blockers, with the exact action needed
`Resume here` — the sentence a fresh agent needs, including the SHA to branch from
