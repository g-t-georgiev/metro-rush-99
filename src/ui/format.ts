export function formatOrdinal(n: number): string {
  if (n === 1) return '1st';
  if (n === 2) return '2nd';
  if (n === 3) return '3rd';
  return `${n}th`;
}

export function healthColorClass(health: number): string {
  return health > 60 ? 'bg-emerald-400' : health > 30 ? 'bg-amber-400' : 'bg-red-500';
}
