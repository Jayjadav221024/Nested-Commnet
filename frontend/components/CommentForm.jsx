'use client';
import { useState, useRef, useEffect } from 'react';

export function CommentForm({ onSubmit, onCancel, placeholder = 'Add a comment…', autoFocus = false, submitLabel = 'Post' }) {
  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!value.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(value.trim());
      setValue('');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="comment-form" onSubmit={handleSubmit}>
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        rows={2}
        maxLength={4000}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleSubmit(e);
          if (e.key === 'Escape' && onCancel) onCancel();
        }}
      />
      <div className="comment-form__actions">
        {onCancel && (
          <button type="button" className="btn btn--ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn btn--primary" disabled={!value.trim() || submitting}>
          {submitting ? <span className="spinner" aria-hidden="true" /> : submitLabel}
        </button>
      </div>
    </form>
  );
}
