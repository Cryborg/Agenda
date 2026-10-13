import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTime } from '../js/dates.js';

test('heure tapée à la main : formats courants', () => {
  assert.equal(parseTime('9'), '09:00');
  assert.equal(parseTime('930'), '09:30');
  assert.equal(parseTime('0930'), '09:30');
  assert.equal(parseTime('1230'), '12:30');
  assert.equal(parseTime('9:30'), '09:30');
  assert.equal(parseTime('9h30'), '09:30');
  assert.equal(parseTime('9h'), '09:00');
  assert.equal(parseTime(' 23.45 '), '23:45');
});

test('heure tapée à la main : valeurs refusées', () => {
  for (const s of ['', '24', '2400', '9:60', '12345', 'abc', '9:3:0']) assert.equal(parseTime(s), null, s);
});
