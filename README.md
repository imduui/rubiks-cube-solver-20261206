[![competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/imduui/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/imduui/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# Rubik's Cube solver

A Kociemba two-phase Rubik's Cube solver in TypeScript (Node 22) that solves 10 scrambled 3x3 cubes in one run, aiming for short solutions in the half-turn metric. It builds its own pruning tables at start-up (corner twist, edge flip and E-slice placement for phase 1; corner, U/D-edge and E-slice permutations for phase 2) and searches both phases with iterative-deepening depth-first search under fixed node budgets, so two runs write identical bytes.

## Run

```sh
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=<output-dir> node main.ts
```

It reads `<input-dir>/<id>/cube.txt` for each instance and writes `<output-dir>/<id>/solution.txt`.

## Bounty

Built for the make.fun bounty [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

Optional: earn referral rewards, a second way to make money — [join make.fun with my referral link](https://make.fun/r/4scqj2d7).
