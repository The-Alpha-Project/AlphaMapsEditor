// Human units (web/panels/units.js): time, respawn ranges, facing, money; shown and typed.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compassWord, formatDuration, formatFacing, formatMoney, formatMoneyRange, formatRespawn, parseDuration, parseFacing,
  parseMoney, parseMoneyRange, parseRespawn,
} from '../../web/panels/units.js';

test('durations shown', () => {
  assert.equal(formatDuration(45), '45 s');
  assert.equal(formatDuration(300), '5 min');
  assert.equal(formatDuration(375), '6 min 15 s');
  assert.equal(formatDuration(5400), '1 h 30 min');
  assert.equal(formatDuration(0), '0 s');
});

test('durations typed', () => {
  for (const [text, seconds] of [['90', 90], ['90 s', 90], ['90s', 90], ['5 min', 300], ['5m', 300], ['5 minutes', 300],
    ['1 h 30 min', 5400], ['1h30m', 5400], ['1:30', 90], ['1:02:03', 3723], ['2.5 min', 150]]) {
    assert.deepEqual(parseDuration(text), { value: seconds }, text);
  }
  assert.match(parseDuration('soon').error, /not a time/);
  assert.match(parseDuration('5 parsecs').error, /not a unit of time/);
  assert.match(parseDuration('1:75').error, /up to 59/);
});

test('respawn: one value, a range, plain errors', () => {
  assert.equal(formatRespawn(300, 300), '5 min');
  assert.equal(formatRespawn(300, 360), '5–6 min');
  assert.equal(formatRespawn(45, 120), '45 s – 2 min');
  assert.equal(formatRespawn(-60, -60), 'not spawned at start (1 min)');
  assert.deepEqual(parseRespawn('5m'), { value: [300, 300] });
  assert.deepEqual(parseRespawn('5-6 min'), { value: [300, 360] });
  assert.deepEqual(parseRespawn('5–6 min'), { value: [300, 360] });
  assert.deepEqual(parseRespawn('45 s to 2 min'), { value: [45, 120] });
  assert.deepEqual(parseRespawn('300'), { value: [300, 300] });
  assert.deepEqual(parseRespawn('-60'), { value: [-60, -60] });
  assert.equal(parseRespawn('10-5 min').error,
    'The shortest respawn (10 min) is longer than the longest (5 min). Make them equal, or raise the longest.');
});

test('facing: degrees anticlockwise from north, compass words as the map shows them', () => {
  const rad = (degrees) => (degrees * Math.PI) / 180;
  assert.equal(compassWord(0), 'north');
  assert.equal(compassWord(rad(90)), 'west');    // +y is west: left on the north-up map
  assert.equal(compassWord(rad(180)), 'south');
  assert.equal(compassWord(rad(270)), 'east');
  assert.equal(compassWord(rad(45)), 'north-west');
  assert.equal(compassWord(rad(315)), 'north-east');
  assert.equal(compassWord(rad(-90)), 'east');
  assert.equal(formatFacing(4.5902), '263° (towards the east)');
  assert.ok(Math.abs(parseFacing('east').value - rad(270)) < 1e-9);
  assert.ok(Math.abs(parseFacing('towards the north-east').value - rad(315)) < 1e-9);
  assert.ok(Math.abs(parseFacing('NE').value - rad(315)) < 1e-9);
  assert.ok(Math.abs(parseFacing('263°').value - rad(263)) < 1e-9);
  assert.ok(Math.abs(parseFacing('-90').value - rad(270)) < 1e-9);
  assert.match(parseFacing('up').error, /not a facing/);
});

test('money shown and typed', () => {
  assert.equal(formatMoney(10520), '1g 5s 20c');
  assert.equal(formatMoney(50), '50c');
  assert.equal(formatMoney(500), '5s');
  assert.equal(formatMoney(0), '0');
  assert.deepEqual(parseMoney('1g 5s'), { value: 10500 });
  assert.deepEqual(parseMoney('2 gold 50 silver'), { value: 25000 });
  assert.deepEqual(parseMoney('75'), { value: 75 });
  assert.match(parseMoney('lots').error, /not an amount/);
  assert.equal(formatMoneyRange(100, 100), '1s');
  assert.equal(formatMoneyRange(100, 250), '1s – 2s 50c');
  assert.deepEqual(parseMoneyRange('1s - 2s 50c'), { value: [100, 250] });
  assert.deepEqual(parseMoneyRange('5s'), { value: [500, 500] });
  assert.match(parseMoneyRange('5s - 1s').error, /larger than the largest/);
});
