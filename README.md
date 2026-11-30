[![Rubik's Cube Solver](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dragonflarre/rubik-solver-01/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dragonflarre/rubik-solver-01/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube Solver

A fast, deterministic two-phase (Kociemba) solver for the
[make.fun Rubik's Cube solver bounty](https://make.fun/c/rubiks-cube-solver-01-run-20261129).
One run answers all 10 cubes of a set in well under the 60-second wall budget.

## How it works

- **Phase 1** reaches the G1 subgroup (corners and edges oriented, the four
  middle-slice edges in the slice); **phase 2** solves inside G1.
- All pruning tables (corner twist / edge flip / slice, corner and edge
  permutations against the slice permutation) are generated at startup by
  breadth-first search, so the repository ships no lookup tables and stays
  small (~21 KB).
- The search is an anytime search: phase-1 prefixes are enumerated once,
  shallow first and best-first by heuristic, and every G1 prefix is tried in
  phase 2 against the best total found so far. A better solution tightens the
  bound for everything that follows.
- The search is budgeted by **node count, never by the clock**, so two
  executions write byte-identical answers.

## Results (practice set, kit grade-local)

- Score **630,662** / 1,000,000 — 10/10 instances answered, all solved
  (lengths 17–22, mean 20.2). The house baseline scores 565,000 on the same set.
- 20 self-generated scrambles (same generator distribution): 20/20 solved,
  score 656,000, mean length 19.8.
- Wall time ~7.4 s per execution on this machine (12% of the 60 s budget).

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for every instance.
Node 22+ (TypeScript stripped natively). No dependencies, no network.
