import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { autoformatOnUpdate } from './autoformat.js';

const id = '33dd5ede-e3f4-459a-8e91-053a16afc4be';
const share = `https://presets.pvme.io/?id=${id}`;
const version = '8ee3bd27778e';
const oldLinks = [
  `https://pvme.io/preset-maker/#/${id}`,
  ...['7x4', '4x7'].flatMap(layout => [
    `https://pvme.io/preset-maker/#/${id}?layout=${layout}`,
    `${share}?layout=${layout}`,
    `https://pvme.io/preset-maker-storage/embeds/${id}/${layout}/?v=${version}`,
    `https://storage.googleapis.com/pvmebackend-preset-embeds/embeds/${id}/${layout}/?v=${version}`
  ])
];
const normalized = [share, ...['7x4', '4x7'].flatMap(layout => [
  `${share}&layout=${layout}`,
  `${share}&layout=${layout}`,
  `${share}&layout=${layout}&v=${version}`,
  `${share}&layout=${layout}&v=${version}`
])];

test('pasting a block converts every legacy preset variant, preserving surrounding text and cursor', () => {
  const current = `${share}&layout=4x7&v=${version}`;
  const pasted = [current, ...oldLinks].join('\n.\n');
  const expected = [current, ...normalized].join('\n.\n');
  const state = EditorState.create({ doc: 'Before\nREPLACE\nAfter', extensions: [autoformatOnUpdate()] });
  const updated = state.update({ changes: { from: 7, to: 14, insert: pasted },
    selection: { anchor: 7 + pasted.length }, userEvent: 'input.paste' }).state;
  assert.equal(updated.doc.toString(), `Before\n${expected}\nAfter`);
  assert.equal(updated.selection.main.head, 7 + expected.length);
});

test('pasting a suppressed Markdown preset retains its label and suppression', () => {
  const state = EditorState.create({ extensions: [autoformatOnUpdate()] });
  const updated = state.update({ changes: { from: 0, insert: `[Preset](<${oldLinks[3]}>)` },
    userEvent: 'input.paste' }).state;
  assert.equal(updated.doc.toString(), `[Preset](<${normalized[3]}>)`);
});

test('finishing a typed legacy URL with a delimiter uses the same conversion', () => {
  for (const delimiter of [' ', '\n', ')', '>']) {
    const state = EditorState.create({ doc: oldLinks[3], extensions: [autoformatOnUpdate()] });
    const updated = state.update({ changes: { from: state.doc.length, insert: delimiter },
      selection: { anchor: state.doc.length + 1 }, userEvent: 'input.type' }).state;
    assert.equal(updated.doc.toString(), normalized[3] + delimiter);
  }
});
