import { useEffect, useState } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

function currentPreference() {
  return typeof window !== "undefined" && window.matchMedia?.(QUERY).matches === true;
}

export function usePrefersReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(currentPreference);

  useEffect(() => {
    const preference = window.matchMedia?.(QUERY);
    if (!preference) return undefined;
    const update = (event) => setReducedMotion(event.matches);
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  return reducedMotion;
}
