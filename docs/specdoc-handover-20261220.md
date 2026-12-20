# SpecDoc handover · 20 December 2026

## Start here

Continue on [feature/hermes-build-discovery](https://github.com/buildvoc/specdoc/tree/feature/hermes-build-discovery). The last verified GitHub revision before this change was [2887fa3](https://github.com/buildvoc/specdoc/commit/2887fa3b64188d6739ecd18ca1e0b0450bf32b57). This change combines the subsequent adapter and board patches. The running LAN checkout may contain additional edits. Compare it with the branch before deploying. Publishing this commit does not restart services.

**First live check** — Open Inventory → Required parts → NVIDIA Tesla V100 → Check Price. Confirm that accepted PCIe 16GB, PCIe 32GB and SXM results appear separately. If multiple variants qualify, no amount should be suggested until a variant is chosen. If no listings qualify, expand Review filters and results and inspect the candidate links. Keep the purchase request open until a build and compatible card are confirmed.

The operator prefers short replies, one command at a time and WinSCP uploads to `/backups/builds/`. Avoid repeating SSH or sudo diagnostics that already succeeded.

## System and data ownership

| Component | Role |
|---|---|
| SpecDoc board on the LAN board host, port 8080 | Inventory, Discover Build, Builds, Check Price and Tasks. Service `specdoc-hd2-board.service`. |
| Adapter on loopback port 8081 | Reads and writes HedgeDoc 2 notes. Service `specdoc-hd2-adapter.service`. |
| HedgeDoc 2 on port 8180 | Authoritative inventory and private build notes. Exclude generated Memex wiki and source-summary copies. |
| Hermes host configured by `SPECDOC_HERMES_HOST` | Runs remote tools over SSH. The interactive UI uses port 9120. Product creation uses the existing `/hp-product-label` workflow. |

The board checkout is `/data/projects/specdoc`. The remote managed launcher is `/data/projects/hermes-agent/.hermes/bin/hermes`. Price research uses the managed interpreter and Hermes read-only configuration loader. Earlier attempts with system Python failed on dotenv or yaml. Do not copy credentials, inventory exports or saved searches into Git.

## What changed

- **Discovery and rate limits.** The adapter shares inventory reads and respects HedgeDoc HTTP 429 cooldowns. Discovery shows waiting progress. Read retries do not replay writes. Review serials, CT numbers and product identifiers before asking Hermes about unresolved parts in groups of four. Recheck inventory before creation. Hold ambiguous matches for review. Keep identical DIMMs with distinct serial numbers separate. Verify allocations in the private build after creation.
- **Required parts.** A note tagged required or ordered with a positive quantity_required appears separately from stock. A random HedgeDoc alias is supported. The first Markdown heading supplies the product name. The Check Price link forwards product, category, manufacturer, brand and part number. A VRAM or interface table cell alone does not constrain that link.
- **Build pricing.** Reuse inventory prices first, review possible matches and queue market searches for unresolved parts. Confirm price changes before writing. Estimates use quantity times unit price plus labour, then percentage overhead on both. Unknown costs leave the sale estimate incomplete. Build issues, tasks and LLM benchmark notes remain part of the build workflow.
- **Price research.** Background jobs default to 300 seconds per remote job. Four parallel requests target 40 general results plus 20 each from Vinted UK, Facebook Marketplace and AliExpress. Providers can return fewer. Direct Marketplace links are for manual review. Automated results depend on indexed snippets and Facebook location evidence for the eight configured counties.
- **Evidence.** Save search results before review, remove duplicate or conflicting listings, reject unclear GBP prices and distinguish explicit sold evidence from asking prices. The local model reviews eligible candidates in groups of up to 20. Only returned candidate IDs are accepted. The page reports returned, reviewed and selected counts per source. Verify links and prices manually before applying.
- **V100 fix.** The old final check could drop every result when multiple variants survived. The worker now groups candidates by interface and capacity before inference. It excludes conflicting capacities, unclear interfaces, modified cards and adapters. Check Price shows separate medians and the build workflow requests review for mixed variants.

## Last evidence and limitations

The reported pre-fix scan returned 69 rows. It filtered 46 before inference and selected none of 23 reviewed candidates. Search took 7.0 seconds and inference took 28.2 seconds. Vinted, Facebook and AliExpress had zero eligible candidates in that run. The stored summary cannot distinguish every original model decision from the old mixed-variant rejection. The new behaviour needs a fresh live run.

The Hermes account stores `search.json`, `filter.json` and successful `analysis.json` files in `~/.local/state/specdoc-prices/<run>/`. Inspect those locally when investigating empty results. A restart clears in-memory jobs. Wait for active work to finish before restarting.

The V100 request remains one required, zero in stock, no assigned build, unknown VRAM and interface, and no verified price. Keep estimated_unit_cost separate from unit_cost. Required parts currently lack the stock revision and currency parameters needed by Apply price. Record an estimate manually in HedgeDoc. A future improvement is a revision-checked estimate action for purchase requests. Do not create stock until receipt.

For RAM, record manufacturer model, capacity, generation, speed and form factor in the inventory note. The dedicated RAM validation proposal was deferred. Verify desktop versus laptop manually. Do not treat private build issues as globally visible tasks without checking namespace and permissions.

## Verification

Run from the repository root with Node 20+ and Python 3.10+.

```bash
node --test tests/specdoc/*.test.cjs &&
python3 tests/specdoc/worker_test.py &&
node tests/specdoc/direct-http.cjs .
```

These tests use fixtures and a loopback HTTP board with simulated SSH. They cover rate limits, discovery, required parts, price filtering, source failures, 100-result batching, V100 separation and price application. They do not verify actual model decisions, production notes, SSH access or service health. No live purchase, inventory write or deployment is implied.
