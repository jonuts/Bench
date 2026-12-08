// The tickets headline's date maths and the right-to-left list rule. No server needed: `npm run test:format`.
import assert from 'node:assert/strict';
import { benchHeadline, forYou, startsRtl } from '../public/js/format.js';

const t = (status, due_date) => ({ status, due_date });
const wed = new Date(2026, 11, 9, 12); // Wednesday 9 December 2026; its week ends Saturday the 12th

assert.deepEqual(benchHeadline([], wed), { title: 'Nothing on the bench', sub: '0 open' });
assert.deepEqual(benchHeadline([
  t('doing', '2026-12-09'), // today: this week, not overdue
  t('doing', '2026-12-12'), // Saturday: the last day of this week
  t('todo', '2026-12-13'), // Sunday: next week
  t('review', '2026-12-08'), // yesterday: overdue
  t('new', null),
  t('done', '2026-12-01'), // closed: never counted
  t('wontdo', '2026-12-10'),
], wed), { title: 'Two things on the bench', sub: '5 open, 2 due this week, 1 overdue' });
// On a Saturday the week is that one day; the month rolls over.
assert.equal(benchHeadline([t('todo', '2027-01-02'), t('todo', '2027-01-03')], new Date(2027, 0, 2)).sub, '2 open, 1 due this week');
assert.equal(benchHeadline(Array(13).fill(t('doing')), wed).title, '13 things on the bench');

assert.equal(forYou(0), 'All caught up');
assert.equal(forYou(3), 'Three things for you');
assert.equal(forYou(40), '40 things for you');

assert.ok(startsRtl('  פריט ראשון'));
assert.ok(startsRtl('1. שלום world'));
assert.ok(startsRtl('مرحبا'));
assert.ok(!startsRtl('abc פריט'));
assert.ok(!startsRtl('123'));
assert.ok(!startsRtl(''));
console.log('all passed');
