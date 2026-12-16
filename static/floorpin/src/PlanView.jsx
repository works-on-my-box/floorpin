// План этажа: картинка и слой SVG с булавками. Клик по булавке — заявка; перетаскивание — перенос;
// в режиме «Place on plan» клик по плану ставит булавку.
// A click on a pin selects it (its card opens next to the plan). A pin shows the letter of its kind of work, a ring
// when it is at a firm; pins of a selected group are highlighted, the other pins are dimmed, and the group's pins on
// other floors are drawn hollow on top of the pins, a little to the side (they are often at the same point).
// The firm's side: a request back with the firm has a red ring; a confirmed one is a green pin with a tick.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toFraction, isDrag, grabOffset, dragTo, STATUS_LABELS } from '../../../src/logic.js';

const PIN_PATH = 'M0 0C-1.6-5.5-10-11-10-19A10 10 0 1 1 10-19C10-11 1.6-5.5 0 0Z';
const GHOST_SHIFT = { x: 12, y: -3 }; // px
export const CHECK_PATH = 'M-4.6-19.2l3.1 3.2 6.2-6.6';

export default function PlanView({ src, floor, pins, ghosts = [], selectedKey, canEdit, placing, onPlace, onMove, onSelect, onLoaded }) {
  const img = useRef(null);
  const [size, setSize] = useState(null);
  const [drag, setDrag] = useState(null); // {key, sx, sy, x, y, moved}
  const [focusKey, setFocusKey] = useState(null);
  const [hoverKey, setHoverKey] = useState(null);

  useLayoutEffect(() => {
    const el = img.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth) setSize({ w: el.clientWidth, h: el.clientHeight }); };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [src]);

  useEffect(() => { setDrag(null); }, [floor.id]);

  const rect = () => img.current.getBoundingClientRect();

  function down(e, row) {
    if (e.button !== 0 || placing) return;
    e.stopPropagation();
    if (!canEdit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const off = grabOffset(row.pin, toFraction(e.clientX, e.clientY, rect()) || row.pin);
    setDrag({ key: row.key, sx: e.clientX, sy: e.clientY, x: row.pin.x, y: row.pin.y, off, moved: false });
  }

  function move(e) {
    if (!drag) return;
    const moved = drag.moved || isDrag(e.clientX - drag.sx, e.clientY - drag.sy);
    if (!moved) return;
    const p = toFraction(e.clientX, e.clientY, rect());
    if (p) setDrag({ ...drag, ...dragTo(p, drag.off), moved: true });
  }

  function up(e, row) {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    if (d.moved) onMove(row.key, d.x, d.y);
    else onSelect(row.key);
    e.stopPropagation();
  }

  function click(e, row) {
    // без права менять pointerdown не ведёт перетаскивание — клик открывает заявку
    if (!canEdit && !placing) { e.stopPropagation(); onSelect(row.key); }
  }

  function planClick(e) {
    if (!placing) return;
    const p = toFraction(e.clientX, e.clientY, rect());
    if (p) onPlace(p.x, p.y);
  }

  const shown = pins
    .map((r) => (drag && drag.key === r.key ? { ...r, pin: { ...r.pin, x: drag.x, y: drag.y } } : r))
    .sort((a, b) => a.pin.y - b.pin.y);
  const tipKey = drag ? drag.key : hoverKey || focusKey;
  const tipRow = tipKey && shown.find((r) => r.key === tipKey);

  return (
    <div className={`fp-plan${placing ? ' fp-plan--placing' : ''}${drag && drag.moved ? ' fp-plan--dragging' : ''}`} onClick={planClick}>
      <img
        ref={img} src={src} alt={`Floor plan of ${floor.name}`} draggable={false}
        onLoad={() => { setSize({ w: img.current.clientWidth, h: img.current.clientHeight }); onLoaded && onLoaded(); }}
      />
      {size && (
        <svg className="fp-pins" width={size.w} height={size.h} role="group" aria-label={`Requests on ${floor.name}`}>
          {shown.map((r) => {
            const px = r.pin.x * size.w;
            const py = r.pin.y * size.h;
            const active = tipKey === r.key || selectedKey === r.key;
            const mark = r.mark || {};
            return (
              <g
                key={r.key}
                className={`fp-pin fp-pin--${r.status.group}${active ? ' fp-pin--active' : ''}${canEdit ? ' fp-pin--movable' : ''}${mark.hl ? ' fp-pin--hl' : ''}${mark.ring ? ' fp-pin--sent' : ''}${mark.jobState === 'returned' ? ' fp-pin--returned' : ''}${mark.jobState === 'confirmed' ? ' fp-pin--confirmed' : ''}${mark.dim && !active ? ' fp-pin--dim' : ''}`}
                transform={`translate(${px.toFixed(1)} ${py.toFixed(1)})`}
                tabIndex={placing ? -1 : 0}
                role="button"
                aria-label={`${r.key}: ${r.summary}. ${r.status.name}.${mark.kindLabel ? ` ${mark.kindLabel}.` : ''}${mark.stateLabel ? ` ${mark.stateLabel}.` : mark.ring ? ' At a firm.' : ''} Show details`}
                data-key={r.key}
                onPointerDown={(e) => down(e, r)}
                onPointerMove={move}
                onPointerUp={(e) => up(e, r)}
                onPointerCancel={() => setDrag(null)}
                onClick={(e) => click(e, r)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r.key); } }}
                onMouseEnter={() => setHoverKey(r.key)}
                onMouseLeave={() => setHoverKey((k) => (k === r.key ? null : k))}
                onFocus={() => setFocusKey(r.key)}
                onBlur={() => setFocusKey((k) => (k === r.key ? null : k))}
              >
                <circle className="fp-pin-hit" cx="0" cy="-17" r="16" />
                <g className="fp-pin-shape">
                  {mark.hl && <circle className="fp-pin-halo" cx="0" cy="-19" r="17" />}
                  {mark.ring && <circle className="fp-pin-ring" cx="0" cy="-19" r="13.5" />}
                  <path className="fp-pin-body" d={PIN_PATH} />
                  {mark.jobState === 'confirmed' ? <path className="fp-pin-check" d={CHECK_PATH} />
                    : mark.letter ? <text className="fp-pin-letter" x="0" y="-15">{mark.letter}</text> : <circle className="fp-pin-dot" cx="0" cy="-19" r="3.6" />}
                </g>
              </g>
            );
          })}
          {ghosts.map((g) => (
            <g key={`ghost-${g.key}`} className="fp-pin fp-pin--ghost" data-ghost={g.key}
              transform={`translate(${(g.x * size.w + GHOST_SHIFT.x).toFixed(1)} ${(g.y * size.h + GHOST_SHIFT.y).toFixed(1)})`} aria-hidden="true">
              <path className="fp-pin-body" d={PIN_PATH} />
              {g.letter ? <text className="fp-pin-letter" x="0" y="-15">{g.letter}</text> : <circle className="fp-pin-dot" cx="0" cy="-19" r="3.6" />}
            </g>
          ))}
        </svg>
      )}
      {size && tipRow && (
        <Tooltip row={tipRow} px={tipRow.pin.x * size.w} py={tipRow.pin.y * size.h} width={size.w} dragging={!!(drag && drag.moved)} />
      )}
    </div>
  );
}

function Tooltip({ row, px, py, width, dragging }) {
  const el = useRef(null);
  useLayoutEffect(() => {
    // позиция — через CSSOM (style-атрибуты закрыты CSP), край плана — не дальше 8 px
    const t = el.current;
    if (!t) return;
    const half = t.offsetWidth / 2;
    const left = Math.min(Math.max(px, half + 8), Math.max(half + 8, width - half - 8));
    const below = py - 40 - t.offsetHeight < 0; // булавка у верхнего края — подсказка под ней
    t.style.left = `${left}px`;
    t.style.top = below ? `${py + 8}px` : `${py - 40 - t.offsetHeight}px`;
  });
  return (
    <div ref={el} className="fp-tooltip" role="tooltip">
      <span className="fp-tooltip-key">{row.key}</span> {row.summary}
      {!dragging && <span className="fp-tooltip-status"> · {row.status.name || STATUS_LABELS[row.status.group]}</span>}
    </div>
  );
}
