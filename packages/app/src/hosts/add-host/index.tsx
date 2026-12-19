import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { router, type Href } from "expo-router";
import { useStore } from "zustand";
import { AddHostMethodModal } from "./internal/add-host-method-modal";
import { createAddHostFlow, type AddHostOptions, type AddHostSession } from "./internal/model";

const Context = createContext<ReturnType<typeof createAddHostFlow> | null>(null);

/** Owns the flow outside screen and appearance lifetimes. Callers own success navigation. */
export function AddHostProvider({ children }: { children: ReactNode }) {
  const [flow] = useState(createAddHostFlow);
  return <Context.Provider value={flow}>{children}</Context.Provider>;
}

export function AddHostFlowHost() {
  const flow = useContext(Context);
  if (!flow) throw new Error("AddHostFlowHost requires AddHostProvider");
  const session = useStore(flow.store, (state) => state.session);
  return session ? <AddHostSessionView key={session.id} session={session} /> : null;
}

export function useAddHost({ onAdded, onDismiss }: AddHostOptions = {}) {
  const flow = useContext(Context);
  if (!flow) throw new Error("useAddHost requires AddHostProvider");
  return useCallback(() => flow.open({ onAdded, onDismiss }), [flow, onAdded, onDismiss]);
}

export function useOpenAddHost() {
  const flow = useContext(Context);
  if (!flow) throw new Error("useOpenAddHost requires AddHostProvider");
  return useCallback((options: AddHostOptions = {}) => flow.open(options), [flow]);
}

function AddHostSessionView({ session }: { session: AddHostSession }) {
  const emailBind = useCallback(() => {
    session.close();
    router.navigate("/devices" as Href);
  }, [session]);
  return <AddHostMethodModal visible onClose={session.close} onEmailBind={emailBind} />;
}
