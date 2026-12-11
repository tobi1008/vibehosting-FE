/**
 * Hàm thuần về tài nguyên dùng chung cho server và trình duyệt (không import Prisma).
 */

export type Allocation = { cpuMillicores: number; memoryMi: number; dbStorageGi: number };

export const RESOURCE_PRESETS = [
  { id: 'small', label: 'Nhỏ', cpuMillicores: 250, memoryMi: 256 },
  { id: 'medium', label: 'Vừa', cpuMillicores: 500, memoryMi: 512 },
  { id: 'large', label: 'Lớn', cpuMillicores: 1000, memoryMi: 1024 },
] as const;

/** Tối thiểu cho mỗi workload (container) của app */
export const MIN_CPU_PER_PART = 50;
export const MIN_MEMORY_PER_PART = 64;
/** Container database được ưu tiên tối thiểu chừng này RAM: MySQL 8 bị OOMKilled khi dưới khoảng 110 MiB */
export const DB_MIN_MEMORY_MI = 128;

/** Chia RAM của app giống Vibe Core (package_limits.per_container): database được ưu tiên mức sàn, phần còn lại chia đều */
export function splitMemory(totalMi: number, parts: number, hasDatabase: boolean): { db: number; other: number } {
  const n = Math.max(1, parts);
  const even = Math.floor(totalMi / n);
  if (!hasDatabase || n < 2) return { db: even, other: even };
  const db = Math.max(even, Math.min(DB_MIN_MEMORY_MI, totalMi - 32 * (n - 1)));
  return { db, other: Math.max(32, Math.floor((totalMi - db) / (n - 1))) };
}

export function wantsDatabase(dbType: unknown): boolean {
  const v = String(dbType ?? '').trim().toLowerCase();
  return Boolean(v) && !['none', 'no', 'false', 'null', 'undefined'].includes(v);
}

/** Số workload của app theo kiến trúc: web/backend/frontend, cộng database nếu có */
export function partsFor(arch: string | null | undefined, dbType: unknown, hasFrontend = true): number {
  const db = wantsDatabase(dbType) ? 1 : 0;
  switch (arch) {
    case 'fullstack':
      return 2 + db;
    case 'monorepo':
      return 1 + (hasFrontend ? 1 : 0) + db;
    default:
      return 1 + db;
  }
}
