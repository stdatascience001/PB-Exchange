import React, { useEffect } from 'react';

// In-page confirm popup (instead of the browser's window.confirm): title, message, OK + Cancel.
// Enter = OK, Escape / outside click = Cancel.
interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: React.ReactNode;
  okText?: string;
  cancelText?: string;
  // Colour of the OK button (green for Accept, red for a removal, ...)
  okClassName?: string;
  busy?: boolean;
  onOk: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open, title, message, okText = 'OK', cancelText = 'Cancel',
  okClassName = 'bg-[#059669] hover:bg-[#047857]', busy = false, onOk, onCancel,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
      else if (e.key === 'Enter' && !busy) { e.preventDefault(); onOk(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onOk, onCancel]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" onMouseDown={() => !busy && onCancel()}>
      <div className="bg-white rounded-md shadow-xl w-full max-w-md text-xs" onMouseDown={e => e.stopPropagation()}>
        <div className="bg-[#152847] text-white font-bold text-sm px-4 py-2.5 rounded-t-md">{title}</div>
        <div className="px-4 py-4 text-slate-700 text-[13px] leading-relaxed whitespace-pre-line">{message}</div>
        <div className="flex justify-end gap-2 px-4 pb-4">
          <button type="button" disabled={busy} onClick={onCancel}
            className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-bold disabled:opacity-50">
            {cancelText}
          </button>
          <button type="button" autoFocus disabled={busy} onClick={onOk}
            className={`px-4 py-1.5 text-white rounded font-bold disabled:opacity-50 ${okClassName}`}>
            {busy ? '...' : okText}
          </button>
        </div>
      </div>
    </div>
  );
};
