// Форма нового этажа: имя и картинка плана. Используется в пустом состоянии и в окне «Add floor».
import { useEffect, useRef, useState } from 'react';
import { call } from './api.js';
import { readImage, preparePlan } from './image.js';
import { cleanFloorName, FLOOR_NAME_MAX } from '../../../src/logic.js';
import { ImageIcon } from './icons.jsx';

export default function AddFloorForm({ suggestedName, onAdded, onCancel, autoFocus }) {
  const [name, setName] = useState(suggestedName || '');
  const [file, setFile] = useState(null); // {file, bitmap, preview}
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef(null);
  const nameInput = useRef(null);

  useEffect(() => { if (autoFocus && nameInput.current) nameInput.current.focus(); }, [autoFocus]);
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.preview); }, [file]);

  async function pick(f) {
    if (!f) return;
    setError('');
    try {
      const bitmap = await readImage(f);
      setFile({ file: f, bitmap, preview: URL.createObjectURL(f) });
    } catch (e) {
      setFile(null);
      setError(e.message);
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const n = cleanFloorName(name);
    if (!n) { setError('Give the floor a name.'); nameInput.current && nameInput.current.focus(); return; }
    if (!file) { setError('Choose an image of the floor plan.'); return; }
    setBusy(true);
    setError('');
    try {
      const plan = await preparePlan(file.file, file.bitmap);
      const r = await call('addFloor', { name: n, fileName: plan.fileName, mime: plan.mime, w: plan.w, h: plan.h, data: plan.data });
      onAdded(r.building, r.floor);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  const dropProps = {
    onDragOver: (e) => { e.preventDefault(); setDragOver(true); },
    onDragLeave: () => setDragOver(false),
    onDrop: (e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files && e.dataTransfer.files[0]); },
  };

  return (
    <form className="fp-form" onSubmit={submit} noValidate>
      <div className="fp-field">
        <label htmlFor="fp-floor-name" className="fp-label">Floor name<span className="fp-required" aria-hidden="true"> *</span></label>
        <input
          id="fp-floor-name" ref={nameInput} className="fp-input" type="text" value={name} maxLength={FLOOR_NAME_MAX}
          placeholder="e.g. Level 3" autoComplete="off" onChange={(e) => setName(e.target.value)} disabled={busy}
        />
      </div>
      <div className="fp-field">
        <span className="fp-label" id="fp-plan-label">Floor plan image<span className="fp-required" aria-hidden="true"> *</span></span>
        <div className={`fp-drop${dragOver ? ' fp-drop--over' : ''}${file ? ' fp-drop--has' : ''}`} {...dropProps}>
          {file ? (
            <>
              <img className="fp-drop-preview" src={file.preview} alt="" />
              <div className="fp-drop-text">
                <span className="fp-drop-name">{file.file.name}</span>
                <span className="fp-subtle">{file.bitmap.width} × {file.bitmap.height} px</span>
              </div>
              <button type="button" className="fp-btn fp-btn--subtle" onClick={() => input.current.click()} disabled={busy}>Change</button>
            </>
          ) : (
            <>
              <ImageIcon />
              <div className="fp-drop-text">
                <span>Drop an image here or</span>
                <button type="button" className="fp-btn fp-btn--link" onClick={() => input.current.click()} aria-describedby="fp-plan-help">choose a file</button>
              </div>
            </>
          )}
          <input
            ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="fp-hidden" aria-labelledby="fp-plan-label"
            onChange={(e) => { pick(e.target.files && e.target.files[0]); e.target.value = ''; }}
          />
        </div>
        <span id="fp-plan-help" className="fp-help">PNG, JPG or WebP. Large images are scaled down to 2000 px.</span>
      </div>
      {error && <div className="fp-form-error" role="alert">{error}</div>}
      <div className="fp-form-actions">
        {onCancel && <button type="button" className="fp-btn fp-btn--subtle" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button type="submit" className="fp-btn fp-btn--primary" disabled={busy}>
          {busy && <span className="fp-spinner fp-spinner--inverse" aria-hidden="true" />}
          {busy ? 'Adding floor…' : 'Add floor'}
        </button>
      </div>
    </form>
  );
}
