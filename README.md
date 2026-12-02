# Token Radar — Pre-Token Valuation Desk

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/HenryXu199403/makefun-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/HenryXu199403/makefun-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01) bounty.

## What it does

The radar reads a sealed snapshot of 758 DeFi protocols and answers one question for 198 of them: **what would this protocol's token be worth if it issued one today, and how do you farm it before that happens?**

- **198 pre-token protocols ranked by implied value**, from Polymarket International at $412.3M down
- **Every protocol on the snapshot's 40-slug watchlist is covered** (40/40), plus 158 more found below it
- **The value model is fitted from the snapshot's own record**: 128 live comparables give a median market-cap-to-TVL multiple of 0.214x (shrunk toward the median, k=4, capped at 3x), adjusted by 7-day flow and by how long the protocol has run with no token
- **144 wrapped, staked, bridged or exchange products are set aside** and counted in the reconciliation card, so a liquid-staking wrapper is never ranked as a protocol of its own
- **A farm plan for each of the 198**: six concrete steps with a position size, a gas ceiling and a minimum hold, tailored to the protocol's own category rather than one template for all
- **Three views**: the board, a per-protocol detail page carrying the full derivation, the live comparables and the farm plan, and a filtered view

## How it is built

- `main.ts` — entry point, Node 22, standard library only, no network
- `lib/valuation.ts` — the value model, the comparables, the conviction score and the farm plans
- `vendor/makefun-board.ts` — the kit's dossier builder, byte for byte as shipped
- `dashboard/` — the page: `index.html`, `app.css` and `app.js`, hand-written, no framework, no network request

The dashboard's source is kept under 64 KiB so the judge reads it whole. It renders from `../data.js`, which `main.ts` writes beside the page.

Run it:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

## Licence

MIT — see [LICENSE](LICENSE).

This is a deterministic snapshot valuation, not a prediction. An implied value is this entry's own claim, never make.fun's, and it says nothing about whether or when a token is issued.
