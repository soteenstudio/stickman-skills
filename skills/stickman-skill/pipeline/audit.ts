// Shared shape of a quality-gate report (script, storyboard, scene audit).
// Deterministic: issues keep the order in which the validators found them.

export type Severity = 'error' | 'warn' | 'info';

export interface Issue {
  severity: Severity;
  code: string;
  text: string;
  word?: number;
  at?: number;
  suggestion?: string;
  message: string;
}

export interface Audit {
  ok: boolean;
  issues: Issue[];
  stats: Record<string, number>;
}

export const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

export function summarize(issues: Issue[]): Record<string, number> {
  const stats: Record<string, number> = { error: 0, warn: 0, info: 0 };
  for (const issue of issues) stats[issue.severity]++;
  return stats;
}

export function printIssues(issues: Issue[], limit = 60): void {
  for (const issue of [...issues]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .slice(0, limit)) {
    const at = issue.at !== undefined
      ? ` @${Number(issue.at).toFixed(2)}`
      : issue.word !== undefined ? ` #${issue.word}` : '';
    console.error(`${issue.severity.toUpperCase().padEnd(5)} ${issue.code}${at}  "${issue.text}"  ${issue.message}`);
  }
  if (issues.length > limit) console.error(`... ${issues.length - limit} issue lain (lihat file audit JSON)`);
}
