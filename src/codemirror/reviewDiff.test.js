import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { diffLines, reviewDiffField } from './reviewDiff.js';
import { exactDocument, exactLineSeparator } from './exactDocument.js';

function check(before, after) {
  const diff = diffLines(before, after);
  assert.equal(diff.rows.filter(row => row.type !== 'add').map(row => row.text).join(''), before);
  assert.equal(diff.rows.filter(row => row.type !== 'remove').map(row => row.text).join(''), after);
  return diff;
}

test('PR diff identifies the changed requirement and retains both line numbers', () => {
  const diff = check('Edimmu\n115 Dungeoneering\nOther requirements\n', 'Edimmu\n92 Dungeoneering\nOther requirements\n');
  assert.deepEqual(diff.rows.map(row => [row.type, row.oldLine, row.newLine]), [
    ['equal', 1, 1], ['remove', 2, null], ['add', null, 2], ['equal', 3, 3],
  ]);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.deepEqual(diff.changePositions, ['Edimmu\n'.length]);
});

test('PR diff preserves blank lines, whitespace, Unicode, CRLF and final newline changes', () => {
  for (const [before, after] of [
    ['', 'new\n'], ['old\n', ''], ['same', 'same'], ['x\n', 'x'], ['x', 'x\n'],
    ['\n\n', '\n'], ['😀\r\n  a\r\nb\r', '😀\r\n a\r\nb\r'],
    ['a\nb\nc\nd\ne\n', 'a\nB\nc\nD\ne\n'],
  ]) check(before, after);
});

test('PR diff handles repeated lines and many combinations without losing source', () => {
  let seed = 42;
  const random = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed; };
  for (let i = 0; i < 250; i++) {
    const source = () => Array.from({ length: random() % 20 }, () => `${random() % 5}\n`).join('');
    check(source(), source());
  }
});

test('large rewrite diff bounds work and retains common ends and every changed line', () => {
  const before = 'start\n' + Array.from({ length: 600 }, (_, i) => `old${i}\n`).join('') + 'end\n';
  const after = 'start\n' + Array.from({ length: 600 }, (_, i) => `new${i}\n`).join('') + 'end\n';
  const diff = check(before, after);
  assert.equal(diff.approximate, true);
  assert.equal(diff.additions, 600);
  assert.equal(diff.deletions, 600);
  assert.equal(diff.rows.at(-1).type, 'equal');
});

test('review decorations update while editing, preserve exact source and selection, and clear on revert', () => {
  const base = 'first\r\n115\nlast';
  const field = reviewDiffField(base);
  let state = EditorState.create({ doc: exactDocument(base), extensions: [exactLineSeparator, field] });
  assert.equal(state.field(field).decorations.size, 0);
  state = state.update({ changes: { from: 7, to: 10, insert: '92' }, selection: { anchor: 8 } }).state;
  const diff = state.field(field);
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.equal(diff.decorations.size, 2);
  assert.equal(state.doc.toString(), 'first\r\n92\nlast');
  assert.equal(state.selection.main.head, 8);
  assert.equal(diff.oldNumbers.get(state.doc.line(3).from), 3);
  state = state.update({ changes: { from: 0, to: state.doc.length, insert: exactDocument(base) } }).state;
  assert.equal(state.field(field).decorations.size, 0);
  const deletedField = reviewDiffField('deleted without newline');
  const empty = EditorState.create({ doc: '', extensions: [deletedField] });
  assert.equal(empty.field(deletedField).deletions, 1);
  assert.equal(empty.field(deletedField).decorations.size, 1);
  assert.equal(empty.doc.toString(), '');
});
