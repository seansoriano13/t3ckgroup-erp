import { formatDateWith } from "@/utils/formatDate";

/** "Dec 10, 2026, 9:30 AM" */
export const formatWhen = (iso) =>
  formatDateWith(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }, { time: true });
