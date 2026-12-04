import katex from 'katex';

export const KIND = 'rich-paste:math';

const options = (display) => ({
  displayMode: !!display,
  throwOnError: false,
  errorColor: '#b00020',
  trust: false,
  output: 'htmlAndMathml',
  maxSize: 50,
});

export function mathDefinition(host) {
  return {
    render(el, value, { display } = {}) {
      el.classList.add('rich-paste-math');
      katex.render(value, el, options(display));
      const error = el.querySelector('.katex-error');
      if (error) error.title = host.ui.t('Invalid LaTeX formula');
    },
    toText(value, { display } = {}) {
      const delimiter = display ? '$$' : '$';
      return delimiter + value + delimiter;
    },
    toHtml(value, { display } = {}) {
      return katex.renderToString(value, options(display));
    },
    // One click: the formula itself becomes editable (MathLive) – the caret where it was clicked,
    // Enter or a click elsewhere keeps the change, Esc drops it. The stored value stays LaTeX.
    async editInPlace(el, value, { at } = {}) {
      const { MathfieldElement } = await import('mathlive');
      // KaTeX's fonts are already loaded (the same files); no sounds
      MathfieldElement.fontsDirectory = null;
      MathfieldElement.soundsDirectory = null;
      const was = el.getBoundingClientRect(); // (the set formula, before the editor takes its place)
      return new Promise((resolve) => {
        const mf = new MathfieldElement();
        mf.mathVirtualKeyboardPolicy = 'manual';
        mf.className = 'rich-paste-mathfield';
        mf.value = value;
        el.replaceChildren(mf);
        let done = false;
        const end = (v) => { if (done) return; done = true; resolve(v); };
        // (capture: MathLive never sees Enter / Esc; other keys go to it)
        mf.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(null); } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); end(mf.value); }
        }, { capture: true });
        mf.addEventListener('focusout', () => end(mf.value));
        requestAnimationFrame(() => {
          mf.focus();
          if (at) {
            // the same place in the editor, which is a little wider than the set formula
            // (the formula inside the field: the field has padding round it)
            const inner = mf.shadowRoot && mf.shadowRoot.querySelector('.ML__latex');
            const now = (inner || mf).getBoundingClientRect();
            const x = was.width ? now.left + ((at.x - was.left) / was.width) * now.width : at.x;
            // (the height matters too: a subscript sits lower than the line)
            const y = was.height ? now.top + ((at.y - was.top) / was.height) * now.height : at.y;
            const off = mf.getOffsetFromPoint(x, y);
            if (off >= 0) mf.position = off;
          }
        });
      });
    },
    async edit(value) {
      let input = value;
      let marker = '';
      let title = host.ui.t('Edit formula');
      if (/[\r\n]/.test(value)) {
        // The host uses a single-line input; removing a newline can extend a TeX comment.
        let i = 0;
        do { marker = i ? `⟨${i}↵⟩` : '⟨↵⟩'; i++; } while (value.includes(marker));
        input = value.replace(/\r\n?|\n/g, marker);
        title = host.ui.t('Edit formula ({break} marks a line break)').replace('{break}', marker);
      }
      const result = await host.ui.prompt({ title, value: input });
      if (result === null) return null;
      if (result === input.trim()) return value;
      return marker ? result.replaceAll(marker, '\n') : result;
    },
  };
}
