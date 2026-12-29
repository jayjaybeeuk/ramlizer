/* How spec files compare with their `source` URLs. */

/** How a RAML file compares with what its `source` URL serves now. */
export const LIVE_STATUS = {
  current: "current",
  behind: "behind",
  failed: "failed"
} as const;

export type LiveStatus = (typeof LIVE_STATUS)[keyof typeof LIVE_STATUS];

export const SEVERITY = {
  breaking: "breaking",
  warning: "warning",
  info: "info"
} as const;

export type Severity = (typeof SEVERITY)[keyof typeof SEVERITY];

export interface ContractChange {
  severity: Severity;
  /** `GET /users/{id}` */
  operation: string;
  message: string;
}

export interface ChangeReport {
  changes: ContractChange[];
  counts: Record<Severity, number>;
  added: string[];
  removed: string[];
  changed: string[];
  fromVersion?: string;
  toVersion?: string;
}

export interface LiveResult {
  id: string;
  status: LiveStatus;
  /** A pull rewrote the spec file. */
  updated: boolean;
  /** Contract differences between the file and live; absent when there was nothing to compare. */
  report?: ChangeReport;
  error?: string;
}
