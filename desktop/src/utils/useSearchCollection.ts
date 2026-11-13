import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../features/translation/presentation';
import type { RequestOptions } from '../api/client';

/** Cancel old searches and prevent a slow next page from entering a new query. */
export function useSearchCollection<T extends { id: string }>(query: string, fetchPage: (query: string, offset: number, options?: RequestOptions) => Promise<{ items: T[]; has_more: boolean }>) {
  const [items, setItems] = useState<T[]>([]); const [loading, setLoading] = useState(true); const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(''); const [hasMore, setHasMore] = useState(false); const [revision, setRevision] = useState(0);
  const current = useRef<{ abort: AbortController; query: string } | null>(null); const paging = useRef(false);
  useEffect(() => {
    const state = { abort: new AbortController(), query }; current.current = state; paging.current = false; setLoading(true); setLoadingMore(false); setHasMore(false); setError('');
    const timer = setTimeout(() => { void fetchPage(query, 0, { signal: state.abort.signal }).then(data => { if (current.current === state) { setItems(data.items); setHasMore(data.has_more); } }).catch(e => { if (current.current === state && !state.abort.signal.aborted) setError(errorMessage(e)); }).finally(() => { if (current.current === state) setLoading(false); }); }, 200);
    return () => { state.abort.abort(); if (current.current === state) current.current = null; clearTimeout(timer); };
  }, [query, fetchPage, revision]);
  const loadMore = async () => {
    const state = current.current;
    if (!state || state.query !== query || paging.current || loading || !hasMore) return;
    paging.current = true; setLoadingMore(true); setError('');
    try { const data = await fetchPage(query, items.length, { signal: state.abort.signal }); if (current.current === state) { setItems(old => [...old, ...data.items.filter(row => !old.some(existing => existing.id === row.id))]); setHasMore(data.has_more); } }
    catch (e) { if (current.current === state && !state.abort.signal.aborted) setError(errorMessage(e)); }
    finally { if (current.current === state) { paging.current = false; setLoadingMore(false); } }
  };
  return { items, setItems, loading, loadingMore, error, hasMore, loadMore, retry: useCallback(() => setRevision(value => value + 1), []) };
}
