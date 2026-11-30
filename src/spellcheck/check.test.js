import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import nspell from 'nspell';
import { createSpellchecker, getProseWords, parseAllowedWords } from './check.js';

// A small mocked server response keeps tests deterministic. Production loads
// the full list directly from GitHub; no local list ships with the app.
const allowed = 'color\nadren\nAchto\nabyssalscourge\n';
const dictionary = {
  aff: readFileSync(new URL('../../public/spellcheck/en_GB.aff', import.meta.url)),
  dic: readFileSync(new URL('../../public/spellcheck/en_GB.dic', import.meta.url))
};
const checker = createSpellchecker(nspell(dictionary), allowed);
const mistakes = source => checker.check(source).map(({ from, to }) => source.slice(from, to));

const spellingFixture = readFileSync(new URL('../../public/spellcheck/uk-us-check.txt', import.meta.url), 'utf8');
const americanHeading = '## American English';
const americanStart = spellingFixture.indexOf(americanHeading);
assert.ok(americanStart > 0, 'Spelling fixture must contain the American English section');
assert.ok(spellingFixture.slice(0, americanStart).includes('## British English'),
  'Spelling fixture must begin with the British English section');
const britishProse = spellingFixture.slice(0, americanStart);
const americanProse = spellingFixture.slice(americanStart);
const expectedAmericanMistakes = [
  'organization', 'prioritize', 'center', 'color', 'neighboring', 'theater',
  'analyzed', 'recognized', 'favorite', 'traveling', 'theater', 'jewelry',
  'canceled', 'defense', 'minimize', 'kilometer', 'aluminum', 'catalog',
  'colorful', 'apologized', 'finalized', 'organize', 'specializes', 'analyzing',
  'behavior', 'mold', 'fibers', 'labeled', 'odor', 'aging'
];

test('UK/US fixture: all British prose passes without custom allowed words', () => {
  const englishOnly = createSpellchecker(nspell(dictionary), '');
  assert.deepEqual(englishOnly.check(britishProse), []);
  assert.deepEqual(mistakes(britishProse), []);
});

test('UK/US fixture: the dictionary flags the expected American spellings in context', () => {
  const englishOnly = createSpellchecker(nspell(dictionary), '');
  assert.deepEqual(englishOnly.check(americanProse).map(({ from, to }) => americanProse.slice(from, to)),
    expectedAmericanMistakes);
  // program, license, practice, yogurt, tire and gray remain accepted by the
  // dictionary. Spellcheck cannot distinguish their meaning from spelling alone.
});

test('UK/US fixture: full guide flags only American prose, respecting PvME allowed words', () => {
  const results = checker.check(spellingFixture);
  // color is explicitly exempted by the shared PvME allowed-word list.
  assert.deepEqual(results.map(({ from, to }) => spellingFixture.slice(from, to)),
    expectedAmericanMistakes.filter(word => word !== 'color'));
  assert.ok(results.every(({ from, to }) => from >= americanStart && to <= spellingFixture.length));
});

test('standard British vocabulary works without any custom allowed words', () => {
  const englishOnly = createSpellchecker(nspell(dictionary), '');
  assert.deepEqual(englishOnly.check('unowned Unowned UNOWNED owned ownership tradeable tradable '
    + 'unequipped recolour recoloured colour armour defence organise'), []);
  const source = 'unowend tradeble armor defense organize mispeling';
  assert.deepEqual(englishOnly.check(source).map(({ from, to }) => source.slice(from, to)), source.split(' '));
});

test('British English dictionary rejects US spellings and recognises PvME allowed words, case and possessives', () => {
  assert.deepEqual(mistakes('colour armour defence organise color armor defense organize mispeling'),
    ['armor', 'defense', 'organize', 'mispeling']); // `color` is explicitly allowed upstream.
  assert.deepEqual(mistakes('adren ADREN Adren’s Achto abyssalscourge'), []);
});

test('allowed list refresh invalidates cached mistakes', () => {
  const local = createSpellchecker(nspell(dictionary), '# comment\r\n');
  assert.equal(local.check('mispeling').length, 1);
  local.setAllowedWords('MISPELING\r\n');
  assert.deepEqual(local.check('mispeling'), []);
  local.setAllowedWords('');
  assert.equal(local.check('mispeling').length, 1);
  assert.deepEqual([...parseAllowedWords('# comment\r\nAdren\r\n\n')], ['adren']);
});

test('prose includes headings, lists, quotes, formatting and link labels but excludes markup and code', () => {
  const source = '# hedding\r\n⬥ **mispeling** [labl](<https://wrng.invalid/path>)\r> quotte\n'
    + '`codewrng` <:emojiwrng:123> <@123> $linkmsg_wrong$\n.tag:wrongtag\n.img:https://wrng.invalid/image.png\n'
    + '```\nfencewrng\n```\n123abc abc123 snake_case';
  assert.deepEqual(getProseWords(source).map(token => token.word), ['hedding', 'mispeling', 'labl', 'quotte']);
  assert.deepEqual(mistakes(source), ['hedding', 'mispeling', 'labl', 'quotte']);
  for (const token of getProseWords(source)) assert.equal(source.slice(token.from, token.to), token.word);
});

test('embed displayed strings are checked with exact offsets through JSON escapes and astral characters', () => {
  const source = JSON.stringify({ embed: { title: '😀 hedding', description: 'hello\nmispeling **wrngword**',
    url: 'https://wrng.invalid', image: { url: 'https://wrng.invalid/a.png' }, fields: [{ name: 'naame', value: 'defence' }] } }, null, 2) + '\n.embed:json';
  assert.deepEqual(mistakes(source), ['hedding', 'mispeling', 'wrngword', 'naame']);
  const escaped = '{"embed":{"description":"hello\\nmispe\\u006cing"}}\n.embed:json';
  const ranges = checker.check(escaped);
  assert.equal(ranges.length, 1);
  assert.equal(escaped.slice(ranges[0].from, ranges[0].to), 'mispe\\u006cing');
});

test('contractions and curly apostrophes remain whole words', () => {
  assert.deepEqual(mistakes("don't can’t they're Adren’s"), []);
});

test('bare URLs and email addresses are excluded without shifting following word offsets', () => {
  const source = 'https://wrng.invalid/a?wrng=1 www.wrng.invalid wrng@example.invalid mispeling';
  assert.deepEqual(getProseWords(source), [{ word: 'mispeling', from: source.indexOf('mispeling'), to: source.length }]);
});
