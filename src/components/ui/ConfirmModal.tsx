import React, { useEffect, useRef } from 'react';
import { AlertTriangle, Lock, RotateCw, ShieldAlert, X } from 'lucide-react';

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: React.ReactNode;
  details?: string | null;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'crimson';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  description,
  details,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}) => {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    cancelBtnRef.current?.focus();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, loading, onCancel]);

  if (!open) return null;

  const icon =
    tone === 'warning' ? (
      <AlertTriangle className="w-5 h-5 text-status-warning" strokeWidth={1.75} />
    ) : tone === 'crimson' ? (
      <Lock className="w-5 h-5 text-accent-bright" strokeWidth={1.75} />
    ) : (
      <ShieldAlert className="w-5 h-5 text-status-danger" strokeWidth={1.75} />
    );

  const badgeBg =
    tone === 'warning'
      ? 'bg-status-warning/15 border-status-warning/30'
      : 'bg-accent/15 border-accent/35';

  const confirmStyle =
    tone === 'warning'
      ? 'bg-status-warning hover:opacity-90 text-[#140B0E]'
      : 'bg-accent hover:bg-accent-hover text-accent-fg shadow-crimson';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bx-confirm-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onClick={() => {
        if (!loading) onCancel();
      }}
    >
      <div
        className="max-w-md w-full bx-panel p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-[10px] border flex items-center justify-center shrink-0 ${badgeBg}`}>
              {icon}
            </div>
            <div>
              <h3
                id="bx-confirm-modal-title"
                className="font-display text-sm font-bold text-content-primary"
              >
                {title}
              </h3>
              <p className="text-[11px] text-content-muted mt-0.5">
                Confirm action before continuing
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            aria-label="Close dialog"
            className="p-1.5 rounded-[6px] text-content-muted hover:text-content-primary hover:bg-surface-tertiary transition-colors disabled:opacity-40"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="text-xs text-content-secondary leading-relaxed space-y-2">
          {description}
        </div>

        {details && (
          <div className="p-2.5 bx-well font-data text-[11px] text-content-muted break-all">
            {details}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="px-3.5 py-1.5 rounded-[6px] bx-control hover:bg-surface-tertiary text-content-primary text-xs font-medium transition-colors disabled:opacity-40"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className={`px-4 py-1.5 rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 transition-all disabled:opacity-50 ${confirmStyle}`}
          >
            {loading && <RotateCw className="w-3.5 h-3.5 animate-spin" strokeWidth={2} />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
