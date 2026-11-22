// Значки в стиле Atlassian (16 px, цвет — currentColor).
// Контур булавки: острие в (0, 0), головка — круг радиуса 10 с центром в (0, -19).
export const PIN_PATH = 'M0 0C-1.6-5.5-10-11-10-19A10 10 0 1 1 10-19C10-11 1.6-5.5 0 0Z';

export const PlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="fp-icon"><path d="M8 2.5v11M2.5 8h11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" /></svg>
);

export const ImageIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" className="fp-icon fp-icon--muted">
    <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <path d="M4.5 16.5l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <circle cx="15.5" cy="9" r="1.6" fill="currentColor" />
  </svg>
);

// tone: todo | progress | sent (a ring: at a firm) | returned (a red ring: back with the firm) | confirmed (green, a
// tick) | ghost (hollow: the same spot on another floor)
const GLYPH_CLASS = { sent: 'todo fp-pin--sent', returned: 'todo fp-pin--sent fp-pin--returned', confirmed: 'todo fp-pin--confirmed' };
export const PinGlyph = ({ tone }) => (
  <svg width="14" height="16" viewBox="-15 -34 30 35" aria-hidden="true" className={`fp-pin-glyph fp-pin--${GLYPH_CLASS[tone] || tone}`}>
    {(tone === 'sent' || tone === 'returned') && <circle className="fp-pin-ring" cx="0" cy="-19" r="13.5" />}
    <path className="fp-pin-body" d="M0 0C-1.6-5.5-10-11-10-19A10 10 0 1 1 10-19C10-11 1.6-5.5 0 0Z" />
    {tone === 'confirmed' ? <path className="fp-pin-check" d="M-4.6-19.2l3.1 3.2 6.2-6.6" /> : <circle className="fp-pin-dot" cx="0" cy="-19" r="3.6" />}
  </svg>
);

// Картинка пустого состояния: план этажа с булавкой.
export const EmptyPlanArt = () => (
  <svg width="160" height="112" viewBox="0 0 160 112" aria-hidden="true" className="fp-empty-art">
    <rect x="8" y="10" width="144" height="92" rx="6" className="fp-art-sheet" />
    <path d="M20 22h120v68H20zM64 22v30H20M96 90V60h44M64 70v20M96 22v22" className="fp-art-walls" />
    <g transform="translate(112 50)">
      <path className="fp-art-pin" d="M0 0C-1.6-5.5-10-11-10-19A10 10 0 1 1 10-19C10-11 1.6-5.5 0 0Z" />
      <circle className="fp-art-pin-dot" cx="0" cy="-19" r="3.6" />
    </g>
  </svg>
);
