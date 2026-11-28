const STYLES = {
  info: "border-blue-200 bg-primary-soft/80 text-blue-900",
  warning: "border-amber-200 bg-warning-soft text-warning",
  danger: "border-red-200 bg-danger-soft text-danger",
} as const;

const ICONS = {
  info: <path d="M10 9v5M10 6.5h.01" />,
  warning: <path d="M10 7.5v3.5M10 13.5h.01" />,
  danger: <path d="M10 6.5v4.5M10 13.5h.01" />,
} as const;

export function InlineAlert({
  tone = "info",
  title,
  children,
}: {
  tone?: keyof typeof STYLES;
  title?: string;
  children?: React.ReactNode;
}) {
  return (
    <div role={tone === "danger" ? "alert" : "note"} className={`flex gap-3 rounded-xl border px-4 py-3 text-sm ${STYLES[tone]}`}>
      <svg aria-hidden="true" viewBox="0 0 20 20" className="mt-0.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        {tone === "info" ? <circle cx="10" cy="10" r="7.5" /> : <path d="M10 2.8l7.6 13.2H2.4z" strokeLinejoin="round" />}
        {ICONS[tone]}
      </svg>
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={title ? "mt-1" : ""}>{children}</div>}
      </div>
    </div>
  );
}
