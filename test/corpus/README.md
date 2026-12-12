# Deployment tests

After `npm run build`, run the three synthetic deployments with Node.

```
node test/corpus/corpus.mjs check
node test/corpus/adapter-contract.mjs check
```

Both commands accept repeated `--case NAME` and an absolute `--node PATH`.
The cases cover a pinned recipe, replay of a synthetic Cook lock and a
recipe built from a framework archive. Paths marked with `{ROOT:...}`
are expanded under a fresh temporary directory. The system manager,
ownership model, Cook and unit verifier are test doubles.

The first check exercises deployment by the old role, takeover by Kitchen,
repeated apply, moving both Kitchen and Node, upgrading and applying again.
The second compares the real adapter's outputs, file modes, environment
and calls with the current contract record at two different paths. The
tests also change the adapter output deliberately to verify rejection.

If the adapter output changes, increment ADAPTER_CONTRACT in src/cook.ts,
build again, then run `node test/corpus/adapter-contract.mjs record`.
Use `record --replace` only after independently reviewing a fixture change.
The historical phase-one private import, rehearsal and takeover utilities
are available in Git at 57f886a. Use Kitchen CLI for new installations.
