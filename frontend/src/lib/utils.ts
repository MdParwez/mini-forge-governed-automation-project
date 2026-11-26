import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const pct = (x?: number | null) => (x == null ? "–" : `${Math.round(x * 100)}%`);
export const money = (x?: number | null, d = 4) => `$${(x ?? 0).toFixed(d)}`;
export const num = (x?: number | null) => (x == null ? "–" : Number(x).toLocaleString());
export const nice = (s?: string | null) => (s ? String(s).replaceAll("_", " ") : "–");
export const sentence = (s?: string | null) => {
  const t = nice(s);
  return t === "–" ? t : t.charAt(0).toUpperCase() + t.slice(1);
};
export const time = (ts?: string) => (ts ? ts.slice(11, 19) : "");
