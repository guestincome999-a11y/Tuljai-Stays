import { useEffect, useRef, useState } from 'react';

/** Finish durable preparation while the guest reviews. Never put network work
 * between an enabled Pay button and opening the native checkout. */
export function useReadyPayment<T>(key: string | null, prepare: () => Promise<T>) {
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [result, setResult] = useState<{ key: string; value: T } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!key) return;
    let active = true;
    const run = prepareRef.current;
    const work = queue.current.catch(() => undefined).then(() => (active ? run() : undefined));
    queue.current = work;
    void work
      .then((value) => {
        if (active && value !== undefined) {
          setError(null);
          setResult({ key, value });
        }
      })
      .catch((cause: unknown) => {
        if (active)
          setError({
            key,
            message: cause instanceof Error ? cause.message : 'Could not prepare payment',
          });
      });
    return () => {
      active = false;
    };
  }, [key, revision]);
  return {
    ready: key && result?.key === key ? result.value : null,
    error: key && error?.key === key ? error.message : null,
    retry: () => {
      setError(null);
      setResult(null);
      setRevision((value) => value + 1);
    },
  };
}
