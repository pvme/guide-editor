import { parseGuide } from '@pvme/guide-parser';
import { walkBlocks } from '../syntax/styleContext.js';
import { embedTextFields } from '../syntax/embedText.js';

const normalise = word => word.replaceAll('’', "'").toLowerCase();

export function parseAllowedWords(source) {
  return new Set(source.split(/\r?\n/).map(line => normalise(line.trim()))
    .filter(line => line && !line.startsWith('#')));
}

// Use the guide grammar so only displayed prose is checked. All offsets stay
// in source coordinates, including JSON escapes and mixed line endings.
export function getProseWords(source) {
  const words = [];
  function collect(document, map = offset => offset) {
    function inline(nodes = []) {
      for (const node of nodes) {
        if (node.type === 'text') {
          // Bare URLs and email addresses remain text nodes in the guide AST.
          const prose = node.raw.replace(/(?:https?:\/\/|www\.)[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,
            value => ' '.repeat(value.length));
          for (const match of prose.matchAll(/[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*/gu)) {
            if (match[0].length < 2 || /[\p{N}_]/u.test(match[0])) continue;
            const from = node.range.start.offset + match.index;
            words.push({ word: match[0], from: map(from), to: map(from + match[0].length) });
          }
        } else if (node.type !== 'inline-code' && node.type !== 'image' && node.children) inline(node.children);
      }
    }
    for (const message of document.messages) walkBlocks(message.blocks, block => {
      if (['paragraph', 'heading', 'subtext'].includes(block.type)) inline(block.children);
    });
  }
  const document = parseGuide(source, { validateReferences: false });
  collect(document);
  for (const embed of document.embeds.filter(node => node.valid)) {
    for (const { value, offsets } of embedTextFields(embed, source)) {
      collect(parseGuide(value, { validateReferences: false }), offset => offsets[offset]);
    }
  }
  return words.sort((a, b) => a.from - b.from);
}

export function createSpellchecker(dictionary, allowedSource) {
  let allowed = parseAllowedWords(allowedSource);
  const cache = new Map();
  return {
    setAllowedWords(source) {
      allowed = parseAllowedWords(source);
      cache.clear();
    },
    check(source) {
      const result = [];
      for (const token of getProseWords(source)) {
        const word = normalise(token.word);
        const spelling = token.word.replaceAll('’', "'");
        if (!cache.has(spelling)) {
          // Allow possessives of PvME terms as well as exact allowed words.
          cache.set(spelling, allowed.has(word) || allowed.has(word.replace(/'s$/, ''))
            || dictionary.correct(spelling));
        }
        if (!cache.get(spelling)) result.push({ from: token.from, to: token.to });
      }
      // Bound memory across long editing sessions.
      if (cache.size > 20000) cache.clear();
      return result;
    }
  };
}
