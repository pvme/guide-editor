import { Compartment, StateField } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, WidgetType, gutter } from '@codemirror/view';

const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];

// Myers line diff, with a bounded search for completely rewritten large files.
// The fallback still shows every removed/added line, with common ends retained.
export function diffLines(before, after) {
  const a = lines(before), b = lines(after);
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const old = a.slice(start, a.length - end), next = b.slice(start, b.length - end);
  let middle, approximate = false;
  const frontier = new Map([[1, 0]]), trace = [];
  search: for (let depth = 0; depth <= Math.min(old.length + next.length, 256); depth++) {
    trace.push(new Map(frontier));
    for (let k = -depth; k <= depth; k += 2) {
      let x = k === -depth || (k !== depth && (frontier.get(k - 1) ?? -1) < (frontier.get(k + 1) ?? -1))
        ? frontier.get(k + 1) ?? 0 : (frontier.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < old.length && y < next.length && old[x] === next[y]) { x++; y++; }
      frontier.set(k, x);
      if (x < old.length || y < next.length) continue;
      middle = [];
      for (let d = trace.length - 1; d >= 0; d--) {
        const previous = trace[d], diagonal = x - y;
        const previousK = diagonal === -d || (diagonal !== d && (previous.get(diagonal - 1) ?? -1) < (previous.get(diagonal + 1) ?? -1))
          ? diagonal + 1 : diagonal - 1;
        const previousX = previous.get(previousK) ?? 0, previousY = previousX - previousK;
        while (x > previousX && y > previousY) { middle.push({ type: 'equal', text: old[--x] }); y--; }
        if (d > 0) middle.push(x === previousX
          ? { type: 'add', text: next[--y] }
          : { type: 'remove', text: old[--x] });
      }
      middle.reverse();
      break search;
    }
  }
  if (!middle) {
    approximate = true;
    middle = [...old.map(text => ({ type: 'remove', text })), ...next.map(text => ({ type: 'add', text }))];
  }
  const rows = [
    ...a.slice(0, start).map(text => ({ type: 'equal', text })),
    ...middle,
    ...(end ? a.slice(-end).map(text => ({ type: 'equal', text })) : []),
  ];
  let oldLine = 1, newLine = 1;
  for (const row of rows) {
    row.oldLine = row.type === 'add' ? null : oldLine++;
    row.newLine = row.type === 'remove' ? null : newLine++;
  }
  let offset = 0, inChange = false;
  const changePositions = [];
  for (const row of rows) {
    if (row.type === 'equal') inChange = false;
    else if (!inChange) { changePositions.push(offset); inChange = true; }
    if (row.type !== 'remove') offset += row.text.length;
  }
  return { rows, approximate, changePositions, additions: rows.filter(row => row.type === 'add').length,
    deletions: rows.filter(row => row.type === 'remove').length };
}

class RemovedLines extends WidgetType {
  constructor(rows) { super(); this.rows = rows; }
  eq(other) { return JSON.stringify(this.rows) === JSON.stringify(other.rows); }
  toDOM(view) {
    const block = view.dom.ownerDocument.createElement('div');
    block.className = 'cm-review-removed';
    block.contentEditable = 'false';
    block.setAttribute('aria-label', 'Removed lines from base');
    for (const row of this.rows) {
      const line = block.appendChild(block.ownerDocument.createElement('div'));
      const number = line.appendChild(block.ownerDocument.createElement('span'));
      number.className = 'cm-review-removed-number';
      number.textContent = `${row.oldLine} −`;
      number.setAttribute('aria-label', `Base line ${row.oldLine}, removed`);
      const code = line.appendChild(block.ownerDocument.createElement('span'));
      code.textContent = row.text.replace(/\n$/, '') || ' ';
      if (!row.text.endsWith('\n')) {
        const eof = line.appendChild(block.ownerDocument.createElement('span'));
        eof.className = 'cm-review-no-newline';
        eof.textContent = ' ⤶ No newline at end of file';
      }
    }
    return block;
  }
}

export function reviewDiffField(base) {
  const build = state => {
    const diff = diffLines(base, state.doc.toString());
    const decorations = [], oldNumbers = new Map(), additions = new Set(), changes = [];
    let nextLine = 1, removed = [];
    const position = () => nextLine <= state.doc.lines ? state.doc.line(nextLine).from : state.doc.length;
    const flushRemoved = () => {
      if (!removed.length) return;
      const at = position();
      decorations.push(Decoration.widget({ widget: new RemovedLines(removed), block: true,
        side: nextLine > state.doc.lines ? 1 : -1 }).range(at));
      changes.push(at);
      removed = [];
    };
    for (const row of diff.rows) {
      if (row.type === 'remove') { removed.push(row); continue; }
      flushRemoved();
      const at = position();
      if (row.type === 'add') {
        decorations.push(Decoration.line({ class: 'cm-review-added' }).range(at));
        additions.add(at);
        changes.push(at);
      } else oldNumbers.set(at, row.oldLine);
      nextLine++;
    }
    flushRemoved();
    return { ...diff, decorations: Decoration.set(decorations, true), oldNumbers, addedPositions: additions,
      changes: [...new Set(changes)].sort((a, b) => a - b) };
  };
  return StateField.define({ create: build, update(value, transaction) {
    return transaction.docChanged ? build(transaction.state) : value;
  }, provide: field => EditorView.decorations.from(field, value => value.decorations) });
}

class DiffNumber extends GutterMarker {
  constructor(label) { super(); this.label = label; }
  eq(other) { return other.label === this.label; }
  toDOM(view) { const span = view.dom.ownerDocument.createElement('span'); span.textContent = this.label; return span; }
}

export const reviewDiffCompartment = new Compartment();
export function reviewDiffExtension(base) {
  if (typeof base !== 'string') return [];
  const field = reviewDiffField(base);
  return [field, gutter({ class: 'cm-review-old-lines',
    lineMarker(view, line) {
      const diff = view.state.field(field);
      return new DiffNumber(diff.addedPositions.has(line.from) ? '+' : String(diff.oldNumbers.get(line.from) ?? ''));
    }, initialSpacer: () => new DiffNumber('00000'),
    lineMarkerChange: update => update.docChanged,
  }), EditorView.theme({
    '.cm-line.cm-review-added, .cm-line.cm-review-added.cm-activeLine': { backgroundColor: '#16432f', boxShadow: 'inset 3px 0 #4ade80' },
    '.cm-review-removed': { backgroundColor: '#4b242c', color: '#fecdd3', borderLeft: '3px solid #fb7185', padding: '0 6px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
    '.cm-review-removed-number': { display: 'inline-block', minWidth: '5ch', marginRight: '1ch', color: '#fda4af', userSelect: 'none' },
    '.cm-review-no-newline': { color: '#fda4af', fontStyle: 'italic', fontSize: '0.85em' },
    '.cm-review-old-lines': { color: '#94a3b8', minWidth: '5ch' },
    '.cm-review-old-lines .cm-gutterElement': { padding: '0 6px' },
  })];
}
