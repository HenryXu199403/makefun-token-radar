// token-radar-01 entry point: one sealed snapshot in, one ranked board and one static dashboard out.
//
// Run by the grader on Node 22 with no network and nothing installed:
//   node main.ts                      reads /input/snapshot.json, writes /output
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json    outside the grader
//
// What it writes into the output directory:
//   board.json    the ranked board, 100 to 4000 rows, every watchlist slug among them
//   data.js       the same board for the page: window.RADAR, so the page needs no fetch
//   dashboard/    this repository's dashboard/, copied file for file
//   screenshots/  this repository's screenshots/, copied file for file
//   dossier.json  the summary the judge reads, built by vendor/makefun-board.ts
//
// Two runs of it write the same bytes: nothing here reads the clock, a random source or the network,
// and every figure comes from the snapshot (or from this repository's own files).

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildBoard, liveRows, MODEL, MODEL_VERSION, parseSnapshot } from './lib/valuation.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** The gate's caps: the dossier text is cut at this many bytes, screenshots are capped per file. */
const TEXT_MAX_BYTES = 65_536;
const MIN_SCREENSHOTS = 3;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** A named argument's value, or the fallback. */
function flag(name: string, fallback: string): string {
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i]!;
    if (a === `--${name}` && i + 1 < process.argv.length) return process.argv[i + 1]!;
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return fallback;
}

const inputArg = flag('input', '/input');
const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  process.stderr.write(`token radar: no snapshot at ${snapshotPath}: pass --input <snapshot.json|dir>\n`);
  process.exit(2);
}
const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, comps, summary } = buildBoard(snapshot);

const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the board the model wrote is one the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ model: MODEL_VERSION, as_of: snapshot.as_of, rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), `window.RADAR=${JSON.stringify({
  meta: {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: MODEL,
    summary,
    comps: {
      floor_for_category: comps.floor_for_category,
      floor_for_sector: comps.floor_for_sector,
      live_count: comps.live_count,
      global: comps.global,
      by_category: comps.by_category,
      by_sector: comps.by_sector,
    },
  },
  rows: board,
  live: liveRows(snapshot),
})};\n`);

/** Copy a directory's regular files into `to`, skipping dotted names; the page is plain files. */
function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashboardFiles = copyTree(join(ROOT, 'dashboard'), join(outDir, 'dashboard'));
if (!dashboardFiles.includes('index.html')) {
  process.stderr.write('token radar: dashboard/index.html is missing from this repository\n');
  process.exit(1);
}
const shots = copyTree(join(ROOT, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < MIN_SCREENSHOTS) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length}: hand in 3 (board, detail view, filtered view)\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: image names are letters, digits and . _ -\n`);
    process.exit(1);
  }
}

// The dossier goes last: the scorer rebuilds it from this output directory and compares bytes.
writeFileSync(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES }));

const top = board.slice(0, 3).map((r) => `${r.rank}. ${r.name} $${Math.round(r.implied_value_usd / 1e6)}M`).join(', ');
process.stdout.write(
  `token radar ${MODEL_VERSION}: ${snapshot.protocols.length} protocols in the snapshot, ` +
    `${summary.universe} pre-token protocols of their own, ${summary.watchlist_covered}/${summary.watchlist} watchlist slugs covered, ` +
    `${summary.excluded_products} wrapped or staked products set aside\n` +
    `token radar: ${board.length} board rows, top three ${top}\n` +
    `token radar: wrote board.json, data.js, dashboard/ (${dashboardFiles.length} files), screenshots/ (${shots.length}) and dossier.json to ${outDir}\n`,
);
