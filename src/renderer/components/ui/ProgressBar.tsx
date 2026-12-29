interface ProgressProps {
  value?: number | null;
  detail: string;
}

export function ProgressBar({ value, detail }: ProgressProps) {
  const percent = value == null ? undefined : Math.max(0, Math.min(100, value));
  return (
    <div className="progress-group">
      <div className="spread" role="status">
        <span>{detail}</span>
        {percent !== undefined && <strong>{percent}%</strong>}
      </div>
      <div className="progress" role="progressbar" aria-label={detail} aria-valuenow={percent}>
        <i style={percent === undefined ? undefined : { width: `${percent}%` }} />
      </div>
    </div>
  );
}
