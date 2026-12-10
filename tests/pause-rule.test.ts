import assert from "node:assert/strict";
import test from "node:test";

import { IGNORE_PAUSE_THRESHOLD, shouldPause, trailingIgnoredRounds } from "../src/lib/pause-rule";

const day = (n: number) => new Date(Date.UTC(2026, 0, n, 12, 0, 0)).toISOString();

test("pause threshold is two ignored rounds in a row", () => {
  assert.equal(IGNORE_PAUSE_THRESHOLD, 2);
  assert.equal(shouldPause(0), false);
  assert.equal(shouldPause(1), false);
  assert.equal(shouldPause(2), true);
  assert.equal(shouldPause(7), true);
});

test("someone who clicks every offer is never paused, however many offers they get", () => {
  const offers = Array.from({ length: 12 }, (_, i) => ({ createdAt: day(i + 1), clicked: true }));
  assert.equal(trailingIgnoredRounds(offers), 0);
});

test("a click resets the streak", () => {
  const offers = [
    { createdAt: day(1), clicked: false },
    { createdAt: day(5), clicked: false },
    { createdAt: day(9), clicked: false },
    { createdAt: day(13), clicked: true },
    { createdAt: day(17), clicked: false },
  ];
  assert.equal(trailingIgnoredRounds(offers), 1);
  assert.equal(shouldPause(trailingIgnoredRounds(offers)), false);
});

test("two ignored offers after the last click pause the person", () => {
  const offers = [
    { createdAt: day(1), clicked: true },
    { createdAt: day(5), clicked: false },
    { createdAt: day(9), clicked: false },
  ];
  assert.equal(trailingIgnoredRounds(offers), 2);
  assert.equal(shouldPause(trailingIgnoredRounds(offers)), true);
});

test("two offers from the same matcher run count as one round", () => {
  const sameRun = [
    { createdAt: "2026-12-05T02:30:38.000Z", clicked: false },
    { createdAt: "2026-12-05T02:30:42.000Z", clicked: false },
  ];
  assert.equal(trailingIgnoredRounds(sameRun), 1);
});

test("a click on either offer in a round counts as a response", () => {
  const offers = [
    { createdAt: day(1), clicked: false },
    { createdAt: "2026-01-05T02:30:38.000Z", clicked: false },
    { createdAt: "2026-01-05T02:30:42.000Z", clicked: true },
  ];
  assert.equal(trailingIgnoredRounds(offers), 0);
});

test("input order does not matter and no offers means no streak", () => {
  assert.equal(trailingIgnoredRounds([]), 0);
  const offers = [
    { createdAt: day(9), clicked: false },
    { createdAt: day(1), clicked: true },
    { createdAt: day(5), clicked: false },
  ];
  assert.equal(trailingIgnoredRounds(offers), 2);
});
