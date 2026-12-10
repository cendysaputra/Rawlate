import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

interface PollingOptions<T> {
  intervalMs?: number;
  /** Lanjut polling selama fungsi ini true (mis. job masih diproses). */
  shouldPoll?: (data: T | undefined) => boolean;
  enabled?: boolean;
  /** Ganti nilai ini (mis. id job, URL server) untuk memulai ulang. */
  key?: string;
}

/**
 * Ambil data, lalu ulangi setiap `intervalMs` selama `shouldPoll(data)` true dan app aktif.
 * `refresh()` mengambil ulang sekaligus menyalakan polling lagi (mis. setelah edit memicu render ulang).
 */
export function usePolling<T>(fetcher: () => Promise<T>, options: PollingOptions<T> = {}) {
  const { intervalMs = 2000, shouldPoll = () => false, enabled = true, key = '' } = options;
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const fetcherRef = useRef(fetcher);
  const shouldPollRef = useRef(shouldPoll);
  fetcherRef.current = fetcher;
  shouldPollRef.current = shouldPoll;

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);

  const run = useCallback(
    async (gen: number) => {
      if (timer.current) clearTimeout(timer.current);
      setLoading(true);
      let value: T | undefined;
      try {
        value = await fetcherRef.current();
        if (gen !== generation.current) return;
        setData(value);
        setError(null);
      } catch (e) {
        if (gen !== generation.current) return;
        setError((e as Error).message);
      } finally {
        if (gen === generation.current) setLoading(false);
      }
      if (shouldPollRef.current(value) && AppState.currentState === 'active') {
        timer.current = setTimeout(() => void run(gen), intervalMs);
      }
    },
    [intervalMs],
  );

  const refresh = useCallback(() => run(generation.current), [run]);

  useEffect(() => {
    if (!enabled) return;
    const gen = ++generation.current;
    void run(gen);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && gen === generation.current) void run(gen);
    });
    return () => {
      generation.current++;
      if (timer.current) clearTimeout(timer.current);
      sub.remove();
    };
  }, [enabled, key, run]);

  return { data, error, loading, refresh, setData };
}
