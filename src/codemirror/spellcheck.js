import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';
import { editorSettingsFacet } from './editorSettings.js';

const mark = Decoration.mark({
  class: 'cm-spelling',
  attributes: { title: 'Possible spelling mistake (British English)' }
});
const setRanges = StateEffect.define();

export const spellcheckPlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.decorations = Decoration.none;
    this.revision = 0;
    this.configure();
  }
  configure() {
    if (this.view.state.facet(editorSettingsFacet).spellcheck) {
      if (!this.worker) {
        this.worker = new Worker(new URL('../spellcheck/worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }) => {
          if (data.failed) {
            this.stop();
            this.view.dispatch({ effects: setRanges.of([]) });
            return;
          }
          // Ignore results for text edited or disabled while work was pending.
          if (data.revision !== this.revision) return;
          this.view.dispatch({ effects: setRanges.of(data.ranges) });
        };
        this.worker.onerror = () => {
          this.stop();
          this.view.dispatch({ effects: setRanges.of([]) });
        };
      }
      this.schedule();
    } else this.stop();
  }
  schedule() {
    clearTimeout(this.timer);
    const revision = ++this.revision;
    this.timer = setTimeout(() => {
      this.worker?.postMessage({ revision, source: this.view.state.doc.toString() });
    }, 500);
  }
  update(update) {
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) {
        if (effect.is(setRanges)) this.decorations = Decoration.set(effect.value.map(({ from, to }) => mark.range(from, to)), true);
      }
    }
    if (update.startState.facet(editorSettingsFacet).spellcheck !== update.state.facet(editorSettingsFacet).spellcheck) {
      this.configure();
    } else if (update.docChanged && this.worker) {
      this.decorations = Decoration.none;
      this.schedule();
    }
  }
  stop() {
    ++this.revision;
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.decorations = Decoration.none;
  }
  destroy() { this.stop(); }
}, { decorations: plugin => plugin.decorations });

export const spellcheckExtension = [spellcheckPlugin, EditorView.theme({
  '.cm-spelling': {
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationColor: '#f87171',
    textUnderlineOffset: '3px'
  }
})];
