import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

interface PollingOptions<T> {
  intervalMs?: number;
  /** Keep polling? */
  shouldPoll?: (data: T | undefined) => boolean;
  enabled?: boolean;
  /** Reset key. */
  key?: string;
}

/** Polling data hook. */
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
  /** Last good value. */
  const last = useRef<T | undefined>(undefined);
  const generation = useRef(0);

  const run = useCallback(
    async (gen: number) => {
      if (timer.current) clearTimeout(timer.current);
      setLoading(true);
      let value: T | undefined = last.current;
      let rejected = false;
      try {
        value = await fetcherRef.current();
        if (gen !== generation.current) return;
        last.current = value;
        setData(value);
        setError(null);
      } catch (e) {
        if (gen !== generation.current) return;
        // Auth errors
        const status = (e as { status?: number }).status;
        rejected = status === 401 || status === 429 || status === 503;
        setError((e as Error).message);
      } finally {
        if (gen === generation.current) setLoading(false);
      }
      if (!rejected && shouldPollRef.current(value) && AppState.currentState === 'active') {
        timer.current = setTimeout(() => void run(gen), intervalMs);
      }
    },
    [intervalMs],
  );

  const refresh = useCallback(() => run(generation.current), [run]);

  useEffect(() => {
    if (!enabled) return;
    const gen = ++generation.current;
    last.current = undefined;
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
