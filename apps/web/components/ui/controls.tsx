const CONTROL =
  "h-11 w-full rounded-lg border border-slate-300 bg-surface px-3 text-base text-text shadow-[0_1px_2px_rgb(15_23_42/0.04)] transition-[border-color,box-shadow] duration-[var(--motion-fast)] placeholder:text-slate-400 hover:border-slate-400 focus:border-primary focus:shadow-[0_0_0_3px_rgb(30_64_175/0.14)] focus-visible:outline-none! disabled:bg-slate-100 disabled:hover:border-slate-300 aria-[invalid=true]:border-danger aria-[invalid=true]:focus:shadow-[0_0_0_3px_rgb(185_28_28/0.14)] sm:h-9 sm:text-sm";

export function TextInput({ className = "", ...rest }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${CONTROL} ${className}`} {...rest} />;
}

export type SelectOption = { value: string; label: string };

export function Select({
  options,
  placeholder,
  className = "",
  ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement> & { options: SelectOption[]; placeholder?: string }) {
  return (
    <select className={`${CONTROL} ${className}`} {...rest}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

// The control's fixed heights (h-11 / sm:h-9) would squash a textarea to one line from the sm breakpoint up; `rows` sets it.
const TEXTAREA = CONTROL.replace("h-11 ", "").replace(" sm:h-9", "");

export function Textarea({ className = "", rows = 4, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={rows} className={`${TEXTAREA} py-2 ${className}`} {...rest} />;
}

/** Checkbox with its own label (not wrapped in FormField). */
export function Checkbox({ label, className = "", ...rest }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className={`inline-flex min-h-11 items-center gap-2 sm:min-h-8 text-sm text-text ${className}`}>
      <input type="checkbox" className="size-4 rounded border-slate-300 accent-[var(--color-primary)]" {...rest} />
      {label}
    </label>
  );
}
