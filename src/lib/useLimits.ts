import { useEffect, useState } from "react";
import { api, onEvent, type Limits } from "./api";

/** One entry per agent that has saved limits; `undefined` while loading. */
export function useLimits(): Limits[] | undefined {
  const [limits, setLimits] = useState<Limits[]>();

  useEffect(() => {
    const load = () => api.limits().then(setLimits);
    load();
    // The event covers changes; the timer keeps "in 2h" and "3min ago" honest.
    const timer = setInterval(load, 30_000);
    const off = onEvent("limits-updated", load);
    return () => {
      clearInterval(timer);
      off();
    };
  }, []);

  return limits;
}
