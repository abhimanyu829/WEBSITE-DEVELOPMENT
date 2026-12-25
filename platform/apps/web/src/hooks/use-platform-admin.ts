"use client";

import { useEffect, useState } from "react";

export function usePlatformAdmin() {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/whoami", { cache: "no-store", credentials: "same-origin" })
      .then((response) => (response.ok ? response.json() : { isPlatformAdmin: false }))
      .then((data: { isPlatformAdmin?: unknown }) => {
        if (!cancelled) setIsAdmin(Boolean(data?.isPlatformAdmin));
      })
      .catch(() => {
        if (!cancelled) setIsAdmin(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { isAdmin: isAdmin === true, isLoading: isAdmin === null };
}
