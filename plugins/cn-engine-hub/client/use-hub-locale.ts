import { useEffect } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { setHubLocaleRpc } from "../shared/contracts.js";

/** Tell the hub server which locale to render UI-facing server messages in. */
export function useHubLocale(locale: string): void {
  const setLocale = useRpc(setHubLocaleRpc);
  useEffect(() => {
    void setLocale({ locale }).catch(() => undefined);
  }, [locale, setLocale]);
}
