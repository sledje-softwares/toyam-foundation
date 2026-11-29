import Link from "next/link";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

const BASE =
  "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-5 py-1.5 text-center text-sm font-medium leading-tight transition-[background-color,border-color,box-shadow,transform] duration-[var(--motion-fast)] active:scale-[0.98] sm:min-h-9 sm:min-w-8 disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100";
const VARIANTS: Record<ButtonVariant, string> = {
  // Softer than the brand navy: blue-600 (white text 5.2:1), a light shadow.
  primary: "bg-blue-600 text-white shadow-[0_1px_2px_rgb(37_99_235/0.25)] hover:bg-blue-700",
  secondary: "border border-slate-200 bg-surface text-slate-700 hover:border-slate-300 hover:bg-slate-50",
  // Soft red: destructive actions stand out without shouting; the confirm prompt does the warning.
  danger: "border border-red-200 bg-danger-soft text-danger hover:border-red-300 hover:bg-red-100",
  ghost: "text-blue-700 hover:bg-primary-soft",
};

export function buttonClass(variant: ButtonVariant = "primary", extra = ""): string {
  return `${BASE} ${VARIANTS[variant]} ${extra}`.trim();
}

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant };

export function Button({ variant = "primary", className, type = "button", ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass(variant, className)} {...rest} />;
}

/** A link that looks like a button. */
export function ButtonLink({
  variant = "primary",
  className,
  ...rest
}: React.ComponentProps<typeof Link> & { variant?: ButtonVariant }) {
  return <Link className={buttonClass(variant, className)} {...rest} />;
}
