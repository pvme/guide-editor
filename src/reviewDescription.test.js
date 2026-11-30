import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewDescription } from './reviewDescription.js';

test('review description brings contributor update summaries ahead of submission metadata', () => {
  assert.equal(reviewDescription('Submitted from the PvME Guide Editor.\n\nGuide file: `slayer/edimmu.txt`\n\nUpdate summaries:\n1. Update dungeoneering requirement from 115 to 92 following the late game rebalance update\n\nThis automated submission updates one existing guide file only.'),
    '1. Update dungeoneering requirement from 115 to 92 following the late game rebalance update');
  assert.equal(reviewDescription('  Custom PR description\nWith more context.  '), 'Custom PR description\nWith more context.');
  assert.equal(reviewDescription(), '');
});
