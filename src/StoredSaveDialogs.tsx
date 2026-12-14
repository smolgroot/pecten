import { Download, Play, RotateCcw, X } from 'lucide-react'
import type { SaveProblem, SaveProblemAnswer } from './storedSave'

/** Shown instead of starting a game whose stored save could not be loaded. */
export function LaunchSaveDialog({ name, problem, onAnswer, onDownload }: { name: string; problem: SaveProblem; onAnswer: (answer: SaveProblemAnswer) => void; onDownload: (data: Uint8Array) => void }) {
  const rejectedData = problem.kind === 'rejected' ? problem.data : null
  return (
    <div className="settings-backdrop" role="presentation">
      <section className="settings-modal leave-modal" role="alertdialog" aria-modal="true" aria-labelledby="launch-save-title" aria-describedby="launch-save-text">
        <div className="settings-modal-heading"><div><p className="eyebrow">GAME NOT STARTED</p><h2 id="launch-save-title">Save not loaded</h2></div><button className="modal-close" onClick={() => onAnswer('cancel')} aria-label="Cancel"><X size={18} /></button></div>
        <div id="launch-save-text" className="leave-modal-text">
          {problem.kind === 'failedRead'
            ? <p>This browser could not read the stored save of <strong>{name}</strong>. The save may be intact, so try again first.</p>
            : <p>The stored save of <strong>{name}</strong> is corrupt or does not fit this cartridge, so Pecten cannot use it.{rejectedData && ' You can download its data to recover it elsewhere.'}</p>}
          <p>If you start without it, the stored save is kept. Until you agree to replace it, nothing is stored, and leaving the game loses your progress.</p>
          {problem.kind === 'failedRead' && <p className="save-import-error">{problem.message}</p>}
        </div>
        <div className="leave-actions">
          {problem.kind === 'failedRead' && <button type="button" className="primary-button" onClick={() => onAnswer('retry')} autoFocus><RotateCcw size={17} /> Try again</button>}
          {rejectedData && <button type="button" className="primary-button" onClick={() => onDownload(rejectedData)} autoFocus><Download size={17} /> Download save data</button>}
          <button type="button" className="secondary-button" onClick={() => onAnswer('startWithoutSave')}><Play size={17} /> Start without the save</button>
          <button type="button" className="secondary-button" onClick={() => onAnswer('cancel')}>Cancel</button>
        </div>
      </section>
    </div>
  )
}

/** Shown when a game that runs without its stored save writes a new one. */
export function ReplaceSaveDialog({ name, onReplace, onKeep }: { name: string; onReplace: () => void; onKeep: () => void }) {
  return (
    <div className="settings-backdrop" role="presentation">
      <section className="settings-modal leave-modal" role="alertdialog" aria-modal="true" aria-labelledby="replace-save-title" aria-describedby="replace-save-text">
        <div className="settings-modal-heading"><div><p className="eyebrow">PAUSED</p><h2 id="replace-save-title">Replace the stored save?</h2></div></div>
        <div id="replace-save-text" className="leave-modal-text">
          <p><strong>{name}</strong> has written a new save, but its stored save could not be loaded when it started. Storing the new save replaces the old one for good.</p>
          <p>If you keep the old save, nothing from this session is stored. You can still replace it later, or download the new save, from the Saves dialog.</p>
        </div>
        <div className="leave-actions">
          <button type="button" className="primary-button" onClick={onKeep} autoFocus>Keep the old save</button>
          <button type="button" className="secondary-button" onClick={onReplace}>Replace it with the new save</button>
        </div>
      </section>
    </div>
  )
}
