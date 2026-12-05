import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { User } from "@/features/auth/api/types";
import { resetLogoutOnce } from "@/features/auth/model/shouldLogoutOn401";

/** 登录态以 HttpOnly Cookie 为准；这里只持久化用户资料供壳层展示。 */
export const AUTH_STORAGE_KEY = "zhange-stats-auth";

interface AuthState {
  user: User | null;
  setUser: (user: User) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      setUser: (user) => {
        resetLogoutOnce();
        set({ user });
      },
      logout: () => set({ user: null }),
    }),
    {
      name: AUTH_STORAGE_KEY,
      partialize: (s) => ({ user: s.user }),
    },
  ),
);
