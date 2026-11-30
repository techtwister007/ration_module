import { CircleNotch, X } from "@phosphor-icons/react";
import clsx from "clsx";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "glass";

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: "xs" | "sm" | "md" | "lg" }
>(function Button({ variant = "primary", loading, size = "md", className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={clsx(
        "relative inline-flex select-none items-center justify-center gap-2 rounded-xl font-semibold transition duration-200 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
        size === "xs" && "h-8 px-2.5 text-xs",
        size === "sm" && "h-9 px-3 text-sm",
        size === "md" && "h-11 px-4 text-sm",
        size === "lg" && "h-13 px-6 text-[15px]",
        variant === "primary" && "grad-brand btn-3d text-white hover:brightness-110",
        variant === "secondary" && "btn-soft text-ink hover:bg-surface-3",
        variant === "ghost" && "text-ink-2 hover:bg-surface-2 hover:text-ink",
        variant === "danger" && "bg-red-500/12 text-red-500 hover:bg-red-500/20",
        variant === "glass" && "glass border border-white/15 text-white",
        className,
      )}
      {...rest}
    >
      {loading && <CircleNotch className="h-4 w-4 animate-spin" weight="bold" />}
      {children}
    </button>
  );
});

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={clsx(
        "h-11 w-full rounded-xl border border-line bg-surface-2 px-3.5 text-[15px] text-ink shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)] outline-none transition placeholder:text-ink-3 focus:border-brand focus:ring-4 focus:ring-brand/15",
        className,
      )}
      {...rest}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
  { className, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={clsx(
        "w-full rounded-xl border border-line bg-surface-2 p-3 text-sm text-ink outline-none transition placeholder:text-ink-3 focus:border-brand focus:ring-4 focus:ring-brand/15",
        className,
      )}
      {...rest}
    />
  );
});

export function Select({ className, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={clsx("h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-sm text-ink outline-none focus:border-brand", className)}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <CircleNotch className={clsx("animate-spin text-brand", className ?? "h-5 w-5")} weight="bold" />;
}

export function Card({ className, children, lift, ...rest }: { className?: string; children: ReactNode; lift?: boolean } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={clsx("depth rounded-2xl", lift && "depth-lift", className)} {...rest}>
      {children}
    </div>
  );
}

export function Chip({ active, onClick, children, className }: { active?: boolean; onClick?: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        "h-9 shrink-0 rounded-full border px-3.5 text-sm font-medium transition duration-200 active:scale-95",
        active ? "border-brand/60 bg-brand/12 text-ink shadow-[0_0_0_3px_rgba(139,92,246,0.12)]" : "border-line bg-surface-2 text-ink-2 hover:text-ink",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Badge({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "brand" | "ok" | "warn" | "bad"; className?: string }) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
        tone === "neutral" && "bg-surface-3 text-ink-2",
        tone === "brand" && "bg-brand/15 text-violet-500 dark:text-violet-300",
        tone === "ok" && "bg-emerald-500/15 text-emerald-600",
        tone === "warn" && "bg-amber-500/15 text-amber-600",
        tone === "bad" && "bg-red-500/15 text-red-500",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Progress({ value, className, live }: { value: number; className?: string; live?: boolean }) {
  return (
    <div className={clsx("h-1.5 w-full overflow-hidden rounded-full bg-surface-3", className)}>
      <div
        className={clsx("h-full rounded-full transition-[width] duration-700 ease-out", live ? "bar-live" : "grad-brand")}
        style={{ width: `${Math.max(4, Math.min(100, value))}%` }}
      />
    </div>
  );
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; hint?: ReactNode }) {
  const sw = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={clsx("relative h-7 w-12 shrink-0 rounded-full transition duration-300", checked ? "grad-brand" : "bg-surface-3")}
    >
      <span
        className={clsx(
          "absolute top-1 h-5 w-5 rounded-full bg-white shadow-md transition-transform duration-300 [transition-timing-function:cubic-bezier(.3,1.4,.5,1)]",
          checked ? "translate-x-6" : "translate-x-1",
        )}
      />
    </button>
  );
  if (!label) return sw;
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-xs text-ink-3">{hint}</span>}
      </span>
      {sw}
    </label>
  );
}

/** Bottom sheet on phones (drag down to close), centered dialog on larger screens. */
export function Sheet({
  open,
  onClose,
  title,
  children,
  wide,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  wide?: boolean;
  footer?: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  const start = (e: React.TouchEvent) => {
    if ((panel.current?.scrollTop ?? 0) > 0) return;
    drag.current = { y: e.touches[0].clientY, dy: 0 };
  };
  const move = (e: React.TouchEvent) => {
    if (!drag.current || !panel.current) return;
    drag.current.dy = Math.max(0, e.touches[0].clientY - drag.current.y);
    panel.current.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const end = () => {
    if (!drag.current || !panel.current) return;
    if (drag.current.dy > 110) onClose();
    else panel.current.style.transform = "";
    drag.current = null;
  };
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="anim-fade absolute inset-0 bg-black/55" onClick={onClose} />
      <div
        ref={panel}
        onTouchStart={start}
        onTouchMove={move}
        onTouchEnd={end}
        className={clsx(
          "anim-sheet sm:anim-pop pb-safe relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[28px] border border-line bg-surface shadow-2xl transition-transform sm:rounded-3xl",
          wide ? "sm:max-w-3xl" : "sm:max-w-md",
        )}
      >
        <div className="mx-auto mt-2.5 h-1.5 w-11 shrink-0 rounded-full bg-line-2 sm:hidden" />
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-3">
          <div className="text-lg font-bold">{title}</div>
          <button onClick={onClose} className="rounded-full p-1.5 text-ink-2 hover:bg-surface-2" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        {footer && <div className="shrink-0 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- toasts
interface Toast {
  id: number;
  text: string;
  kind: "ok" | "error" | "info";
}
const ToastCtx = createContext<(text: string, kind?: Toast["kind"]) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x.slice(-2), { id, text, kind }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-3 z-[70] flex flex-col items-center gap-2 px-4 pt-safe">
        {items.map((t) => (
          <div
            key={t.id}
            className={clsx(
              "anim-pop glass pointer-events-auto flex max-w-md items-center gap-2.5 rounded-2xl border px-4 py-3 text-sm font-medium shadow-2xl",
              t.kind === "error" && "border-red-500/40 text-red-500",
              t.kind === "ok" && "border-emerald-500/40 text-emerald-600 dark:text-emerald-300",
              t.kind === "info" && "text-ink",
            )}
          >
            <span className={clsx("h-2 w-2 shrink-0 rounded-full", t.kind === "error" ? "bg-red-500" : t.kind === "ok" ? "bg-emerald-500" : "bg-brand")} />
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Empty({ icon, title, text, action }: { icon: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="anim-rise flex flex-col items-center justify-center gap-3 rounded-3xl border border-dashed border-line-2 bg-surface/50 px-6 py-14 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand/10 text-brand">{icon}</div>
      <div className="text-base font-semibold">{title}</div>
      {text && <p className="max-w-sm text-sm text-ink-2">{text}</p>}
      {action}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, className }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div className={clsx("flex rounded-xl border border-line bg-surface-2 p-1", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={clsx(
            "h-8 flex-1 rounded-lg px-2 text-xs font-semibold transition duration-200",
            value === o.value ? "bg-surface text-ink shadow-[var(--shadow-soft)]" : "text-ink-2 hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx("skeleton rounded-xl", className)} />;
}

export function Avatar({ name, color, size = 32 }: { name: string; color?: string; size?: number }) {
  const initials = (name || "?").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white shadow-inner"
      style={{ width: size, height: size, fontSize: size * 0.38, background: color || "linear-gradient(135deg,#8b5cf6,#ec4899)" }}
    >
      {initials}
    </span>
  );
}

/** Lightweight dropdown menu. */
export function Menu({ trigger, children, align = "right" }: { trigger: ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", on);
    return () => document.removeEventListener("mousedown", on);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <div onClick={() => setOpen((o) => !o)}>{trigger}</div>
      {open && (
        <div className={clsx("anim-pop glass absolute z-40 mt-2 min-w-56 overflow-hidden rounded-2xl border p-1.5 shadow-2xl", align === "right" ? "right-0" : "left-0")}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ children, onClick, active, danger }: { children: ReactNode; onClick?: () => void; active?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm transition",
        active ? "bg-brand/12 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink",
        danger && "text-red-500",
      )}
    >
      {children}
    </button>
  );
}

export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{label}</div>
      {children}
      {hint && <div className="mt-1.5 text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="anim-rise mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** Celebration burst (first export etc). */
export function Confetti({ show }: { show: boolean }) {
  if (!show) return null;
  const colors = ["#8b5cf6", "#ec4899", "#f59e0b", "#22c55e", "#38bdf8"];
  return createPortal(
    <div className="pointer-events-none fixed left-1/2 top-1/3 z-[80]">
      {Array.from({ length: 36 }).map((_, i) => {
        const a = (i / 36) * Math.PI * 2;
        const d = 140 + (i % 5) * 30;
        return (
          <span
            key={i}
            className="absolute h-2.5 w-1.5 rounded-sm"
            style={
              {
                background: colors[i % colors.length],
                "--dx": `${Math.cos(a) * d}px`,
                "--dy": `${Math.sin(a) * d + 120}px`,
                "--rot": `${(i % 2 ? 1 : -1) * 540}deg`,
                animation: `confetti 1.2s cubic-bezier(.15,.7,.3,1) ${(i % 6) * 0.02}s forwards`,
              } as React.CSSProperties
            }
          />
        );
      })}
    </div>,
    document.body,
  );
}
