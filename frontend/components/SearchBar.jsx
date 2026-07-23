'use client';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useDebouncedValue } from '../lib/useDebounce';

export function SearchBar({ onResults }) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const debounced = useDebouncedValue(query, 400);

  useEffect(() => {
    let cancelled = false;
    if (!debounced.trim()) {
      onResults({ matchIds: new Set(), expandIds: new Set(), query: '' });
      return undefined;
    }
    setLoading(true);
    api
      .search(debounced.trim())
      .then((res) => {
        if (cancelled) return;
        onResults({
          matchIds: new Set(res.matches.map((m) => m.id)),
          expandIds: new Set(res.expandIds),
          query: debounced.trim(),
        });
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  return (
    <div className="search-bar">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
        <path d="M11 11L14.5 14.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search this thread…"
        aria-label="Search comments"
      />
      {loading && <span className="search-spinner" aria-hidden="true" />}
      {query && (
        <button className="search-clear" onClick={() => setQuery('')} aria-label="Clear search">
          ×
        </button>
      )}
    </div>
  );
}

export function highlightMatch(text, query) {
  if (!query || !text) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  );
}
