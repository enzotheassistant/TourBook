import test from 'node:test';
import assert from 'node:assert/strict';
import { partySize, guestCountLabel, viewGuestList, isGuestSort } from './guest-list-view.ts';

const entries = [
  { id: 'a', name: 'Zoe Smith +1', created_at: '2026-12-01T10:00:00Z', added_by_me: false },
  { id: 'b', name: 'adam jones', created_at: '2026-12-02T10:00:00Z', added_by_me: true },
  { id: 'c', name: 'Élise Martin plus two', created_at: '2026-12-03T10:00:00Z', added_by_me: false },
  { id: 'd', name: '(Sound) Mike', created_at: '2026-12-04T10:00:00Z', added_by_me: true },
];
const ids = (list) => list.map((entry) => entry.id).join('');

test('party size reads +1 / + 2 / plus one', () => {
  assert.equal(partySize('John Doe'), 1);
  assert.equal(partySize('John Doe +1'), 2);
  assert.equal(partySize('John Doe + 2'), 3);
  assert.equal(partySize('Jane plus one'), 2);
  assert.equal(partySize('Jane +1 +1'), 3);
  assert.equal(partySize('Band +99'), 1); // silly numbers ignored
});

test('count label', () => {
  assert.equal(guestCountLabel(entries), '4 names · 7 people');
  assert.equal(guestCountLabel([entries[1]]), '1 name · 1 person');
  assert.equal(guestCountLabel([]), '0 names · 0 people');
});

test('sorts: order added, newest first, A–Z (ignores capitals, accents, leading brackets)', () => {
  assert.equal(ids(viewGuestList(entries, { sort: 'added' })), 'abcd');
  assert.equal(ids(viewGuestList(entries, { sort: 'newest' })), 'dcba');
  assert.equal(ids(viewGuestList(entries, { sort: 'az' })), 'bcda');
});

test('search ignores capitals and accents; only mine filters', () => {
  assert.equal(ids(viewGuestList(entries, { sort: 'added', query: 'ELISE' })), 'c');
  assert.equal(ids(viewGuestList(entries, { sort: 'added', query: 'mi' })), 'ad');
  assert.equal(ids(viewGuestList(entries, { sort: 'added', onlyMine: true })), 'bd');
  assert.equal(ids(viewGuestList(entries, { sort: 'az', onlyMine: true, query: 'mike' })), 'd');
});

test('does not change the original list', () => {
  const copy = entries.map((entry) => entry.id).join('');
  viewGuestList(entries, { sort: 'newest' });
  assert.equal(entries.map((entry) => entry.id).join(''), copy);
});

test('isGuestSort', () => {
  assert.equal(isGuestSort('az'), true);
  assert.equal(isGuestSort('zz'), false);
});
