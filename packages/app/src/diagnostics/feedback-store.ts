import { create } from "zustand";

interface AppFeedbackState {
  visible: boolean;
  open: () => void;
  close: () => void;
}

export const useAppFeedbackStore = create<AppFeedbackState>((set) => ({
  visible: false,
  open: () => set({ visible: true }),
  close: () => set({ visible: false }),
}));
